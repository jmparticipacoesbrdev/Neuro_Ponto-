import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { SECRET_VALUES, verifierDb } from './support/env';
import { USERS } from './support/users';

// Depende dos fluxos anteriores (totem, desbloqueio, fechamento e exportação de folha).
test.describe.configure({ mode: 'serial' });

test('/api/health: readiness e liveness sem segredos e sem service_role no runtime', async ({ request }) => {
  const ready = await request.get('/api/health');
  expect(ready.status()).toBe(200);
  expect(ready.headers()['cache-control']).toContain('no-store');
  const body = await ready.json();
  expect(body).toMatchObject({
    status: 'ok',
    checks: { env: 'ok', database: 'ok' },
    serviceRoleKeyPresent: false,
  });
  const text = JSON.stringify(body);
  for (const secret of SECRET_VALUES) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/54421|supabase|postgres/i);

  const live = await request.get('/api/health?probe=live');
  expect(await live.json()).toEqual({ status: 'ok' });
});

test('toda resposta traz x-request-id; um id seguro recebido é reaproveitado e um inseguro, trocado', async ({ request }) => {
  const page = await request.get('/login');
  expect(page.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);

  const echoed = await request.get('/api/health?probe=live', { headers: { 'x-request-id': 'monitor-check-0001' } });
  expect(echoed.headers()['x-request-id']).toBe('monitor-check-0001');

  const replaced = await request.get('/api/health?probe=live', { headers: { 'x-request-id': '<script>' } });
  expect(replaced.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
});

test('RH vê a trilha de auditoria com os eventos dos fluxos anteriores', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await ctx.newPage();
  await page.goto('/painel');
  await page.getByRole('link', { name: 'Auditoria' }).click();
  await expect(page).toHaveURL(/\/painel\/auditoria/);

  for (const label of ['Totem criado', 'Kiosk desbloqueado', 'Espelho fechado', 'Espelho assinado', 'Exportação de folha']) {
    await expect(page.getByRole('rowheader', { name: label }).first()).toBeVisible();
  }

  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

  await page.getByLabel('Evento', { exact: true }).selectOption('PAYROLL_EXPORTED');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page).toHaveURL(/type=PAYROLL_EXPORTED/);
  const rows = page.getByRole('rowheader');
  await expect(rows.first()).toHaveText('Exportação de folha');
  expect(new Set(await rows.allTextContents())).toEqual(new Set(['Exportação de folha']));
  await expect(page.getByRole('row').nth(1)).toContainText('rh@neuroponto.local');

  // A exportação de folha da 09 foi auditada com o requestId que a resposta HTTP devolveu.
  const { data } = await verifierDb()
    .from('security_audit_events')
    .select('request_id, actor_user_id')
    .eq('event_type', 'PAYROLL_EXPORTED');
  expect((data ?? []).length).toBeGreaterThanOrEqual(2);
  expect((data ?? []).every((e) => e.request_id && e.actor_user_id)).toBe(true);
  await ctx.close();
});

test('colaborador não acessa a auditoria', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.maria.storage });
  const page = await ctx.newPage();
  await page.goto('/painel/auditoria');
  await expect(page).toHaveURL(/\/ponto/);
  await ctx.close();
});
