import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { USERS } from './support/users';

test.describe('Etapa 5B — Calendário Visual & Drill-Down Diário', () => {
  test('RH acessa /painel/calendario, abre drawer de drill-down, navega semanas e passa em WCAG 2.1 AA', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ storageState: USERS.hr.storage });
    const page = await ctx.newPage();

    await page.goto('/painel');
    await page.getByRole('link', { name: 'Calendário' }).click();
    await expect(page).toHaveURL(/\/painel\/calendario/);
    await expect(page.getByRole('heading', { name: /Calendário Semanal —/ })).toBeVisible();

    // Auditoria WCAG 2.1 AA na grade semanal
    const { violations: gridViolations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(gridViolations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

    // Abre o drawer de drill-down clicando na primeira célula do primeiro colaborador
    const firstCell = page.locator('tbody button').first();
    await firstCell.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText(/Linha do Tempo de Batidas/)).toBeVisible();

    // Auditoria WCAG 2.1 AA com drawer aberto
    const { violations: drawerViolations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(drawerViolations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

    await page.getByRole('button', { name: 'Fechar' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // Navega para semana anterior
    await page.getByRole('link', { name: /Semana Anterior/ }).click();
    await expect(page).toHaveURL(/\/painel\/calendario\?week=/);

    await ctx.close();
  });

  test('colaborador comum é redirecionado de /painel/calendario para /ponto', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ storageState: USERS.maria.storage });
    const page = await ctx.newPage();

    await page.goto('/painel/calendario');
    await expect(page).toHaveURL(/\/ponto/);
    await ctx.close();
  });
});
