// A small per-instance, per-client sliding-window limiter for route handlers (bounded memory). It bounds abuse of one serverless instance; the host's
// firewall rate limit is the global control. Returns a 429 Response when the client is over its budget, otherwise null.
const windows = new Map<string, number[]>();
const MAX_KEYS = 5000;

export function rateLimit(request: Request, scope: string, perMinute: number): Response | null {
  const h = request.headers;
  const ip = (h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "local").trim().slice(0, 64);
  const key = `${scope}:${ip}`, now = Date.now();
  const hits = (windows.get(key) ?? []).filter((t) => t > now - 60_000);
  if (hits.length >= perMinute) {
    windows.set(key, hits);
    return Response.json({ error: "rate limit exceeded" }, { status: 429, headers: { "Retry-After": String(Math.ceil((hits[0] + 60_000 - now) / 1000)), "Cache-Control": "no-store" } });
  }
  hits.push(now);
  windows.delete(key); windows.set(key, hits);                      // most recently used last
  while (windows.size > MAX_KEYS) windows.delete(windows.keys().next().value as string);
  return null;
}
