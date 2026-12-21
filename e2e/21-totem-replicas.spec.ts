import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { APP, startReplica, type Replica } from './support/replica';
import { PASSWORD } from './support/users';

// A07-03: totem com duas réplicas do mesmo build (mesmo QR simultâneo, idempotência entre
// réplicas, revogação vista pela outra réplica) e o navegador já pareado (recarga, perda de
// conexão, revogação remota com a tela aberta e despareamento).
test.describe.configure({ mode: 'default' });

const tag = randomUUID().slice(0, 8);
const seed = Number.parseInt(tag.slice(0, 6), 16);
const STORAGE_KEY = 'np_totem_device_key';
const hrEmail = `rh-a0703-${tag}@test.local`;
const empEmail = `colab-a0703-${tag}@test.local`;
const T = { org: '', company: '', branch: '', schedule: '', employee: '' };
let replica: Replica | null = null;
let hr: BrowserContext;
let emp: BrowserContext;

function checkDigits(base: number[], weightsList: number[][]): string {
  const digits = [...base];
  for (const weights of weightsList) {
    const r = digits.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    digits.push(r < 2 ? 0 : 11 - r);
  }
  return digits.join('');
}
const cpf = () => checkDigits(Array.from(String(100_000_000 + (seed % 899_999_999)).padStart(9, '0'), Number), [
  [10, 9, 8, 7, 6, 5, 4, 3, 2], [11, 10, 9, 8, 7, 6, 5, 4, 3, 2],
]);
const cnpj = () => checkDigits(Array.from(`${String(10_000_000 + (seed % 89_999_999)).padStart(8, '0')}0001`, Number), [
  [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
]);

async function one<R>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<R> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as R;
}

async function login(browser: Browser, email: string) {
  const context = await browser.newContext({ baseURL: APP });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(/\/(painel|inicio)$/);
  await page.close();
  return context;
}

