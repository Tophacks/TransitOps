"""Request hardening shared by the TransitOps API and the SUMO service (no paid services, no accounts).

* `SecurityMiddleware` (pure ASGI): request-size limit (declared and streamed), per-client rate limit with a stricter budget for the heavy simulation
  endpoints, security headers on every response, WebSocket origin / connection-count / lifetime limits.
* `HeavyGate`: a concurrency limit and an execution timeout for CPU-bound work. A timed-out job cannot be killed (it is a Python thread), so its slot is
  only released when the thread really finishes: a flood of slow requests cannot pile up more CPU work than `max_concurrent` jobs.
* `production()`: debug interfaces (OpenAPI / docs) are off in production.

Everything is configurable by environment variable; the defaults are safe for a small public deployment. State is per process: on a serverless host each
instance enforces its own limits, so they bound abuse per instance rather than globally (put the host's firewall / WAF rate limit in front for a global cap).
"""
from __future__ import annotations

import asyncio
import os
import time
from collections import OrderedDict, deque
from typing import Callable, Iterable
from urllib.parse import urlsplit


def _int(name: str, default: int) -> int:
    try:
        return max(1, int(os.environ.get(name, default)))
    except ValueError:
        return default


def production() -> bool:
    env = os.environ.get("TRANSITOPS_ENV", "").lower()
    if env:
        return env == "production"
    return bool(os.environ.get("VERCEL") or os.environ.get("RENDER"))


class SlidingWindow:
    """Per-key sliding-window counter with bounded memory (least recently seen keys are dropped first)."""

    def __init__(self, limit: int, window_s: float, max_keys: int = 20000, clock: Callable[[], float] = time.monotonic):
        self.limit, self.window, self.max_keys, self.clock = limit, window_s, max_keys, clock
        self.hits: OrderedDict[str, deque[float]] = OrderedDict()

    def allow(self, key: str) -> tuple[bool, float]:
        """(allowed, retry_after_seconds)."""
        now = self.clock()
        q = self.hits.get(key)
        if q is None:
            q = self.hits[key] = deque()
            while len(self.hits) > self.max_keys:
                self.hits.popitem(last=False)
        else:
            self.hits.move_to_end(key)
        while q and q[0] <= now - self.window:
            q.popleft()
        if len(q) >= self.limit:
            return False, max(0.0, q[0] + self.window - now)
        q.append(now)
        return True, 0.0


def client_ip(scope, trust_proxy: bool) -> str:
    if trust_proxy:
        headers = {k: v for k, v in scope.get("headers", [])}
        # The platform (Vercel / Render) overwrites these; the first hop is the real client. Only trusted behind such a proxy.
        for name in (b"x-real-ip", b"x-forwarded-for"):
            v = headers.get(name)
            if v:
                return v.decode("latin-1").split(",")[0].strip()[:64]
    client = scope.get("client")
    return client[0] if client else "unknown"


API_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"no-referrer"),
    (b"cross-origin-resource-policy", b"same-origin"),
    (b"cache-control", b"no-store"),
    (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'"),
]


async def _send_json(send, status: int, detail: str, extra: Iterable[tuple[bytes, bytes]] = ()):
    body = ('{"detail":"%s"}' % detail).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()), *API_HEADERS, *extra]})
    await send({"type": "http.response.body", "body": body})


