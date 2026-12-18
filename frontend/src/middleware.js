/**
 * Next.js middleware for route protection.
 * Protects dashboard and org routes from unauthenticated access.
 */

export const config = {
  matcher: ["/dashboard/:path*", "/org/:path*"],
};

export default function middleware(request) {
  const { pathname } = request.nextUrl;
  const token = request.headers.get("authorization");

  // Allow access to login/register if already has token
  if (pathname.startsWith("/login") || pathname.startsWith("/register")) {
    if (token) {
      return Response.redirect(new URL("/dashboard", request.url));
    }
    return;
  }

  // Protect dashboard and org routes
  if ((pathname.startsWith("/dashboard") || pathname.startsWith("/org")) && !token) {
    return Response.redirect(new URL("/login", request.url));
  }

  return;
}