async function createDevice(name: string) {
  const res = await hr.request.post('/api/totem/devices', {
    headers: { origin: APP },
    data: { branchId: T.branch, name, totpStepSeconds: 15 },
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { device: { id: string }; deviceKey: string };
  return { deviceId: body.device.id, deviceKey: body.deviceKey };
}

async function revokeDevice(deviceId: string) {
  const res = await hr.request.patch('/api/totem/devices', { headers: { origin: APP }, data: { deviceId } });
  expect(res.status()).toBe(200);
}

async function liveCode(baseUrl: string, deviceKey: string) {
  const res = await emp.request.get(`${baseUrl}/api/totem/qr`, { headers: { 'X-Totem-Device-Key': deviceKey } });
  expect(res.status()).toBe(200);
  return (await res.json()) as { deviceId: string; code: string };
}

function punchQr(baseUrl: string, body: { deviceId: string; totpCode: string; idempotencyKey: string }) {
  return emp.request.post(`${baseUrl}/api/totem/punch-qr`, { data: body });
}

async function punchesOfEmployee() {
  return one<{ id: string; nsr: number }[]>(verifierDb().from('time_punches').select('id,nsr').eq('employee_id', T.employee));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const db = verifierDb();
  T.org = (await one<{ id: string }>(db.from('organizations').insert({ name: `Totem A0703 ${tag}`, slug: `totem-a0703-${tag}` }).select('id').single())).id;
  T.company = (await one<{ id: string }>(db.from('companies').insert({
    organization_id: T.org, legal_name: `Empresa Totem A0703 ${tag} Ltda`, trade_name: 'Empresa Totem', cnpj: cnpj(), time_bank_policy: 'BANK_6M',
  }).select('id').single())).id;
  T.branch = (await one<{ id: string }>(db.from('branches').insert({
    organization_id: T.org, company_id: T.company, name: 'Filial Totem', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
  }).select('id').single())).id;
  T.schedule = (await one<{ id: string }>(db.from('work_schedules').insert({
    organization_id: T.org, name: '5x2 Totem', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
    entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
  }).select('id').single())).id;
  const ids: string[] = [];
  for (const email of [hrEmail, empEmail]) {
    const created = await db.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (created.error) throw new Error(created.error.message);
    ids.push(created.data.user!.id);
  }
  await one(db.from('organization_members').insert([
    { organization_id: T.org, user_id: ids[0]!, role: 'hr' },
    { organization_id: T.org, user_id: ids[1]!, role: 'employee' },
  ]).select('id'));
  T.employee = (await one<{ id: string }>(db.from('employees').insert({
    organization_id: T.org, company_id: T.company, branch_id: T.branch, work_schedule_id: T.schedule,
    full_name: `Colaborador Totem ${tag}`, cpf: cpf(), admission_date: '2025-01-02', user_id: ids[1]!,
  }).select('id').single())).id;

  replica = await startReplica();
  hr = await login(browser, hrEmail);
  emp = await login(browser, empEmail);
});

test.afterAll(async () => {
  await hr?.close();
  await emp?.close();
  replica?.stop();
});

test('mesmo QR ao mesmo tempo em duas réplicas: um 201, um 409 TOTP_REPLAYED, uma marcação', async () => {
  const device = await createDevice(`Totem duplo ${tag}`);
  const { deviceId, code } = await liveCode(APP, device.deviceKey);
  const keys = [randomUUID(), randomUUID()];
  const urls = [APP, replica!.url];
  const responses = await Promise.all(urls.map((url, i) => punchQr(url, { deviceId, totpCode: code, idempotencyKey: keys[i]! })));
  const results = await Promise.all(responses.map(async (r) => ({ status: r.status(), body: await r.json() })));
  expect([...results.map((r) => r.status)].sort()).toEqual([201, 409]);
  const winner = results.findIndex((r) => r.status === 201);
  expect(results[1 - winner]!.body).toMatchObject({ code: 'TOTP_REPLAYED' });
  const punches = await punchesOfEmployee();
  expect(punches).toHaveLength(1);
  expect(Number(results[winner]!.body.receipt.nsr)).toBe(Number(punches[0]!.nsr));

  // Reenvio com a mesma chave de idempotência na outra réplica: mesmo NSR, nada novo.
  const retry = await punchQr(urls[1 - winner]!, { deviceId, totpCode: code, idempotencyKey: keys[winner]! });
  expect(retry.status()).toBeLessThan(300);
  expect(Number((await retry.json()).receipt.nsr)).toBe(Number(punches[0]!.nsr));
  expect(await punchesOfEmployee()).toHaveLength(1);
});

test('revogação feita em uma réplica vale de imediato na outra (QR e kiosk)', async () => {
  const device = await createDevice(`Totem revogado ${tag}`);
  await liveCode(replica!.url, device.deviceKey);
  await revokeDevice(device.deviceId);
  const qr = await emp.request.get(`${replica!.url}/api/totem/qr`, { headers: { 'X-Totem-Device-Key': device.deviceKey } });
  expect(qr.status()).toBe(401);
  const kiosk = await emp.request.post(`${replica!.url}/api/totem/kiosk-punch`, {
    headers: { 'X-Totem-Device-Key': device.deviceKey },
    data: { idempotencyKey: randomUUID(), cpf: cpf(), pin: '000000' },
  });
  expect(kiosk.status()).toBe(401);
});

async function openPairedTotem(browser: Browser, deviceKey: string): Promise<{ kiosk: BrowserContext; page: Page }> {
  const kiosk = await browser.newContext({ baseURL: APP });
  const page = await kiosk.newPage();
  await page.goto('/totem');
  await page.getByLabel('Chave do Dispositivo (X-Totem-Device-Key)').fill(deviceKey);
  await page.getByRole('button', { name: 'Ativar Modo Totem' }).click();
  await expect(page.locator('div.font-mono.text-4xl')).toHaveText(/\d{3}\s?\d{3}/);
  return { kiosk, page };
}

test('navegador pareado: recarga mantém o pareamento e a perda de conexão não apaga a chave', async ({ browser }) => {
  test.setTimeout(90_000);
  const device = await createDevice(`Totem tela ${tag}`);
  const { kiosk, page } = await openPairedTotem(browser, device.deviceKey);
  try {
    await page.reload();
    await expect(page.locator('div.font-mono.text-4xl')).toHaveText(/\d{3}\s?\d{3}/);
    await expect(page.getByRole('heading', { name: 'Parear Dispositivo Kiosk' })).toHaveCount(0);

    await kiosk.setOffline(true);
    await expect(page.getByText('Sem conexão com o servidor. Tentando reconectar...')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)).toBe(device.deviceKey);
    await kiosk.setOffline(false);
    await expect(page.getByText('Sem conexão com o servidor. Tentando reconectar...')).toBeHidden({ timeout: 30_000 });
    await expect(page.locator('div.font-mono.text-4xl')).toHaveText(/\d{3}\s?\d{3}/);
  } finally {
    await kiosk.close();
  }
});

test('revogação remota com a tela aberta: mensagem, sem código, chave mantida; desparear limpa', async ({ browser }) => {
  test.setTimeout(90_000);
  const device = await createDevice(`Totem remoto ${tag}`);
  const { kiosk, page } = await openPairedTotem(browser, device.deviceKey);
  try {
    await revokeDevice(device.deviceId);
    await expect(page.getByText('Chave do Totem inválida ou dispositivo revogado.')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('div.font-mono.text-4xl')).toHaveCount(0);
    expect(await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)).toBe(device.deviceKey);

    await page.getByRole('button', { name: 'Desparear' }).click();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Parear Dispositivo Kiosk' })).toBeVisible();
    expect(await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)).toBeNull();
  } finally {
    await kiosk.close();
  }
});
