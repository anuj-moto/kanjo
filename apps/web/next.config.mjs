/** @type {import('next').NextConfig} */
export default {
  transpilePackages: ['@ki/core', '@ki/reader'], // the ledger engine and the bill reader ship as TypeScript source
  // Run as is on the server: the PDF reader for uploaded POS reports, and the Excel and PDF writers for the owner's
  // exports.
  serverExternalPackages: ['unpdf', 'exceljs', '@react-pdf/renderer'],
  // The PDF exports are set in Inter, which has the rupee sign (₹) Geist lacks; its files ship with the export route.
  outputFileTracingIncludes: { '/insights/export': ['./server/reports/fonts/*.ttf'] },
  devIndicators: false, // the floating badge sat over the tab bar; build and runtime errors still show
  // Safety headers for the live app: never framed by another site, no type guessing, camera only for this app.
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
      ],
    }];
  },
  experimental: {
    // Bill photos are shrunk in the browser first; this is the safety net for a phone that can't shrink them.
    serverActions: { bodySizeLimit: '6mb' },
  },
};
