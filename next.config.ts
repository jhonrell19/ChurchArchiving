import type { NextConfig } from 'next'

const privateHeaders = [
  { key: 'Cache-Control', value: 'private, no-store, no-cache, must-revalidate, max-age=0' },
  { key: 'Pragma', value: 'no-cache' },
  { key: 'Expires', value: '0' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
]

const guardedPaths = [
  '/admin/:path*', '/dashboard/:path*', '/staff/:path*',
  '/burial-admin/:path*', '/complete-profile/:path*',
  '/office-reports/:path*', '/claims/:path*', '/appointments/:path*',
  '/staff-mfa', '/login', '/verification', '/api/:path*',
]

// Every page and API response (security test, Dec 2026): no framing by other
// sites (clickjacking), HTTPS only, no MIME sniffing, minimal referrer data,
// and no camera/microphone/location access. Kept free of script rules so the
// Google sign-in button and YouTube homily embeds keep working.
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
]

const nextConfig: NextConfig = {
  reactCompiler: true,
  poweredByHeader: false,
  experimental: { proxyClientMaxBodySize: '100mb' },
  async headers() {
    // Complements per-request Proxy headers: dynamic private documents may
    // never be stored by intermediate CDN/browser HTTP caches.
    return [
      { source: '/:path*', headers: securityHeaders },
      ...guardedPaths.map(source => ({ source, headers: privateHeaders })),
    ]
  },
}

export default nextConfig
