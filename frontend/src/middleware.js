/**
 * Next.js middleware for route protection.
 * Protects dashboard and org routes from unauthenticated access.
 */

export const config = {
  matcher: ["/dashboard/:path*", "/org/:path*"],
};

export default function middleware(request) {
  const { pathname } = request.nextUrl;
  const refreshToken = request.cookies.get("refreshToken");

  // Allow access to login/register if already has refresh token
  if (pathname.startsWith("/login") || pathname.startsWith("/register")) {
    if (refreshToken) {
      return Response.redirect(new URL("/dashboard", request.url));
    }
    return;
  }

  // Protect dashboard and org routes
  if ((pathname.startsWith("/dashboard") || pathname.startsWith("/org")) && !refreshToken) {
    return Response.redirect(new URL("/login", request.url));
  }

  return;
}
