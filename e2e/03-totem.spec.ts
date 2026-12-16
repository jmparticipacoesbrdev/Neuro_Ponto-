import { expect, test, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { CPF, USERS } from './support/users';

// Fluxo completo do Modo Totem:
// RH cria o totem e o PIN do Carlos (user_id = NULL) -> tablet pareado em /totem ->
// Carlos bate por CPF/PIN -> o painel ao vivo do RH atualiza sozinho ->
// Maria bate por QR TOTP em /ponto (e o mesmo codigo nao pode ser reutilizado) ->
// RH revoga o totem e o kiosk deixa de aceitar batidas.
test.describe.configure({ mode: 'serial' });

const CARLOS_PIN = '482913';
let deviceKey = '';
let deviceName = '';

async function readTotemCode(totem: Page): Promise<{ deviceId: string; code: string }> {
  const qrResponse = await totem.waitForResponse((r) => r.url().endsWith('/api/totem/qr') && r.ok());
  const body = (await qrResponse.json()) as { deviceId: string; code: string };
  return { deviceId: body.deviceId, code: body.code };
}

test('RH cadastra o totem e define o PIN do colaborador sem conta', async ({ browser }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await hr.newPage();
  deviceName = `Tablet E2E ${Date.now()}`;

  await page.goto('/painel/totens');
  await page.getByLabel('Nome do Equipamento').fill(deviceName);
  await page.getByRole('button', { name: 'Gerar Dispositivo & Chave' }).click();
  await expect(page.getByText('Chave de Pareamento Gerada (Exibida Uma Única Vez)')).toBeVisible();
  deviceKey = (await page.locator('div.font-mono.break-all', { hasText: /^np_totem_/ }).innerText()).trim();
  expect(deviceKey).toMatch(/^np_totem_/);

  const carlosRow = page.getByRole('row', { name: /Carlos Pereira/ });
  await expect(carlosRow).toContainText('Somente Totem');
  await carlosRow.getByRole('button', { name: 'Definir PIN' }).click();
  await page.getByLabel(/Novo PIN de 6 dígitos.*Carlos Pereira/).fill(CARLOS_PIN);
  await page.getByRole('button', { name: 'Salvar PIN' }).click();
  await expect(page.getByText('PIN de 6 dígitos configurado com sucesso')).toBeVisible();
  await hr.close();
});

test('Carlos bate no kiosk por CPF/PIN e o painel do RH atualiza sem recarregar', async ({ browser }) => {
  test.setTimeout(90_000);

  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const panel = await hr.newPage();
  await panel.goto('/painel');
  const carlosLive = panel
    .locator('section', { hasText: 'Equipe em Tempo Real (Hoje)' })
    .getByRole('row', { name: /Carlos Pereira/ });
  await expect(carlosLive).toBeVisible();
  await expect(carlosLive).not.toContainText('Trabalhando');

  const kiosk = await browser.newContext();
  const totem = await kiosk.newPage();
  await totem.goto('/totem');
  await totem.getByLabel('Chave do Dispositivo (X-Totem-Device-Key)').fill(deviceKey);
  const firstQr = readTotemCode(totem);
  await totem.getByRole('button', { name: 'Ativar Modo Totem' }).click();
  await firstQr;
  await expect(totem.getByRole('heading', { level: 1 })).toContainText(deviceName);

  // PIN errado: recusado, sem NSR
  await totem.getByLabel('CPF (somente números)').fill(CPF.carlos);
  await totem.getByLabel('PIN de 6 dígitos').fill('000001');
  await totem.getByRole('button', { name: 'Confirmar Registro de Ponto' }).click();
  await expect(totem.getByText(/CPF ou credencial inválida|PIN/i).first()).toBeVisible();
  await expect(totem.getByText('Comprovante REP-P Emitido')).toHaveCount(0);

  // PIN correto
  await totem.getByLabel('CPF (somente números)').fill(CPF.carlos);
  await totem.getByLabel('PIN de 6 dígitos').fill(CARLOS_PIN);
  await totem.getByRole('button', { name: 'Confirmar Registro de Ponto' }).click();
  await expect(totem.getByText('Comprovante REP-P Emitido')).toBeVisible();
  await expect(totem.getByText('Carlos Pereira', { exact: false }).last()).toBeVisible();
  await expect(totem.getByText(/Método:\s*TOTEM_PIN/)).toBeVisible();

  // Painel em tempo real: auto-refresh de 15s, sem reload
  await expect(carlosLive).toContainText('Trabalhando', { timeout: 25_000 });
  await expect(carlosLive.locator('td').last()).toHaveText('1');

  await kiosk.close();
  await hr.close();
});

test('Maria bate via QR TOTP em /ponto e o codigo nao pode ser reutilizado', async ({ browser }) => {
  const kiosk = await browser.newContext();
  const totem = await kiosk.newPage();
  await totem.addInitScript((key) => window.localStorage.setItem('np_totem_device_key', key), deviceKey);
  const qrPromise = readTotemCode(totem);
  await totem.goto('/totem');
  const { deviceId } = await qrPromise;

  const maria = await browser.newContext({ storageState: USERS.maria.storage });
  const page = await maria.newPage();
  await page.goto('/ponto');

  const deviceInput = page.getByLabel('ID do Totem');
  const codeInput = page.getByLabel('Código 6 dígitos');
  const submit = page.getByRole('button', { name: 'Confirmar Batida via Totem' });

  // Codigo invalido
  await deviceInput.fill(deviceId);
  await codeInput.fill('000000');
  await submit.click();
  await expect(page.getByText(/inválido ou expirado|já foi utilizado/)).toBeVisible();

  // Codigo vigente lido da tela do Totem
  const code = (await totem.locator('div.font-mono.text-4xl').innerText()).replace(/\D/g, '');
  expect(code).toMatch(/^\d{6}$/);
  await codeInput.fill(code);
  await submit.click();
  await expect(page.getByText(/Ponto via Totem registrado! NSR #\d+/)).toBeVisible();

  // Replay do mesmo codigo
  await deviceInput.fill(deviceId);
  await codeInput.fill(code);
  await submit.click();
  await expect(page.getByText(/já foi utilizado/)).toBeVisible();
  await expect(page.getByText(/Ponto via Totem registrado!/)).toHaveCount(0);

  await maria.close();
  await kiosk.close();
});

test('kiosk bloqueia o CPF apos 5 PINs invalidos (anti forca bruta)', async ({ request }) => {
  const attempt = (pin: string) =>
    request.post('/api/totem/kiosk-punch', {
      headers: { 'X-Totem-Device-Key': deviceKey },
      data: { idempotencyKey: crypto.randomUUID(), cpf: CPF.maria, pin },
    });

  for (let i = 0; i < 4; i++) {
    expect((await attempt(String(100000 + i))).status()).toBe(401);
  }
  const fifth = await attempt('100004');
  expect(fifth.status()).toBe(429);
  expect(((await fifth.json()) as { code: string }).code).toBe('KIOSK_LOCKED');

  // Durante o bloqueio, nem um PIN qualquer chega a ser avaliado
  expect((await attempt('999999')).status()).toBe(429);
});

test('RH ve o alerta no painel e desbloqueia o CPF com motivo registrado', async ({ browser, request }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await hr.newPage();

  await page.goto('/painel');
  const alert = page.getByRole('alert').filter({ hasText: 'bloqueio(s) ativo(s) no kiosk' });
  await expect(alert).toContainText('Maria Oliveira');
  await alert.getByRole('link', { name: 'Revisar bloqueios' }).click();
  await expect(page).toHaveURL(/\/painel\/totens#bloqueios$/);

  const section = page.getByRole('region', { name: /Bloqueios Ativos do Kiosk/ });
  await expect(section).toContainText('5 falha(s)');
  await section.getByLabel('Motivo do desbloqueio — Maria Oliveira').fill('Identidade conferida pelo RH (E2E)');
  await section.getByRole('button', { name: 'Desbloquear Maria Oliveira' }).click();
  await expect(page.getByRole('status')).toContainText('Bloqueio de Maria Oliveira liberado');
  await expect(section).toContainText('Nenhum bloqueio ativo.');

  const { data: events } = await verifierDb()
    .from('kiosk_unlock_events')
    .select('reason, failed_count_at_release')
    .eq('reason', 'Identidade conferida pelo RH (E2E)');
  expect(events).toEqual([{ reason: 'Identidade conferida pelo RH (E2E)', failed_count_at_release: 5 }]);
  await hr.close();

  // Depois do desbloqueio o kiosk volta a avaliar o PIN na hora (401, nao 429): o rate
  // limit por dispositivo+CPF (10/15 min, Fase 4D) fica acima do bloqueio de 5 falhas.
  // Esta é a 7ª tentativa da Maria neste totem.
  const retry = await request.post('/api/totem/kiosk-punch', {
    headers: { 'X-Totem-Device-Key': deviceKey },
    data: { idempotencyKey: crypto.randomUUID(), cpf: CPF.maria, pin: '123123' },
  });
  expect(retry.status()).toBe(401);
});

test('RH revoga o totem e o kiosk deixa de aceitar a chave', async ({ browser, request }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await hr.newPage();
  await page.goto('/painel/totens');
  const row = page.getByRole('row', { name: new RegExp(deviceName) });
  await row.getByRole('button', { name: 'Revogar' }).click();
  await expect(row).toContainText('Revogado');
  await hr.close();

  const qr = await request.get('/api/totem/qr', { headers: { 'X-Totem-Device-Key': deviceKey } });
  expect(qr.status()).toBe(401);

  const punch = await request.post('/api/totem/kiosk-punch', {
    headers: { 'X-Totem-Device-Key': deviceKey },
    data: { idempotencyKey: crypto.randomUUID(), cpf: CPF.carlos, pin: CARLOS_PIN },
  });
  expect(punch.status()).toBe(401);
});
