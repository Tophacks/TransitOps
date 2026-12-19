import type { NextConfig } from "next";

const dev = process.env.NODE_ENV === "development";

// Hosts the app legitimately talks to (map tiles / glyphs, the GRT open-data API is called server-side only).
// The SUMO digital-twin WebSocket is configured at build time; allow exactly that origin, nothing broader.
const sumo = (() => { try { const u = new URL(process.env.NEXT_PUBLIC_SUMO_WS_URL ?? ""); return `${u.protocol}//${u.host}`; } catch { return ""; } })();
const connect = ["'self'", "https://tiles.openfreemap.org", "https://*.openstreetmap.org", "https://tile.googleapis.com", sumo, dev ? "ws://localhost:*" : ""].filter(Boolean).join(" ");

/**
 * Content-Security-Policy. Three.js, Pyodide (WebAssembly) and the workers need: `wasm-unsafe-eval`, `worker-src blob:`, `img-src blob: data:`.
 * Next.js emits small inline bootstrap scripts, hence `'unsafe-inline'` for scripts (a nonce would force every page to be dynamic); everything that
 * can do damage otherwise is closed: no plugins, no <base> hijack, no framing, forms only to ourselves.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.openstreetmap.org https://tiles.openfreemap.org https://tile.googleapis.com https://assets.ion.cesium.com/google-credit.png",
  "font-src 'self' data: https://tiles.openfreemap.org",
  `connect-src ${connect}`,
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async rewrites() {
    if (dev) {
      return [
        {
          source: "/api/:path*",
          destination: "http://localhost:8000/api/:path*",
        },
      ];
    }

    return [];
  },
};

export default nextConfig;
