import type { NextConfig } from 'next';

// Cabeçalhos de segurança globais (auditoria Fase 3C + hardening Fase 4D). A
// Content-Security-Policy (com nonce por requisição) é emitida pelo middleware.
// - anti-clickjacking no botão de batida, no totem e no painel (frame-ancestors/X-Frame-Options);
// - menor privilégio de APIs do navegador: só geolocalização na própria origem; câmera
//   desativada até a captura por câmera existir (liberar camera=(self) na Fase 5);
// - isolamento entre origens (COOP/CORP/Origin-Agent-Cluster);
// - respostas da API com dados pessoais nunca vão para cache compartilhado.
// HSTS sem "preload": compromisso de longo prazo, decidir com o domínio definitivo.
const PERMISSIONS_POLICY = [
  'geolocation=(self)',
  'camera=()',
  'microphone=()',
  'payment=()',
  'usb=()',
  'serial=()',
  'hid=()',
  'bluetooth=()',
  'accelerometer=()',
  'gyroscope=()',
  'magnetometer=()',
  'display-capture=()',
  'screen-wake-lock=()',
  'browsing-topics=()',
].join(', ');

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: PERMISSIONS_POLICY },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  { key: 'Origin-Agent-Cluster', value: '?1' },
  { key: 'X-DNS-Prefetch-Control', value: 'off' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Build autocontido para a imagem Docker (node .next/standalone/server.js).
  output: 'standalone',
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store' }] },
    ];
  },
};

export default nextConfig;
