import asyncio
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient  # noqa: E402

import security  # noqa: E402
from main import app  # noqa: E402


class FakeClock:
    def __init__(self): self.t = 0.0
    def __call__(self): return self.t


class SlidingWindowTests(unittest.TestCase):
    def test_limit_and_recovery(self):
        c = FakeClock(); w = security.SlidingWindow(3, 60, clock=c)
        self.assertTrue(all(w.allow("a")[0] for _ in range(3)))
        ok, retry = w.allow("a"); self.assertFalse(ok); self.assertGreater(retry, 0)
        self.assertTrue(w.allow("b")[0])                    # other clients are unaffected
        c.t = 61; self.assertTrue(w.allow("a")[0])

    def test_memory_is_bounded(self):
        w = security.SlidingWindow(1, 60, max_keys=50)
        for i in range(500): w.allow(str(i))
        self.assertLessEqual(len(w.hits), 50)


class HttpHardening(unittest.TestCase):
    def setUp(self): self.c = TestClient(app)

    def test_health_has_security_headers(self):
        r = self.c.get("/api/health"); self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers["x-content-type-options"], "nosniff"); self.assertEqual(r.headers["x-frame-options"], "DENY")

    def test_oversized_body_is_refused(self):
        r = self.c.post("/api/simulate", content=b"x" * (70 * 1024), headers={"content-type": "application/json"})
        self.assertEqual(r.status_code, 413)

    def test_validation_rejects_hostile_input(self):
        for bad in ({"lines": ["7"] * 20}, {"lines": ["../../etc/passwd"]}, {"commands": [{"minute": 1, "action": "breakdown", "vehicle": "B1; rm -rf /"}]},
                    {"incident_rates": {"bus_breakdown": 9999}}, {"breakdown_vehicle": "x" * 500}):
            self.assertEqual(self.c.post("/api/simulate", json=bad).status_code, 422, bad)

    def test_rate_limit_on_heavy_endpoint(self):
        mw = security.SecurityMiddleware(lambda *a: None, heavy_per_min=2, rate_per_min=100)
        self.assertTrue(mw.heavy.allow("1.1.1.1")[0]); self.assertTrue(mw.heavy.allow("1.1.1.1")[0]); self.assertFalse(mw.heavy.allow("1.1.1.1")[0])

    def test_docs_are_off_in_production(self):
        import importlib, os
        os.environ["TRANSITOPS_ENV"] = "production"
        try:
            import main as m; importlib.reload(m)
            c = TestClient(m.app)
            for p in ("/docs", "/redoc", "/openapi.json"): self.assertEqual(c.get(p).status_code, 404, p)
        finally:
            os.environ.pop("TRANSITOPS_ENV", None); importlib.reload(m)


class GateTests(unittest.TestCase):
    def test_busy_and_timeout_and_slot_release(self):
        async def go():
            g = security.HeavyGate(max_concurrent=1, timeout_s=0.2, queue_wait_s=0.1)
            with self.assertRaises(security.JobTimeout): await g.run(time.sleep, 0.5)       # times out...
            with self.assertRaises(security.Busy): await g.run(lambda: 1)                   # ...but its thread still holds the slot
            await asyncio.sleep(0.6)
            self.assertEqual(await g.run(lambda: 7), 7)                                     # slot freed when the thread finished
        asyncio.run(go())


if __name__ == "__main__":
    unittest.main()
