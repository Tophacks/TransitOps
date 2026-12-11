#!/usr/bin/env python3
"""Build the corrected rail-network export (Kitchener line, sourced Metrolinx infrastructure) with RailwayAssets' OWN generator.

RailwayAssets stays read-only: its pinned lines.json is copied, the corrections in data/railnet-overlay/corrections.json are applied to the
copy, and the unmodified railnet generator builds the export from it. One generator feature is missing upstream (a per-passing-place loop
length): it is applied here by adjusting the generated Window objects before the network is built, and is listed as an upstream proposal.

  python3 -m venv /tmp/ra && /tmp/ra/bin/pip install -e <RailwayAssets checkout at the pinned commit>
  /tmp/ra/bin/python scripts/railops-railnet-overlay.py --ra <checkout> [--check]
"""
import argparse, copy, json, sys, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
CORR = HERE / "data" / "railnet-overlay" / "corrections.json"
OUT = HERE / "public" / "railops" / "overlay" / "railnet" / "network.json"


def apply(lines: dict, corr: dict) -> tuple[dict, dict]:
    data, loops = copy.deepcopy(lines), {}
    sar = next(l for l in data["lines"] if l["code"] == "SAR")
    for c in corr["existing"]:
        a = c["apply"]; assert a["line"] == "SAR", a
        if "main_tracks" in a: sar["main_tracks"] = a["main_tracks"]
        if "station" in a:
            s = next(s for s in sar["stations"] if s["id"] == a["station"])
            s["tracks"], s["platforms"] = a["tracks"], a["platforms"]
            s["overlay"] = {"id": c["id"], "status": c["status"], "sources": c["sources"]}
        if "passing_place" in a:
            p = next(p for p in sar["passing_places"] if p["id"] == a["passing_place"])
            p["status"], p["note"] = a["status"], a["note"]; p["sources"] = list(dict.fromkeys(p.get("sources", []) + c["sources"]))
            if "loop_m" in a: loops[f"SAR.{p['id']}"] = float(a["loop_m"])
    return data, loops


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--ra", required=True); ap.add_argument("--check", action="store_true"); o = ap.parse_args()
    sys.path.insert(0, o.ra)
    from railnet import build as B, export as X
    from railnet import yards as YD
    corr = json.loads(CORR.read_text()); base = json.loads((Path(o.ra) / corr["base"]["file"]).read_text())
    data, loops = apply(base, corr)
    orig = B._windows
    def windows(d):
        W, xu = orig(d)
        for w in W:
            if w.id in loops: w.middle = loops[w.id]
        return W, xu
    B._windows = windows
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f: json.dump(data, f); tmp = Path(f.name)
    rn = B.build(tmp)
    YD.attach_yards(rn)        # rail-network/1.1.0: traversable yard ladders (the default generator path does this too)
    doc = X.build_document(rn)
    doc["overlay"] = {"schema": corr["schema"], "base": corr["base"], "applied": [{"id": c["id"], "what": c["what"], "status": c["status"], "sources": c["sources"]} for c in corr["existing"]],
                      "planned_not_modelled": corr["planned_not_modelled"]}
    text = json.dumps(doc, separators=(",", ":"), sort_keys=False) + "\n"
    if o.check:
        ok = OUT.exists() and OUT.read_text() == text; print("overlay export up to date" if ok else "overlay export differs: rebuild it"); sys.exit(0 if ok else 1)
    OUT.parent.mkdir(parents=True, exist_ok=True); OUT.write_text(text); print(f"wrote {OUT.relative_to(HERE)} ({len(text)} bytes, {len(corr['existing'])} corrections)")


if __name__ == "__main__":
    main()
