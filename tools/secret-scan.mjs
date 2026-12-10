#!/usr/bin/env node
// Dependency-free secret scanner for CI and pre-commit use (no paid service). Scans tracked files (or the given paths) for high-signal credential
// patterns and for committed private environment files. Exit 1 on any finding. Allow a known-safe line with `secret-scan:allow` in a comment.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const RULES = [
  ["private key block", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ["AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Stripe live key", /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/],
  ["Vercel token", /\bvercel_[A-Za-z0-9]{24,}\b/],
  ["Anthropic / OpenAI key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/],
  ["credentials in URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s:@/]{6,}@[^\s/]+/i],
  ["generic secret assignment", /\b(?:api[_-]?key|secret|passwd|password|token)\b["']?\s*[:=]\s*["'][A-Za-z0-9+/_=-]{20,}["']/i],
];
const FORBIDDEN_FILE = /(^|\/)(\.env(\.(?!example$)[^/]+)?|[^/]*\.(pem|p12|pfx|key)|id_rsa|id_ed25519|\.npmrc|\.pypirc)$/;
const SKIP = /(^|\/)(package-lock\.json|.*\.(png|jpe?g|gif|webp|glb|gltf|bin|wasm|zip|gz|pbf|woff2?|ico|mp4|webm|pdf))$/;

const files = process.argv.length > 2 ? process.argv.slice(2) : execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\0").filter(Boolean);
const found = [];
for (const f of files) {
  if (FORBIDDEN_FILE.test(f)) found.push(`${f}: private file must not be committed`);
  if (SKIP.test(f)) continue;
  let text; try { if (statSync(f).size > 2_000_000) continue; text = readFileSync(f, "utf8"); } catch { continue; }
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, i) => {
    if (line.length > 4000 || line.includes("secret-scan:allow")) return;
    for (const [name, re] of RULES) if (re.test(line)) found.push(`${f}:${i + 1}: ${name}`);
  });
}
if (found.length) { console.error(`secret-scan: ${found.length} finding(s)\n${found.join("\n")}`); process.exit(1); }
console.log(`secret-scan: ${files.length} files clean`);
