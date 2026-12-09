#!/usr/bin/env node
// TransitOps <- RailwayAssets dependency tool.
//
//   node tools/railwayassets/sync.mjs status
//   node tools/railwayassets/sync.mjs verify
//   node tools/railwayassets/sync.mjs evaluate --source <RailwayAssets clone> [--commit <ref>]
//   node tools/railwayassets/sync.mjs sync     --source <RailwayAssets clone> [--commit <ref>]
//   add --channel corridor to any command to work on the second, separately pinned import (see below)
//   add --channel demo for the upstream demo pages hosted under frontend/public/demos/
//
// OWNERSHIP RULE: RailwayAssets is read-only for TransitOps. This tool only ever *reads* the upstream
// clone, and only through `git show <commit>:<path>` (committed objects: no working-tree state, no writes,
// no fetches, no checkouts). Every write goes to the TransitOps working tree.
//
//   status    print the pinned upstream commit and its imports
//   verify    recompute SHA-256 of every vendored file and compare with frontend/vendor/railwayassets/upstream.lock.json
//   evaluate  DRY RUN of an upgrade: stage the candidate commit's files in a temp dir, diff them against the
//             pin, check the adapter contract, and run the compatibility tests against the staged files.
//             Changes nothing in the repository. Exit 0 = candidate is compatible.
//   sync      import the files in tools/railwayassets/imports.json at <commit> and rewrite the lock file.
//             Run `evaluate` first; `sync` refuses to downgrade or to run on a dirty vendor directory unless
//             --force is given.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// Channels. "main" pins the RailwayAssets integration branch. "corridor" pins a SEPARATE commit for the
// Brockville - Smiths Falls - Ottawa corridor data, which (2026-12-08) exists only on the unmerged upstream branch
// claude/corridor-ottawa. Each channel has its own allow-list and lock; files never overlap.
const CHANNELS = {
  main: { imports: "tools/railwayassets/imports.json", lock: "frontend/vendor/railwayassets/upstream.lock.json",
          compat: "tests/railops-upstream-compat.test.mjs", envVar: "RAILOPS_UPSTREAM_DIR" },
  corridor: { imports: "tools/railwayassets/imports.corridor.json", lock: "frontend/vendor/railwayassets/corridor/upstream.lock.json",
              compat: "tests/railops-corridor.test.mjs", envVar: "RAILOPS_CORRIDOR_DIR" },
  // "demo": upstream demo pages hosted verbatim as static files (frontend/public/demos/...); no engine code uses them.
  demo: { imports: "tools/railwayassets/imports.demo.json", lock: "frontend/vendor/railwayassets/demo/upstream.lock.json",
          compat: "tests/railops-demo.test.mjs", envVar: "RAILOPS_DEMO_DIR" },
};
const CHANNEL_ARG = (() => { const i = process.argv.indexOf("--channel"); return i > 0 ? process.argv[i + 1] : "main"; })();
if (!CHANNELS[CHANNEL_ARG]) { console.error(`unknown channel ${CHANNEL_ARG} (main | corridor | demo)`); process.exit(2); }
const CH = CHANNELS[CHANNEL_ARG];
const LOCK = join(ROOT, CH.lock);
const IMPORTS = join(ROOT, CH.imports);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[k] = true;
      else { out[k] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

// -- read-only access to the upstream clone ----------------------------------------------------------
function git(source, ...a) {
  return execFileSync("git", ["-C", source, ...a], { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}
function upstreamCommit(source, ref = "HEAD") {
  const sha = git(source, "rev-parse", `${ref}^{commit}`).toString().trim();
  const [date, subject] = git(source, "show", "-s", "--format=%cI%n%s", sha).toString().trim().split("\n");
  return { sha, date, subject };
}
function upstreamFile(source, sha, path) {
  try { return git(source, "show", `${sha}:${path}`); } catch { return null; }
}
function upstreamVersion(source, sha) {
  const t = upstreamFile(source, sha, "pyproject.toml");
  return t ? (/^version\s*=\s*"([^"]+)"/m.exec(t.toString())?.[1] ?? null) : null;
}
function loadImports() { return JSON.parse(readFileSync(IMPORTS, "utf8")); }
function loadLock() { return existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, "utf8")) : null; }

// -- stage a candidate commit into a directory -------------------------------------------------------
function stage(source, sha, dir) {
  const spec = loadImports();
  const entries = [];
  for (const f of spec.files) {
    const buf = upstreamFile(source, sha, f.src);
    if (!buf) { entries.push({ ...f, missing: true }); continue; }
    const out = join(dir, f.dest);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buf);
    entries.push({ ...f, sha256: sha256(buf), bytes: buf.length });
  }
  return entries;
}