class SecurityMiddleware:
    def __init__(self, app, *, max_body: int | None = None, rate_per_min: int | None = None, heavy_per_min: int | None = None,
                 heavy_paths: tuple[str, ...] = ("/api/simulate",), allowed_origins: Iterable[str] | None = None,
                 trust_proxy: bool | None = None, ws_max_per_ip: int | None = None, ws_max_total: int | None = None,
                 ws_max_seconds: int | None = None, clock: Callable[[], float] = time.monotonic):
        self.app = app
        self.max_body = max_body or _int("TRANSITOPS_MAX_BODY_BYTES", 64 * 1024)
        self.rate = SlidingWindow(rate_per_min or _int("TRANSITOPS_RATE_PER_MIN", 120), 60.0, clock=clock)
        self.heavy = SlidingWindow(heavy_per_min or _int("TRANSITOPS_HEAVY_PER_MIN", 12), 60.0, clock=clock)
        self.heavy_paths = heavy_paths
        env_origins = [o.strip() for o in os.environ.get("TRANSITOPS_ALLOWED_ORIGINS", "").split(",") if o.strip()]
        self.origins = set(allowed_origins if allowed_origins is not None else env_origins)
        self.trust_proxy = production() if trust_proxy is None else trust_proxy
        self.ws_max_per_ip = ws_max_per_ip or _int("TRANSITOPS_WS_PER_IP", 2)
        self.ws_max_total = ws_max_total or _int("TRANSITOPS_WS_TOTAL", 8)
        self.ws_max_seconds = ws_max_seconds or _int("TRANSITOPS_WS_MAX_SECONDS", 900)
        self.ws_open: dict[str, int] = {}

    # ------------------------------------------------------------------ http
    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket":
            return await self.websocket(scope, receive, send)
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        ip = client_ip(scope, self.trust_proxy)
        path = scope.get("path", "")
        if scope["method"] != "OPTIONS":
            ok, retry = self.rate.allow(ip)
            if ok and scope["method"] in ("POST", "PUT", "PATCH") and any(path.startswith(p) for p in self.heavy_paths):
                ok, retry = self.heavy.allow(ip)
            if not ok:
                return await _send_json(send, 429, "rate limit exceeded", [(b"retry-after", str(int(retry) + 1).encode())])
        headers = {k: v for k, v in scope.get("headers", [])}
        declared = headers.get(b"content-length")
        if declared is not None:
            try:
                if int(declared) > self.max_body:
                    return await _send_json(send, 413, "request body too large")
            except ValueError:
                return await _send_json(send, 400, "bad content-length")
        elif scope["method"] in ("POST", "PUT", "PATCH") and b"chunked" not in headers.get(b"transfer-encoding", b""):
            return await _send_json(send, 411, "content-length required")

        received = 0
        too_big = False

        async def limited_receive():
            nonlocal received, too_big
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_body:
                    too_big = True
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        started = False

        async def guarded_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                if too_big:
                    return
                started = True
                message = {**message, "headers": [(k, v) for k, v in message.get("headers", []) if k.lower() not in {h for h, _ in API_HEADERS}] + API_HEADERS}
            elif too_big and not started:
                return
            await send(message)

        await self.app(scope, limited_receive, guarded_send)
        if too_big and not started:
            await _send_json(send, 413, "request body too large")

    # ------------------------------------------------------------- websocket
    async def websocket(self, scope, receive, send):
        headers = {k: v for k, v in scope.get("headers", [])}
        origin = headers.get(b"origin", b"").decode("latin-1")
        if production() or self.origins:
            host = urlsplit(origin).netloc if origin else ""
            allowed = {urlsplit(o).netloc or o for o in self.origins}
            if not origin or (host not in allowed and host != headers.get(b"host", b"").decode("latin-1")):
                return await send({"type": "websocket.close", "code": 1008})
        ip = client_ip(scope, self.trust_proxy)
        if self.ws_open.get(ip, 0) >= self.ws_max_per_ip or sum(self.ws_open.values()) >= self.ws_max_total:
            return await send({"type": "websocket.close", "code": 1013})
        ok, _ = self.rate.allow(ip)
        if not ok:
            return await send({"type": "websocket.close", "code": 1013})
        self.ws_open[ip] = self.ws_open.get(ip, 0) + 1
        try:
            await asyncio.wait_for(self.app(scope, receive, send), timeout=self.ws_max_seconds)
        except asyncio.TimeoutError:
            try:
                await send({"type": "websocket.close", "code": 1001})
            except Exception:
                pass
        finally:
            self.ws_open[ip] -= 1
            if self.ws_open[ip] <= 0:
                del self.ws_open[ip]


class Busy(Exception):
    pass


class JobTimeout(Exception):
    pass


class HeavyGate:
    """Concurrency limit + execution timeout for synchronous CPU-bound jobs run in worker threads."""

    def __init__(self, max_concurrent: int | None = None, timeout_s: float | None = None, queue_wait_s: float = 2.0):
        self.max = max_concurrent or _int("TRANSITOPS_MAX_CONCURRENT", 2)
        self.timeout = timeout_s or float(_int("TRANSITOPS_JOB_TIMEOUT_S", 25))
        self.queue_wait = queue_wait_s
        self.running = 0
        self._cond: asyncio.Condition | None = None

    def _c(self) -> asyncio.Condition:
        if self._cond is None:
            self._cond = asyncio.Condition()
        return self._cond

    async def run(self, fn, *args, **kwargs):
        cond = self._c()
        async with cond:
            try:
                await asyncio.wait_for(cond.wait_for(lambda: self.running < self.max), timeout=self.queue_wait)
            except asyncio.TimeoutError:
                raise Busy() from None
            self.running += 1
        loop = asyncio.get_running_loop()
        fut = loop.run_in_executor(None, lambda: fn(*args, **kwargs))

        async def release():
            async with cond:
                self.running -= 1
                cond.notify()

        fut.add_done_callback(lambda f: f.cancelled() or f.exception())            # a late failure is not an unretrieved exception
        fut.add_done_callback(lambda _f: loop.create_task(release()))   # the slot frees when the thread ends, not when we give up on it
        try:
            return await asyncio.wait_for(asyncio.shield(fut), timeout=self.timeout)
        except asyncio.TimeoutError:
            raise JobTimeout() from None
