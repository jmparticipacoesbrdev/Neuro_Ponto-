import { readFileSync } from 'node:fs';
import { expect, test, type Download } from '@playwright/test';
import { CPF, USERS } from './support/users';

// Competencia encerrada (mes anterior): RH fecha o espelho do Joao, baixa o PDF,
// Joao baixa o PDF oficial em /espelho e assina com CPF. Maria nao acessa o PDF do Joao.
test.describe.configure({ mode: 'serial' });

function previousMonth(): string {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })
    .format(new Date())
    .split('-')
    .map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

const month = previousMonth();
let timesheetId = '';

async function expectPdf(download: Download) {
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const bytes = readFileSync(await download.path());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
}

test('RH fecha o espelho do mes anterior e baixa o PDF', async ({ browser }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await hr.newPage();
  await page.goto(`/painel/fechamento?month=${month}`);

  const row = page.getByRole('row', { name: /Joao Silva/ });
  await row.getByRole('button', { name: 'Fechar Espelho' }).click();
  await expect(page.getByText(`Espelho ${month} de Joao Silva fechado`)).toBeVisible();

  const link = row.getByRole('link', { name: 'Baixar PDF' });
  await expect(link).toBeVisible();
  timesheetId = (await link.getAttribute('href'))!.split('/').pop()!;

  const dl = page.waitForEvent('download');
  await link.click();
  await expectPdf(await dl);
  await hr.close();
});

test('Joao baixa o PDF oficial e assina o espelho com CPF', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.joao.storage });
  const page = await ctx.newPage();
  await page.goto('/espelho');

  await expect(page.getByText('Aguardando sua assinatura')).toBeVisible();
  const dl = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Baixar PDF', exact: true }).click();
  await expectPdf(await dl);

  // CPF errado nao assina
  await page.getByRole('button', { name: 'Assinar espelho' }).click();
  const cpfInput = page.getByLabel('CPF para assinatura eletrônica do espelho');
  await cpfInput.fill(CPF.maria);
  await page.getByRole('button', { name: 'Confirmar assinatura' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(page.getByText('Espelho assinado', { exact: true })).toHaveCount(0);

  await cpfInput.fill(CPF.joao);
  await page.getByRole('button', { name: 'Confirmar assinatura' }).click();
  await expect(page.getByText('Espelho assinado', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assinar espelho' })).toHaveCount(0);
  await ctx.close();
});

test('Maria nao acessa o espelho do Joao', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.maria.storage });
  const page = await ctx.newPage();
  const res = await page.request.get(`/api/pdf/timesheet/${timesheetId}`);
  expect([403, 404]).toContain(res.status());
  await ctx.close();
});