// -- adapter contract: what the TransitOps adapter relies on --------------------------------------------
// Static checks on the *staged* candidate (the behavioural checks are the compatibility tests).
function contractChecks(dir) {
  if (CHANNEL_ARG === "corridor") return corridorChecks(dir);
  if (CHANNEL_ARG === "demo") return demoChecks(dir);
  const problems = [];
  const read = (p) => readFileSync(join(dir, p), "utf8");
  try {
    const phys = read("frontend/vendor/railwayassets/physics_l1.js");
    if (!/export class TrainL1JS\b/.test(phys)) problems.push("physics_l1.js no longer exports class TrainL1JS");
    for (const m of ["setThrottle", "setBrake", "setDynamicBrake", "setReverser", "emergency", "step", "energy"])
      if (!new RegExp(`\\b${m}\\s*\\(`).test(phys)) problems.push(`TrainL1JS lost method ${m}()`);
    if (!/export const G\b/.test(phys)) problems.push("physics_l1.js no longer exports G");
  } catch (e) { problems.push(`physics_l1.js unreadable: ${e.message}`); }
  try {
    const lab = JSON.parse(read("frontend/vendor/railwayassets/data/via-rail.venture-standard-6.json"));
    if (!String(lab.schema).startsWith("railwayassets.lab-consist/0.")) problems.push(`lab-consist schema is ${lab.schema}`);
    for (const k of ["vehicles", "units", "brake_system", "adhesion", "length", "mass"])
      if (!(k in lab)) problems.push(`lab-consist lost key ${k}`);
    for (const k of ["mass", "meq", "length", "centre", "davis_a", "davis_b", "c_lead", "c_trailing", "braked_N",
      "emergency_force", "tau_apply", "tau_release", "brake_distance", "spec", "reversed", "label"])
      if (!(k in (lab.vehicles?.[0] ?? {}))) problems.push(`lab-consist vehicle lost field ${k}`);
  } catch (e) { problems.push(`lab consist unreadable: ${e.message}`); }
  try {
    const tr = JSON.parse(read("frontend/vendor/railwayassets/data/tracks.json"));
    if (!tr.tracks?.straight || !tr.tracks?.oval600) problems.push("tracks.json lost 'straight' or 'oval600'");
  } catch (e) { problems.push(`tracks.json unreadable: ${e.message}`); }
  try {
    const t = read("frontend/vendor/railwayassets/track.js");
    if (!/export class Track\b/.test(t) || !/export function vehiclePose\b/.test(t)) problems.push("track.js lost Track/vehiclePose exports");
  } catch (e) { problems.push(`track.js unreadable: ${e.message}`); }
  return problems;
}

// Corridor channel: the data contract TransitOps' corridor builder (frontend/lib/railops/scenarios/via-brockville-ottawa.ts) relies on.
function corridorChecks(dir) {
  const problems = [];
  const read = (p) => JSON.parse(readFileSync(join(dir, "frontend/vendor/railwayassets/corridor", p), "utf8"));
  try {
    const g = read("geometry.json");
    if (!String(g.schema).startsWith("railwayassets.corridor-geometry/0.")) problems.push(`geometry schema is ${g.schema}`);
    for (const k of ["origin_lonlat", "order", "cps", "edges", "length_m"]) if (!(k in g)) problems.push(`geometry lost key ${k}`);
    for (const id of g.order ?? []) for (const k of ["name", "kind", "s0", "length", "tracks"]) if (!(k in (g.cps?.[id] ?? {}))) problems.push(`cp ${id} lost ${k}`);
  } catch (e) { problems.push(`geometry.json unreadable: ${e.message}`); }
  for (const d of ["2026-12-09", "2026-12-12", "2026-12-13"]) {
    try {
      const t = read(`timetables/via_${d}.json`);
      if (!String(t.schema).startsWith("corridor-timetable/0.")) problems.push(`timetable ${d} schema is ${t.schema}`);
      if (!Array.isArray(t.trains) || !t.trains.length) problems.push(`timetable ${d} has no trains`);
    } catch (e) { problems.push(`timetable ${d} unreadable: ${e.message}`); }
  }
  try { const s = read("section_speeds.json"); if (!s.section_kmh) problems.push("section_speeds lost section_kmh"); }
  catch (e) { problems.push(`section_speeds.json unreadable: ${e.message}`); }
  return problems;
}

