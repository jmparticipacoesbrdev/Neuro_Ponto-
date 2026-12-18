import { randomUUID } from 'node:crypto';
import { expect, request as playwrightRequest, test, type APIRequestContext } from '@playwright/test';
import { verifierDb } from './support/env';
import { APP, startReplica, type Replica } from './support/replica';
import { USERS } from './support/users';

// A04-04: duas réplicas do mesmo build standalone compartilham as cotas pelo Postgres, e
// o IP gravado como evidência segue TRUSTED_PROXY_COUNT (1 no E2E: vale o último item).
test.describe.configure({ mode: 'default' });

let replica: Replica | null = null;
const ctx: { a?: APIRequestContext; b?: APIRequestContext } = {};

test.beforeAll(async () => {
  test.setTimeout(60_000);
  replica = await startReplica();
  ctx.a = await playwrightRequest.newContext({ baseURL: APP });
  ctx.b = await playwrightRequest.newContext({ baseURL: replica.url });
});

test.afterAll(async () => {
  await ctx.a?.dispose();
  await ctx.b?.dispose();
  replica?.stop();
});

const replicas = () => [ctx.a!, ctx.b!];
const syntheticIp = () => `198.51.100.${10 + Math.floor(Math.random() * 240)}`;

test('convites alternados entre réplicas: 10 passam pelo limite, os 2 seguintes recebem 429 em cada réplica', async () => {
  const ip = syntheticIp();
  const claim = (api: APIRequestContext) =>
    api.post('/api/invitations/claim', {
      headers: { 'x-forwarded-for': `203.0.113.250, ${ip}` },
      data: { token: 'token-invalido-a0404', cpf: '52998224725' },
    });
  const statuses: number[] = [];
  for (let i = 0; i < 12; i++) statuses.push((await claim(replicas()[i % 2]!)).status());
  expect(statuses.slice(0, 10).every((s) => s !== 429)).toBe(true);
  expect(statuses.slice(10)).toEqual([429, 429]);
});

test('kiosk por CPF entre réplicas: a 11ª tentativa no mesmo dispositivo e CPF recebe 429', async () => {
  const deviceKey = `np_totem_a0404_${randomUUID()}`;
  const attempt = (api: APIRequestContext) =>
    api.post('/api/totem/kiosk-punch', {
      headers: { 'X-Totem-Device-Key': deviceKey, 'x-forwarded-for': syntheticIp() },
      data: { idempotencyKey: randomUUID(), cpf: '11144477735', pin: '000000' },
    });
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await attempt(replicas()[i % 2]!)).status());
  expect(statuses.slice(0, 10).every((s) => s !== 429)).toBe(true);
  expect(statuses[10]).toBe(429);
});

test('ciência de aviso: o IP gravado é o do proxy confiável, não o forjado à esquerda', async ({ browser }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const title = `IP evidência ${randomUUID().slice(0, 8)}`;
  const created = await hr.request.post('/api/notices', {
    headers: { origin: APP },
    data: { title, body: 'Aviso para conferir o IP gravado na ciência (A04-04).' },
  });
  expect(created.status()).toBeLessThan(300);
  await hr.close();
  const { data: notice, error } = await verifierDb().from('notices').select('id').eq('title', title).single();
  if (error) throw new Error(error.message);

  const joao = await browser.newContext({ storageState: USERS.joao.storage });
  const ack = await joao.request.post(`/api/notices/${notice.id}/ack`, {
    headers: { origin: APP, 'x-forwarded-for': '6.6.6.6, 203.0.113.77' },
  });
  expect(ack.status()).toBeLessThan(300);
  await joao.close();

  const { data: rows } = await verifierDb()
    .from('notice_acknowledgments').select('acknowledged_ip').eq('notice_id', notice.id);
  expect(rows?.map((r) => String(r.acknowledged_ip))).toEqual(['203.0.113.77']);
});
