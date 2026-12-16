import type { NextConfig } from 'next';

// Cabeçalhos de segurança globais (auditoria Fase 3C). A Content-Security-Policy (com nonce
// por requisição) é emitida pelo middleware (src/middleware.ts).
// - anti-clickjacking no botão de batida, no totem e no painel (frame-ancestors/X-Frame-Options);
// - geolocalização só na própria origem; câmera reservada à própria origem (biometria futura);
// - respostas da API com dados pessoais nunca vão para cache compartilhado.
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'geolocation=(self), camera=(self), microphone=(), payment=(), usb=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store' }] },
    ];
  },
};

export default nextConfig;