// Demo channel: the Passengers viewer must still be a self-contained static page whose data paths we import.
function demoChecks(dir) {
  const problems = [], base = join(dir, "frontend/public/demos/railwayassets-passengers");
  const read = (p) => readFileSync(join(base, p), "utf8");
  try {
    const html = read("viewer/passengers.html");
    if (!html.includes('src="js/passengers_view.js"')) problems.push("passengers.html no longer loads js/passengers_view.js");
    if (!html.includes('"importmap"')) problems.push("passengers.html lost its import map (launcher page relies on the same module names)");
    const js = read("viewer/js/passengers_view.js");
    if (!js.includes('const ROOT = "..";')) problems.push("passengers_view.js changed its ROOT (data paths would not resolve)");
    for (const m of js.matchAll(/from "(\.[^"]+)"/g)) if (!existsSync(join(base, "viewer/js", m[1]))) problems.push(`module ${m[1]} not imported`);
    const idx = JSON.parse(read("passengers/data/stations/index.json"));
    for (const s of idx.stations ?? []) if (!existsSync(join(base, s.file))) problems.push(`station ${s.id}: ${s.file} not imported (add it to imports.demo.json)`);
  } catch (e) { problems.push(`demo unreadable: ${e.message}`); }
  return problems;
}

// tooling-owned files that live next to the vendored ones (never overwritten by sync)
const TOOLING_OWNED = ["frontend/vendor/railwayassets/package.json", "frontend/vendor/railwayassets/physics_l1.d.ts", "frontend/vendor/railwayassets/track.d.ts"];

