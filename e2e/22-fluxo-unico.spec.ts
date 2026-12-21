import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext } from '@playwright/test';
import { verifierDb } from './support/env';
import { APP, startReplica, type Replica } from './support/replica';
import { PASSWORD } from './support/users';

// A10-01 (Desenho A): fluxo único de um colaborador pela aplicação, sem deslocar o tempo.
// Novembro entra pelo caminho legítimo para datas passadas (inclusões pedidas pelo colaborador
// e aprovadas pelo RH, com transferência de filial no meio) e é fechado, com espelho em PDF e
// folha. Dezembro entra pelo totem real nas duas réplicas (kiosk, reenvio idempotente, volta de
// filial e QR). Fechamento e folha de dezembro só depois de a competência terminar (manual).
const tag = randomUUID().slice(0, 8);
const seed = Number.parseInt(tag.slice(0, 6), 16);
const PIN = '739204';
const hrEmail = `rh-a1001-${tag}@test.local`;
const empEmail = `colab-a1001-${tag}@test.local`;
const T = { org: '', company: '', sp: '', cg: '', schedule: '', employee: '', cpf: '', name: `Colaborador Fluxo ${tag}` };
let replica: Replica | null = null;

function checkDigits(base: number[], weightsList: number[][]): string {
  const digits = [...base];
  for (const weights of weightsList) {
    const r = digits.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    digits.push(r < 2 ? 0 : 11 - r);
  }
  return digits.join('');
}
const cpfFrom = (n: number) => checkDigits(Array.from(String(100_000_000 + (n % 899_999_999)).padStart(9, '0'), Number), [
  [10, 9, 8, 7, 6, 5, 4, 3, 2], [11, 10, 9, 8, 7, 6, 5, 4, 3, 2],
]);
const cnpjFrom = (n: number) => checkDigits(Array.from(`${String(10_000_000 + (n % 89_999_999)).padStart(8, '0')}0001`, Number), [
  [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
]);
const cpfMask = (c: string) => `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}`;

async function one<R>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<R> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as R;
}

async function login(browser: Browser, email: string, baseURL = APP) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(/\/(painel|inicio)$/);
  await page.close();
  return context;
}

