# Reference values from the RailwayAssets Python implementation (read-only import) for the JS conformance test.
import sys, json
sys.path.insert(0, "/home/user/tophacks/railwayassets")
from corridor import network as N
from signalling.system import SignalSystem, Signal
from signalling.interlocking import Interlocking
c = N.build(); net = c.net
starts = [("OTT.T8.a", 1), ("OTT.T3.b.b.b.a", -1), ("OTT.T1.b.b.b", -1), ("OTT.T7.b.b.b", -1), ("OTT.T5.b.b.b.a", -1)]
out = {"paths": {}, "required": {}, "il": {}}
for st in starts:
    for goal in ["OTT.T1.b.b.b", "OTT.T3.b.b.b.a", "OTT.T5.b.b.b.a", "OTT.T6.b.b.b", "OTT.T7.b.b.b", "OTT.T8.a", "OTT.T2.b.b.a"]:
        ps = net.find_paths(st, goal, max_edges=16)
        ps = [p for p in ps if all(e.startswith("OTT.") for e, _ in p)]
        key = f"{st[0]}:{st[1]}>{goal}"
        out["paths"][key] = sorted([[f"{e}:{d}" for e, d in p] for p in ps])
        out["required"][key] = {}
        for p in ps:
            k = ">".join(f"{e}:{d}" for e, d in p)
            try: out["required"][key][k] = net.required_positions(p)
            except Exception: out["required"][key][k] = "ERR"
il = Interlocking(net); ss = SignalSystem(il, [])
def route(rid, goal, st=("OTT.T8.a", 1)):
    p = net.find_paths(st, goal, max_edges=16); p = min(p, key=lambda q: sum(net.edges[e].alignment.length for e, _ in q))
    il.define_route(rid, p, "S:" + rid, None, 25 / 3.6); ss.signals["S:" + rid] = Signal("S:" + rid, p[0][0], p[0][1], 0.0, (), True)
route("A", "OTT.T3.b.b.b.a"); route("B", "OTT.T5.b.b.b.a"); route("C", "OTT.T1.b.b.b")
out["il"]["conflicts"] = {f"{a}{b}": il.conflicts(a, b) for a, b in [("A", "B"), ("A", "C"), ("B", "C")]}
r = []
for name, fn in [("A", lambda: il.request("A", set())), ("B", lambda: il.request("B", set())),
                 ("relA-occ", lambda: il.release("A", {"OTT.T3.b.b.a"})), ("relA", lambda: il.release("A", set())),
                 ("B2", lambda: il.request("B", set())), ("C-occ", lambda: il.request("C", {"OTT.T1.b.a"}))]:
    res = fn(); r.append([name, res.granted, res.reasons])
out["il"]["steps"] = r
out["il"]["can_move"] = [il.can_move_switch("OTT.XW21.A", "reverse", set()).granted, il.can_move_switch("OTT.XW76.A", "normal", set()).granted, il.can_move_switch("OTT.XW43.B", "normal", {"OTT.T3.b.a"}).granted]
out["il"]["aspect_B"] = int(ss.aspect("S:B", set())); out["il"]["aspect_A"] = int(ss.aspect("S:A", set())); out["il"]["aspect_B_occ"] = int(ss.aspect("S:B", {"OTT.T5.b.a"}))
out["il"]["switches"] = {k: v.position for k, v in net.switches.items() if k.startswith("OTT.")}
json.dump(out, open("/home/user/TransitOps/frontend/tests/railops/fixtures-interlocking.json", "w"), indent=1, sort_keys=True)
print("paths", sum(len(v) for v in out["paths"].values()), "il steps", r)
