import { expect, test } from '@playwright/test';
import { verifierDb } from './support/env';

// Rate limit persistente (Postgres): 10 claims de convite por IP a cada 15 min.
// O servidor do E2E confia em 1 proxy (TRUSTED_PROXY_COUNT=1), então o IP vem do
// último elemento do X-Forwarded-For.
test('claim de convite: o 11º pedido do mesmo IP recebe 429 e outro IP segue liberado', async ({ request }) => {
  const ip = `198.51.100.${10 + Math.floor(Math.random() * 200)}`;
  const claim = (fromIp: string) =>
    request.post('/api/invitations/claim', {
      headers: { 'x-forwarded-for': `203.0.113.250, ${fromIp}` },
      data: { token: 'token-invalido-e2e', cpf: '52998224725' },
    });

  for (let i = 0; i < 10; i++) {
    expect((await claim(ip)).status()).toBe(401);
  }
  const limited = await claim(ip);
  expect(limited.status()).toBe(429);
  expect(await limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
  expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);

  expect((await claim(`${ip.split('.').slice(0, 3).join('.')}.251`)).status()).toBe(401);
});

test('a RPC de rate limit exige prova HMAC até para o service_role', async () => {
  const { data, error } = await verifierDb().rpc('consume_rate_limit', {
    p_bucket: 'invitation_claim:ip',
    p_subject: 'a'.repeat(64),
    p_proof: 'b'.repeat(64),
  });
  expect(data).toBeNull();
  expect(error?.code).toBe('42501');
});
