import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cspReportOnlyHeaders } from './lib/contentSecurityPolicy.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // GIPHY requires browser-side API calls; this is its public browser key.
  env: {
    NEXT_PUBLIC_GIPHY_API_KEY: process.env.NEXT_PUBLIC_GIPHY_API_KEY || process.env.GIPHY || "",
  },
  outputFileTracingRoot: __dirname,
  // #410: the HEIC decoder (WebAssembly) is loaded from node_modules at run time, not bundled.
  serverExternalPackages: ['heic-decode', 'libheif-js'],
  // Liz <-> Rob "Make clearer" reads the unchanged standards file at runtime.
  outputFileTracingIncludes: {
    '/api/chat/club/reports/**': ['./content/club-reports/**/*.md', './content/club-reports/**/*.json'],
    '/api/chat/clarity/**': ['./lib/clarity/COMMUNICATION_STANDARDS.md'],
    '/api/chat/inbox': ['./lib/clarity/COMMUNICATION_STANDARDS.md'],
    // #344: the FAQ drafting AI reads the chat guide at runtime.
    '/api/chat/faq/suggestions': ['./content/chat-guide.md'],
    '/api/chat/faq/suggestions/reanswer': ['./content/chat-guide.md'],
    // Stock Club journal: the admin-only chart route reads its pictures (kept outside public/) at runtime.
    '/api/admin/stock-club-alerts/chart/[day]/[ticker]': ['./content/club-journal/**/*.webp'],
    // The members' chart route (Booker Stock Club room access) reads the same pictures.
    '/api/chat/club/journal/chart/[day]/[ticker]': ['./content/club-journal/**/*.webp'],
  },
  // The chart routes above need only their pictures: keep the rest of the project out of their functions.
  outputFileTracingExcludes: {
    '/api/admin/stock-club-alerts/chart/[day]/[ticker]': [
      './.next/cache/**', './docs/**', './public/**', './scripts/**', './supabase/**', './data/**',
      './lib/__tests__/**', './tsconfig.tsbuildinfo', './package-lock.json',
    ],
    '/api/chat/club/journal/chart/[day]/[ticker]': [
      './.next/cache/**', './docs/**', './public/**', './scripts/**', './supabase/**', './data/**',
      './lib/__tests__/**', './tsconfig.tsbuildinfo', './package-lock.json',
    ],
  },
  // #519: pages also carry a watch-only content security policy (reports, blocks nothing). It is a
  // fixed string worked out here at build time; CSP_REPORT_ONLY=off leaves it out.
  async headers() { return [{source:'/chat-sw.js',headers:[{key:'Cache-Control',value:'no-cache, no-store, must-revalidate'}]}, ...cspReportOnlyHeaders()]; },
  async redirects() {
    return [{source: "/", has: [{type: "host", value: "(?:chat|app)\\.robbooker\\.com"}], destination: "/chat", permanent: false}];
  },
  async rewrites() {
    return [
      {
        source: '/houston',
        destination: '/houston/index.html',
      },
      {
        source: '/houston/slides',
        destination: '/houston/slides/index.html',
      },
      {
        source: '/morning-process',
        destination: '/morning-process.html',
      },
      {
        // #598: Rob's public essay "How to Become a Trader" (a plain static page, no sign-in).
        source: '/identity',
        destination: '/identity/index.html',
      },
    ];
  },
};

export default nextConfig;
