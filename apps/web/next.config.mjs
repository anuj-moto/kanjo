/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@kanjo/core', '@kanjo/reader'], // the ledger engine and the bill reader ship as TypeScript source
  // Run as is on the server: the PDF reader for uploaded POS reports, and the Excel and PDF writers for the owner's
  // exports.
  serverExternalPackages: ['unpdf', 'exceljs', '@react-pdf/renderer'],
  // The PDF exports are set in Inter, the app's own face; its files ship with the export route.
  outputFileTracingIncludes: { '/insights/export': ['./server/reports/fonts/*.ttf'] },
  devIndicators: false, // the floating badge sat over the tab bar; build and runtime errors still show
  // Safety headers for the live app: never framed by another site, no type guessing, camera only for this app.
  // The guest pages at a table (/t/<table code>) are also kept out of search engines, never send their address (the
  // table's code) to another site, and are never stored by a browser or a cache. A later rule wins for the same header.
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
        ],
      },
      {
        source: '/t/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
    ];
  },
  experimental: {
    // Bill photos are shrunk in the browser first; this is the safety net for a phone that can't shrink them.
    serverActions: { bodySizeLimit: '6mb' },
  },
};

export default nextConfig;