function runCompat(upstreamDir) {
  const env = { ...process.env, [CH.envVar]: join(upstreamDir, "frontend") };
  const r = spawnSync(process.execPath, ["--test", CH.compat], { cwd: join(ROOT, "frontend"), env, encoding: "utf8" });
  return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// -- commands -------------------------------------------------------------------------------------------
const a = args(process.argv.slice(2));
const cmd = a._[0];

if (cmd === "status") {
  const lock = loadLock();
  if (!lock) { console.log("No upstream lock. Run: sync --source <clone>"); process.exit(1); }
  console.log(`RailwayAssets ${lock.upstream.version} @ ${lock.upstream.commit}`);
  console.log(`  ${lock.upstream.subject} (${lock.upstream.commit_date})`);
  console.log(`  imported ${lock.files.length} files, ${lock.files.reduce((n, f) => n + f.bytes, 0)} bytes, at ${lock.synced_at}`);
} else if (cmd === "verify") {
  const lock = loadLock();
  if (!lock) { console.error("no lock file"); process.exit(1); }
  let bad = 0;
  for (const f of lock.files) {
    const p = join(ROOT, f.dest);
    if (!existsSync(p)) { console.error(`MISSING  ${f.dest}`); bad++; continue; }
    const h = sha256(readFileSync(p));
    if (h !== f.sha256) { console.error(`MODIFIED ${f.dest}\n  lock ${f.sha256}\n  disk ${h}`); bad++; }
  }
  if (bad) { console.error(`${bad} vendored file(s) differ from the pin ${lock.upstream.commit.slice(0, 12)}. Vendored files must not be edited in TransitOps.`); process.exit(1); }
  console.log(`OK: ${lock.files.length} vendored files match RailwayAssets @ ${lock.upstream.commit.slice(0, 12)}`);
} else if (cmd === "evaluate" || cmd === "sync") {
  if (!a.source || a.source === true) { console.error(`${cmd} needs --source <path to a RailwayAssets clone>`); process.exit(2); }
  const source = resolve(a.source);
  const cand = upstreamCommit(source, typeof a.commit === "string" ? a.commit : "HEAD");
  const version = upstreamVersion(source, cand.sha);
  const lock = loadLock();
  const dir = mkdtempSync(join(tmpdir(), "railops-eval-"));
  try {
    const entries = stage(source, cand.sha, dir);
    const missing = entries.filter((e) => e.missing);
    console.log(`Candidate  RailwayAssets ${version} @ ${cand.sha}\n           ${cand.subject} (${cand.date})`);
    console.log(lock ? `Pinned     ${lock.upstream.version} @ ${lock.upstream.commit}` : "Pinned     (none)");
    if (lock && lock.upstream.commit === cand.sha) console.log("Candidate IS the pinned commit.");

    const changed = [], same = [];
    for (const e of entries) {
      if (e.missing) continue;
      const old = lock?.files.find((f) => f.dest === e.dest);
      (old && old.sha256 === e.sha256 ? same : changed).push({ ...e, was: old ? "changed" : "new" });
    }
    console.log(`\nFiles: ${same.length} unchanged, ${changed.length} changed/new, ${missing.length} missing upstream`);
    for (const c of changed) console.log(`  ${c.was === "new" ? "NEW    " : "CHANGED"} ${c.src}  (${c.role})`);
    for (const m of missing) console.log(`  MISSING ${m.src}  (${m.role})`);

    const problems = contractChecks(dir);
    for (const f of TOOLING_OWNED) {                      // shims travel with the staged tree so the tests can import it
      const p = join(ROOT, f);
      if (existsSync(p)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), readFileSync(p)); }
    }
    console.log(`\nContract checks: ${problems.length ? problems.length + " PROBLEM(S)" : "pass"}`);
    for (const p of problems) console.log(`  - ${p}`);

    const compat = missing.length || problems.length ? { status: 1, out: "(skipped: staging incomplete or contract broken)" } : runCompat(dir);
    // "[drift]" tests compare against recorded upstream output: a failure there is behaviour change to REVIEW, not incompatibility.
    const failed = [...compat.out.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]);
    const hard = failed.filter((n) => !n.includes("[drift]")), drift = failed.filter((n) => n.includes("[drift]"));
    const compatOk = compat.status === 0 || (hard.length === 0 && failed.length > 0);
    console.log(`\nCompatibility tests against the candidate: ${compat.status === 0 ? "PASS" : compatOk ? "PASS with DRIFT" : "FAIL"}`);
    for (const n of hard) console.log(`  FAIL  ${n}`);
    for (const n of drift) console.log(`  DRIFT ${n}  -> upstream behaviour changed; review, then regenerate the golden file`);
    if (!compatOk && !failed.length) console.log(compat.out.split("\n").slice(-15).join("\n"));
    const ok = !missing.length && !problems.length && compatOk;
    console.log(`\nVERDICT: ${ok ? "COMPATIBLE" : "NOT COMPATIBLE"}${ok && changed.length ? " (behaviour/golden drift is reported by the tests above; review the CHANGED list, then run sync)" : ""}`);

    if (cmd === "evaluate") process.exit(ok ? 0 : 1);

    // ---- sync ----
    if (!ok && !a.force) { console.error("\nRefusing to sync an incompatible candidate (use --force to override, and document why)."); process.exit(1); }
    if (lock && !a.force) {
      const dirty = lock.files.filter((f) => !existsSync(join(ROOT, f.dest)) || sha256(readFileSync(join(ROOT, f.dest))) !== f.sha256);
      if (dirty.length) { console.error(`Vendored files were edited locally (${dirty[0].dest}...). Revert them or use --force.`); process.exit(1); }
    }
    for (const e of entries) {
      if (e.missing) continue;
      const out = join(ROOT, e.dest);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, readFileSync(join(dir, e.dest)));
    }
    const next = {
      $comment: "Machine-written by tools/railwayassets/sync.mjs. Do not edit by hand. Vendored files are verbatim copies of committed RailwayAssets objects at this commit.",
      upstream: {
        repository: loadImports().upstream, version, commit: cand.sha, commit_date: cand.date, subject: cand.subject,
        licence: "CC-BY-NC-SA-4.0", licence_notice: "frontend/vendor/railwayassets/NOTICE", channel: CHANNEL_ARG,
        ...(CHANNEL_ARG === "corridor" ? { branch_note: "unmerged upstream feature branch claude/corridor-ottawa; re-pin to the main channel once merged" } : {}),
      },
      synced_at: new Date().toISOString(),
      files: entries.filter((e) => !e.missing).map((e) => ({ src: e.src, dest: e.dest, role: e.role, sha256: e.sha256, bytes: e.bytes })),
      not_imported: missing.map((m) => ({ src: m.src, role: m.role })),
    };
    mkdirSync(dirname(LOCK), { recursive: true });
    writeFileSync(LOCK, JSON.stringify(next, null, 2) + "\n");
    console.log(`\nSynced ${next.files.length} files (channel ${CHANNEL_ARG}). Lock written: ${CH.lock}`);
    console.log("Next: npm --prefix frontend run test:railops, update docs/railops/UPSTREAM_DEPENDENCIES.md, commit.");
  } finally { rmSync(dir, { recursive: true, force: true }); }
} else {
  console.log("usage: sync.mjs status | verify | evaluate --source <clone> [--commit ref] | sync --source <clone> [--commit ref] [--force]   [--channel main|corridor|demo]");
  process.exit(cmd ? 2 : 0);
}
