import { expect, test } from '@playwright/test';
import { PASSWORD, USERS } from './support/users';

test.describe('Autenticacao e controle de acesso', () => {
  test('senha incorreta exibe erro e permanece no /login', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(USERS.joao.email);
    await page.getByLabel('Senha').fill('senha-errada-123');
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Credenciais invalidas');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('visitante anonimo e redirecionado ao /login nas rotas protegidas', async ({ page }) => {
    for (const route of ['/ponto', '/painel', '/espelho', '/painel/avisos']) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/login$/);
    }
  });

  test('APIs autenticadas recusam requisicao anonima', async ({ request }) => {
    const fakeId = '00000000-0000-4000-8000-000000000000';
    expect((await request.get(`/api/pdf/punch/${fakeId}`)).status()).toBe(401);
    expect((await request.get(`/api/pdf/timesheet/${fakeId}`)).status()).toBe(401);
    expect([401, 403]).toContain((await request.get('/api/panel/live-status')).status());
  });

  test('paginas e APIs enviam cabecalhos de seguranca', async ({ request }) => {
    const page = await request.get('/login');
    const h = page.headers();
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['permissions-policy']).toContain('geolocation=(self)');
    expect(h['permissions-policy']).toContain('camera=()');
    expect(h['permissions-policy']).toContain('microphone=()');
    expect(h['strict-transport-security']).toBe('max-age=63072000; includeSubDomains');
    expect(h['cross-origin-opener-policy']).toBe('same-origin');
    expect(h['cross-origin-resource-policy']).toBe('same-origin');
    expect(h['origin-agent-cluster']).toBe('?1');
    expect(h['x-dns-prefetch-control']).toBe('off');
    expect(h['x-powered-by']).toBeUndefined();

    const api = await request.get('/api/totem/qr');
    expect(api.headers()['cache-control']).toContain('no-store');
  });

  test('login do RH abre o painel', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(USERS.hr.email);
    await page.getByLabel('Senha').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page).toHaveURL(/\/painel$/);
    await expect(page.getByText('Equipe em Tempo Real (Hoje)')).toBeVisible();
  });
});

test.describe('Colaborador sem permissao de RH', () => {
  test.use({ storageState: USERS.joao.storage });

  test('e redirecionado do /painel para o /ponto', async ({ page }) => {
    await page.goto('/painel/totens');
    await expect(page).toHaveURL(/\/ponto$/);
  });

  test('nao consegue ler o status da equipe nem publicar avisos', async ({ page }) => {
    const live = await page.request.get('/api/panel/live-status');
    expect([401, 403]).toContain(live.status());

    const notice = await page.request.post('/api/notices', {
      data: { title: 'Tentativa indevida', body: 'Colaborador nao pode publicar', priority: 'INFO', requiresAck: false },
    });
    expect([401, 403]).toContain(notice.status());
  });
});