async function punchesOfEmployee() {
  const db = verifierDb();
  const punches = await one<{ id: string; nsr: number; punched_at: string; source: string }[]>(
    db.from('time_punches').select('id,nsr,punched_at,source').eq('employee_id', T.employee).order('nsr'),
  );
  const zones = await one<{ punch_id: string; zone: string }[]>(
    db.from('rep_fiscal_records').select('punch_id,zone').in('punch_id', punches.map((p) => p.id)),
  );
  return punches.map((p) => ({ ...p, zone: zones.find((z) => z.punch_id === p.id)?.zone }));
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = verifierDb();
  T.org = (await one<{ id: string }>(db.from('organizations').insert({ name: `Fluxo A1001 ${tag}`, slug: `fluxo-a1001-${tag}` }).select('id').single())).id;
  T.company = (await one<{ id: string }>(db.from('companies').insert({
    organization_id: T.org, legal_name: `Empresa Fluxo A1001 ${tag} Ltda`, trade_name: 'Empresa Fluxo', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
  }).select('id').single())).id;
  const branches = await one<{ id: string; name: string }[]>(db.from('branches').insert([
    { organization_id: T.org, company_id: T.company, name: 'Matriz SP', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo' },
    { organization_id: T.org, company_id: T.company, name: 'Filial CG', geofence_mode: 'NONE', timezone: 'America/Campo_Grande' },
  ]).select('id,name'));
  T.sp = branches.find((b) => b.name === 'Matriz SP')!.id;
  T.cg = branches.find((b) => b.name === 'Filial CG')!.id;
  T.schedule = (await one<{ id: string }>(db.from('work_schedules').insert({
    organization_id: T.org, name: '5x2 Fluxo', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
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
  T.cpf = cpfFrom(seed + 1);
  T.employee = (await one<{ id: string }>(db.from('employees').insert({
    organization_id: T.org, company_id: T.company, branch_id: T.sp, work_schedule_id: T.schedule,
    full_name: T.name, cpf: T.cpf, admission_date: '2025-01-02', user_id: ids[1]!,
  }).select('id').single())).id;
  replica = await startReplica();
});

test.afterAll(() => replica?.stop());

test('fluxo único: novembro por inclusões aprovadas e fechado, dezembro pelo totem em duas réplicas', async ({ browser }) => {
  test.setTimeout(300_000);
  const hr: BrowserContext = await login(browser, hrEmail);
  const emp: BrowserContext = await login(browser, empEmail);
  const hrApi = hr.request;
  const empApi = emp.request;

  const include = async (shiftDate: string, at: string, type: 'IN' | 'OUT') => {
    const req = await empApi.post('/api/adjustments', {
      data: { adjustmentType: 'INCLUDE_PUNCH', shiftDate, requestedPunchedAt: at, requestedPunchType: type, reason: 'Marcação de novembro registrada fora do totem' },
    });
    expect(req.status(), `inclusão ${at}`).toBeLessThan(300);
    const { adjustment } = (await req.json()) as { adjustment: { id: string } };
    const id = adjustment.id;
    const review = await hrApi.post(`/api/adjustments/${id}/review`, { data: { decision: 'APPROVED' } });
    expect(review.status(), `aprovação ${at}`).toBeLessThan(300);
  };
  const transfer = async (branchId: string) => {
    const res = await hrApi.patch('/api/admin/employees', { data: { id: T.employee, branchId } });
    expect(res.status(), 'transferência').toBe(200);
  };

  await test.step('novembro: inclusões em SP, transferência para CG, inclusões em CG', async () => {
    await include('2026-11-03', '2026-11-03T11:00:00.000Z', 'IN');
    await include('2026-11-03', '2026-11-03T20:00:00.000Z', 'OUT');
    await include('2026-11-04', '2026-11-04T11:00:00.000Z', 'IN');
    await include('2026-11-04', '2026-11-04T20:00:00.000Z', 'OUT');
    await transfer(T.cg);
    await include('2026-11-10', '2026-11-10T12:00:00.000Z', 'IN');
    await include('2026-11-10', '2026-11-10T21:00:00.000Z', 'OUT');
  });

  let timesheetId = '';
  await test.step('RH fecha novembro pela tela e baixa o espelho em PDF', async () => {
    const page = await hr.newPage();
    await page.goto('/painel/fechamento?month=2026-11');
    const row = page.getByRole('row', { name: new RegExp(T.name) });
    await row.getByRole('button', { name: 'Fechar Espelho' }).click();
    await expect(page.getByText(`Espelho 2026-11 de ${T.name} fechado`)).toBeVisible();
    const link = row.getByRole('link', { name: 'Baixar PDF' });
    timesheetId = (await link.getAttribute('href'))!.split('/').pop()!;
    const pdf = await hrApi.get(`/api/pdf/timesheet/${timesheetId}`);
    expect(pdf.status()).toBe(200);
    expect((await pdf.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const ts = await one<{ totals_json: { workedClockMinutes: number } }>(
      verifierDb().from('monthly_timesheets').select('totals_json').eq('id', timesheetId).single(),
    );
    expect(ts.totals_json.workedClockMinutes).toBe(3 * 540);
    await page.close();
  });

  await test.step('folha de novembro pela tela: CSV com o colaborador e auditoria dos bytes', async () => {
    const page = await hr.newPage();
    await page.goto('/painel/relatorios?month=2026-11');
    await expect(page.getByRole('rowheader', { name: new RegExp(T.name) })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Baixar CSV' }).click();
    const file = await download;
    const body = readFileSync((await file.path())!);
    expect(body.toString('utf8')).toContain(cpfMask(T.cpf));
    const sha = createHash('sha256').update(body).digest('hex');
    const events = await one<{ metadata: { file_sha256: string } }[]>(
      verifierDb().from('security_audit_events').select('metadata').eq('organization_id', T.org).eq('event_type', 'PAYROLL_EXPORTED'),
    );
    expect(events.map((e) => e.metadata.file_sha256)).toContain(sha);
    await page.close();
  });

  const devices: Record<'sp' | 'cg', { id: string; key: string }> = { sp: { id: '', key: '' }, cg: { id: '', key: '' } };
  await test.step('RH cria os totens e define o PIN', async () => {
    for (const [key, branchId] of [['sp', T.sp], ['cg', T.cg]] as const) {
      const res = await hrApi.post('/api/totem/devices', { data: { branchId, name: `Totem ${key} ${tag}`, totpStepSeconds: 30 } });
      expect(res.status()).toBe(201);
      const body = (await res.json()) as { device: { id: string }; deviceKey: string };
      devices[key] = { id: body.device.id, key: body.deviceKey };
    }
    expect((await hrApi.post('/api/totem/pin', { data: { pin: PIN, employeeId: T.employee } })).status()).toBeLessThan(300);
  });

  const kioskCtx = await browser.newContext({ baseURL: replica!.url });
    const kioskApi = (base: string, idempotencyKey: string, punchType: 'IN' | 'OUT') =>
    kioskCtx.request.post(`${base}/api/totem/kiosk-punch`, {
      headers: { 'X-Totem-Device-Key': devices.cg.key },
      data: { idempotencyKey, cpf: T.cpf, pin: PIN, punchType },
    });
  // Intervalo mínimo de 60 s entre batidas do mesmo colaborador (regra do banco).
  const waitPunchInterval = () => new Promise((r) => setTimeout(r, 61_000));

  await test.step('dezembro em CG: kiosk numa réplica e reenvio da mesma operação na outra', async () => {
    const key = randomUUID();
    const first = await kioskApi(replica!.url, key, 'IN');
    expect(first.status()).toBe(201);
    const again = await kioskApi(APP, key, 'IN');
    expect(again.status()).toBeLessThan(300);
    const nsr = (r: { receipt: { nsr: number } }) => Number(r.receipt.nsr);
    expect(nsr(await again.json())).toBe(nsr(await first.json()));
    expect((await punchesOfEmployee()).filter((p) => p.punched_at >= '2026-12-01')).toHaveLength(1);
  });

  await test.step('kiosk pela tela do totem na réplica', async () => {
    await waitPunchInterval();
    const page = await kioskCtx.newPage();
    await page.goto('/totem');
    await page.getByLabel('Chave do Dispositivo (X-Totem-Device-Key)').fill(devices.cg.key);
    await page.getByRole('button', { name: 'Ativar Modo Totem' }).click();
    await page.getByLabel('CPF (somente números)').fill(T.cpf);
    await page.getByLabel('PIN de 6 dígitos').fill(PIN);
    await page.getByRole('button', { name: 'Confirmar Registro de Ponto' }).click();
    await expect(page.getByRole('status').getByText(/NSR #\d+/)).toBeVisible();
    await page.close();
  });

  await test.step('volta para SP e QR pela tela do colaborador', async () => {
    await transfer(T.sp);
    await waitPunchInterval();
    const totem = await kioskCtx.newPage();
    await totem.addInitScript((key) => window.localStorage.setItem('np_totem_device_key', key), devices.sp.key);
    await totem.goto('/totem');
    const codeBox = totem.locator('div.font-mono.text-4xl');
    await expect(codeBox).toHaveText(/\d{3}\s?\d{3}/);
    const code = (await codeBox.innerText()).replace(/\D/g, '');

    const page = await emp.newPage();
    await page.goto('/ponto');
    await page.getByLabel('ID do Totem').fill(devices.sp.id);
    await page.getByLabel('Código 6 dígitos').fill(code);
    await page.getByRole('button', { name: 'Confirmar Batida via Totem' }).click();
    await expect(page.getByText(/Ponto via Totem registrado! NSR #\d+/)).toBeVisible();
    await page.close();
    await totem.close();
  });

  await test.step('dezembro conciliado: cada batida no fuso da filial, NSR crescente, comprovante em PDF', async () => {
    const december = (await punchesOfEmployee()).filter((p) => p.punched_at >= '2026-12-01');
    expect(december.map((p) => [p.source, p.zone])).toEqual([
      ['TOTEM', 'America/Campo_Grande'], ['TOTEM', 'America/Campo_Grande'], ['TOTEM', 'America/Sao_Paulo'],
    ]);
    const nsrs = december.map((p) => Number(p.nsr));
    expect(nsrs).toEqual([...nsrs].sort((a, b) => a - b));
    const receipt = await empApi.get(`/api/pdf/punch/${december.at(-1)!.id}`);
    expect(receipt.status()).toBe(200);
    expect((await receipt.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');

    // Novembro fechado não foi alterado pelas batidas de dezembro.
    const page = await emp.newPage();
    await page.goto('/espelho');
    const month = page.getByLabel('Mês do espelho');
    await expect(month.locator('option:checked')).toHaveText('Novembro de 2026');
    await expect(page.getByText('Aguardando sua assinatura')).toBeVisible();
    await page.close();
  });

  await kioskCtx.close();
  await hr.close();
  await emp.close();
});
