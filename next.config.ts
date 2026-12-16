import type { NextConfig } from 'next';
const config: NextConfig = {
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
  headers: async () => [{ source: '/(.*)', headers: [
    { key: 'X-Frame-Options', value: 'DENY' }, { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'same-origin' }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ] }],
};
export default config;
