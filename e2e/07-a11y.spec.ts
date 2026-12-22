import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { USERS } from './support/users';

// Auditoria automática WCAG 2.1 A/AA (axe-core) nas telas principais, já com os dados
// gerados pelos fluxos anteriores (batidas, avisos, espelho fechado, bloqueios).
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectNoA11yViolations(page: Page, path: string, prepare?: (page: Page) => Promise<void>) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await prepare?.(page);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')} :: ${n.failureSummary?.split('\n')[1]?.trim() ?? ''}`),
    total: v.nodes.length,
  }));
  expect(summary, `Violações WCAG em ${path}`).toEqual([]);
}

test.describe('Acessibilidade — telas públicas', () => {
  for (const path of ['/login', '/recuperar-senha', '/redefinir-senha', '/redefinir-senha?token_hash=x', '/ativar', '/totem']) {
    test(`sem violações WCAG 2.1 AA em ${path}`, async ({ page }) => {
      await expectNoA11yViolations(page, path);
    });
  }

  test('sem violações WCAG 2.1 AA no /totem pareado (QR ativo)', async ({ browser, page }) => {
    const hr = await browser.newContext({ storageState: USERS.hr.storage });
    const { data: branch } = await verifierDb()
      .from('branches')
      .select('id')
      .eq('name', 'Matriz Paulista (STRICT)')
      .single();
    const created = await hr.request.post('/api/totem/devices', {
      data: { branchId: branch!.id, name: 'Tablet A11y E2E', totpStepSeconds: 30 },
    });
    expect(created.ok()).toBe(true);
    const { deviceKey } = (await created.json()) as { deviceKey: string };
    await hr.close();

    await page.addInitScript((key) => window.localStorage.setItem('np_totem_device_key', key), deviceKey);
    await expectNoA11yViolations(page, '/totem', async (p) => {
      await expect(p.getByRole('img', { name: 'QR Code TOTP do Totem' })).toBeVisible();
    });
  });
});

test.describe('Acessibilidade — colaborador', () => {
  test.use({ storageState: USERS.joao.storage });

  for (const path of [
    '/inicio',
    '/ponto',
    '/espelho',
    '/banco-horas',
    '/solicitacoes',
    '/ferias',
    '/sobreaviso',
    '/documentos',
    '/perfil',
  ]) {
    test(`sem violações WCAG 2.1 AA em ${path}`, async ({ page }) => {
      await expectNoA11yViolations(page, path);
    });
  }

  test('sem violações WCAG 2.1 AA em /ferias com o diálogo de solicitação aberto', async ({ page }) => {
    await expectNoA11yViolations(page, '/ferias', async (p) => {
      await p.getByRole('button', { name: 'Solicitar férias' }).first().click();
      await expect(p.getByRole('dialog')).toBeVisible();
    });
  });

  for (const tab of ['Privacidade', 'Segurança']) {
    test(`sem violações WCAG 2.1 AA em /perfil na aba ${tab}`, async ({ page }) => {
      await expectNoA11yViolations(page, '/perfil', async (p) => {
        await p.getByRole('tab', { name: tab }).click();
        await expect(p.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
      });
    });
  }
});

// Abaixo de 1024 px as telas do colaborador têm outro layout (cartões e barra de abas).
test.describe('Acessibilidade — colaborador no celular', () => {
  test.use({ storageState: USERS.joao.storage, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const [path, title] of [
    ['/inicio', 'Início'],
    ['/ponto', 'Registrar ponto'],
    ['/espelho', 'Folha de ponto'],
    ['/banco-horas', 'Banco de horas'],
    ['/solicitacoes', 'Solicitações'],
    ['/ferias', 'Minhas férias'],
    ['/sobreaviso', 'Meu sobreaviso'],
    ['/documentos', 'Meus documentos'],
    ['/perfil', 'Perfil e configurações'],
  ] as const) {
    test(`sem violações WCAG 2.1 AA nem rolagem lateral em ${path}`, async ({ page }) => {
      await expectNoA11yViolations(page, path, async (p) => {
        await expect(p.getByRole('heading', { level: 1 })).toHaveText(title);
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  test('o botão Mais abre o menu, sem violações, e leva às outras telas', async ({ page }) => {
    await expectNoA11yViolations(page, '/inicio', async (p) => {
      await p.getByRole('button', { name: 'Mais', exact: true }).click();
      await expect(p.getByRole('dialog', { name: 'Menu de navegação' })).toBeVisible();
      await expect(p.getByRole('button', { name: 'Sair' })).toBeVisible();
    });
    await page.getByRole('link', { name: 'Documentos' }).click();
    await expect(page).toHaveURL(/\/documentos$/);
    await expect(page.getByRole('dialog', { name: 'Menu de navegação' })).toBeHidden();
  });
});

test.describe('Acessibilidade — RH no celular', () => {
  test.use({ storageState: USERS.hr.storage, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('o menu Mais cobre a tela, sem violações, e leva ao painel', async ({ page }) => {
    const menu = page.getByRole('dialog', { name: 'Menu de navegação' });
    await expectNoA11yViolations(page, '/painel', async (p) => {
      await p.getByRole('button', { name: 'Mais', exact: true }).click();
      await expect(menu.getByRole('heading', { level: 2 })).toHaveText(['Meu ponto', 'Análise', 'Gestão']);
      await expect(menu.getByRole('button', { name: 'Sair' })).toBeVisible();
    });
    await menu.getByRole('link', { name: 'Cadastros' }).click();
    await expect(page).toHaveURL(/\/painel\/cadastros$/);
    await expect(menu).toBeHidden();
  });
});

test.describe('Acessibilidade — painel do RH', () => {
  test.use({ storageState: USERS.hr.storage });

  test('sem violações WCAG 2.1 AA em /painel/avisos com as leituras expandidas', async ({ page }) => {
    await expectNoA11yViolations(page, '/painel/avisos', async (p) => {
      await p.getByRole('button', { name: /^Leituras \(/ }).first().click();
      await expect(p.getByText(/Confirmaram Leitura/).first()).toBeVisible();
    });
  });

  for (const path of [
    '/painel',
    '/painel/totens',
    '/painel/cadastros',
    '/painel/ajustes',
    '/painel/fechamento',
    '/painel/ferias-sobreaviso',
    '/painel/fiscal',
  ]) {
    test(`sem violações WCAG 2.1 AA em ${path}`, async ({ page }) => {
      await expectNoA11yViolations(page, path);
    });
  }
});
