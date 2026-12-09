import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// RailOps is a private preview: it stays closed until it is explicitly approved for public release.
//   - production without RAILOPS_ACCESS_KEY: /railops (and its vendored assets) answer 404 for everyone
//   - with RAILOPS_ACCESS_KEY: open /railops?key=<key> once; an httpOnly cookie then admits that browser
//   - development: open, so it can be worked on locally
// To release it publicly later, delete this file (or remove the matcher): no other code depends on it.
const COOKIE = "railops_access";

async function token(key: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`railops:${key}`));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a: string, b: string) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

export async function proxy(req: NextRequest) {
  const key = process.env.RAILOPS_ACCESS_KEY;
  const closed = () => new NextResponse("Not found", { status: 404, headers: { "x-robots-tag": "noindex" } });
  if (!key) return process.env.NODE_ENV === "production" ? closed() : NextResponse.next();
  const want = await token(key), have = req.cookies.get(COOKIE)?.value ?? "";
  if (have && same(have, want)) return NextResponse.next();
  const given = req.nextUrl.searchParams.get("key");
  if (given && same(await token(given), want)) {
    const url = req.nextUrl.clone(); url.searchParams.delete("key");
    const res = NextResponse.redirect(url);
    res.cookies.set(COOKIE, want, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/railops", maxAge: 60 * 60 * 12 });
    return res;
  }
  return closed();
}

export const config = { matcher: ["/railops", "/railops/:path*"] };
