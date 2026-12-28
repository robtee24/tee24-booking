// proxy.ts — Next 16 request proxy (formerly middleware.ts). Runs on the Node
// runtime in front of admin + member routes; see `config.matcher` below.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const ADMIN_PAGE_PATHS = /^\/admin(\/.*)?$/;
const ADMIN_API_PATHS = /^\/api\/admin(\/.*)?$/;
const PUBLIC_ADMIN_PATHS = new Set([
  "/admin/login",
  // Login/session endpoints must be reachable without a session.
  "/api/admin/auth/start",
  "/api/admin/auth/verify",
  "/api/admin/auth/2fa/login-verify",
  "/api/admin/auth/session",
  "/api/admin/auth/logout",
]);

// Member-facing pages live on the clubhouse host once MEMBER_BASE_URL is set
// (e.g. https://clubhouse.tee24.golf). Requests for those pages that arrive on
// another host (reservations.tee24.golf, *.vercel.app) are redirected so the
// address bar, cookies and shared links all agree. API routes are untouched.
const MEMBER_PATHS = /^\/(signup|signup-staging|daypass|pay|sign|portal|gift|redeem)(\/.*)?$/;

/** Request header carrying the portal page that was asked for (see app/portal/(app)/layout.tsx). */
const PORTAL_PATH_HEADER = "x-tee24-portal-path";

function memberHostRedirect(request: NextRequest): NextResponse | null {
  const target = (process.env.MEMBER_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!target) return null;
  const { pathname } = request.nextUrl;
  if (!MEMBER_PATHS.test(pathname)) return null;
  let targetHost: string;
  try {
    targetHost = new URL(target).host;
  } catch {
    return null;
  }
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  if (!host || host === targetHost || host.startsWith("localhost") || host.startsWith("127.0.0.1")) return null;
  const url = new URL(`${target}${pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(url, 308);
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const hop = memberHostRedirect(request);
  if (hop) return hop;

  if (PUBLIC_ADMIN_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  const isApi = ADMIN_API_PATHS.test(pathname);
  if (!isApi && !ADMIN_PAGE_PATHS.test(pathname)) {
    // The portal is told which page was asked for, so a member who has to sign in first
    // (a link in a text, say) lands on that page afterwards and not on the home page.
    // Always set here, so it is never whatever the browser sent.
    if (pathname.startsWith("/portal/")) {
      const headers = new Headers(request.headers);
      headers.set(PORTAL_PATH_HEADER, `${pathname}${request.nextUrl.search}`);
      return NextResponse.next({ request: { headers } });
    }
    return NextResponse.next();
  }

  // Call session API route (Node.js runtime)
  const sessionRes = await fetch(
    new URL("/api/admin/auth/session", request.url).toString(),
    {
      method: "GET",
      headers: {
        cookie: request.headers.get("cookie") || "",
      },
    }
  );

  if (!sessionRes.ok) {
    if (isApi) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/admin/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Session is valid. Route handlers re-derive the admin from the cookie via
  // lib/api-auth.ts; nothing about the session is forwarded in headers (the old
  // x-admin-id / x-admin-role response headers were never consumed and only
  // leaked the admin id + role to the browser).
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*", "/signup/:path*", "/signup-staging/:path*", "/daypass/:path*", "/pay/:path*", "/sign/:path*", "/portal/:path*", "/gift/:path*", "/redeem/:path*"],
};
