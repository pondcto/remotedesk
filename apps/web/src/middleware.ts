import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const signed = request.cookies.has("__Host-rm_session") || request.cookies.has("rm_session");
  if (signed) return NextResponse.redirect(new URL("/dashboard", request.url));
}

export const config = { matcher: "/" };
