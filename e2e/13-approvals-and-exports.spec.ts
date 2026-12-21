import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { USERS } from './support/users';

test.describe('Etapa 5A — Central de Aprovações & Histórico de Exportações', () => {
  test('RH acessa /painel/aprovacoes, alterna abas, passa em WCAG 2.1 AA e vê Histórico de Exportações', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ storageState: USERS.hr.storage });
    const page = await ctx.newPage();

    await page.goto('/painel');
    await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: /Aprovações/ }).click();
    await expect(page).toHaveURL(/\/painel\/aprovacoes/);
    await expect(page.getByRole('heading', { name: /Aprovações —/ })).toBeVisible();

    // Auditoria WCAG 2.1 AA na Central de Aprovacoes
    const { violations: aprovViolations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(aprovViolations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

    // Alterna abas da Central de Aprovacoes
    await page.getByRole('tab', { name: /Espelhos Sem Assinatura/ }).click();
    await page.getByRole('tab', { name: /Histórico/ }).click();

    // Acessa Relatorios -> aba Historico de Exportacoes e valida WCAG 2.1 AA
    await page.goto('/painel/relatorios');
    await page.getByRole('link', { name: 'Histórico de Exportações' }).click();
    await expect(page).toHaveURL(/tab=historico/);
    await expect(
      page.getByRole('heading', { name: /Arquivos Exportados/ }),
    ).toBeVisible();

    const { violations: histViolations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(histViolations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

    await ctx.close();
  });

  test('colaborador comum é redirecionado de /painel/aprovacoes e bloqueado nas APIs de lote', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ storageState: USERS.maria.storage });
    const page = await ctx.newPage();

    await page.goto('/painel/aprovacoes');
    await expect(page).toHaveURL(/\/ponto/);

    const batchRes = await ctx.request.post('/api/approvals/batch-review', {
      data: {
        decision: 'APPROVED',
        items: [{ kind: 'ADJUSTMENT', id: '00000000-0000-4000-8000-000000000000' }],
      },
    });
    // Batch retorna 200 com item falhado (FORBIDDEN) sem aprovar nada
    expect(batchRes.status()).toBe(200);
    const batchJson = (await batchRes.json()) as {
      succeeded: unknown[];
      failed: Array<{ message: string }>;
    };
    expect(batchJson.succeeded).toHaveLength(0);
    expect(batchJson.failed).toHaveLength(1);

    await ctx.close();
  });
});
