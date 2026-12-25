import { NextResponse, type NextRequest } from "next/server";

const api = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
const socket = process.env.SOCKET_URL ?? "";

/** A page that can drive other computers must never run a script we didn't ship, hence a fresh nonce per request. */
export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/") {
    const signed = request.cookies.has("__Host-rm_session") || request.cookies.has("rm_session");
    if (signed) return NextResponse.redirect(new URL("/dashboard", request.url));
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'", // The terminal sets inline styles.
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    `connect-src 'self'${api ? ` ${api} ${api.replace(/^http/, "ws")}` : ""}${socket && ` ${socket}`}${dev ? " ws:" : ""}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = { matcher: ["/((?!api/|ws|_next/static|_next/image|.*\\.(?:svg|png|ico|txt|xml)$).*)"] };
