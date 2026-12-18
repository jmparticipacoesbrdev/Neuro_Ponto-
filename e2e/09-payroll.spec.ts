import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { verifierDb } from './support/env';
import { USERS } from './support/users';

// Depende do 06-timesheet: o espelho do mês anterior do João já está fechado/assinado.
test.describe.configure({ mode: 'serial' });

function previousMonth(): string {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })
    .format(new Date())
    .split('-')
    .map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

const month = previousMonth();

test('RH abre Relatórios pelo menu, vê indicadores e baixa CSV e XLSX', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await ctx.newPage();
  await page.goto('/painel');
  await page.getByRole('link', { name: 'Relatórios' }).click();
  await expect(page).toHaveURL(/\/painel\/relatorios/);
  await expect(page.getByRole('heading', { name: `Indicadores de ${month}` })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: /Joao Silva/ })).toBeVisible();
  await expect(page.getByText(/espelho\(s\) não fechado\(s\)/)).toBeVisible();

  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

  const csvDownload = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Baixar CSV' }).click();
  const csvFile = await csvDownload;
  expect(csvFile.suggestedFilename()).toMatch(new RegExp(`^folha_\\d{14}_${month}\\.csv$`));
  const csvBytes = readFileSync(await csvFile.path());
  const csv = csvBytes.toString('utf8');
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv.slice(1).split('\r\n')[0]).toMatch(/^Competencia;CNPJ;Filial;Matricula;Colaborador;CPF;Status;HE50;HE100;/);
  expect(csv).toContain('111.444.777-35');

  // A09-03: o hash anunciado e o registrado na auditoria são os dos bytes baixados.
  const csvSha = createHash('sha256').update(csvBytes).digest('hex');
  const csvResponse = await ctx.request.get(new URL(csvFile.url()).pathname + new URL(csvFile.url()).search);
  expect(csvResponse.headers()['x-payroll-sha256']).toBe(csvSha);
  const { data: audited } = await verifierDb()
    .from('security_audit_events')
    .select('metadata')
    .eq('event_type', 'PAYROLL_EXPORTED')
    .order('occurred_at', { ascending: false })
    .limit(2);
  expect(audited?.map((e) => (e.metadata as { file_sha256?: string }).file_sha256)).toEqual([csvSha, csvSha]);

  const xlsxDownload = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Baixar XLSX' }).click();
  const xlsxFile = await xlsxDownload;
  expect(xlsxFile.suggestedFilename()).toMatch(/\.xlsx$/);
  const files = unzipSync(new Uint8Array(readFileSync(await xlsxFile.path())));
  expect(strFromU8(files['xl/workbook.xml']!)).toContain('name="Resumo"');
  expect(strFromU8(files['xl/worksheets/sheet1.xml']!)).toContain('Joao Silva');
  await ctx.close();
});

test('colaborador e visitante não exportam a folha', async ({ browser, request }) => {
  const anon = await request.get(`/api/payroll/export?companyId=00000000-0000-4000-8000-000000000000&month=${month}`);
  expect(anon.status()).toBe(401);

  const ctx = await browser.newContext({ storageState: USERS.maria.storage });
  const res = await ctx.request.get(
    `/api/payroll/export?companyId=00000000-0000-4000-8000-000000000000&month=${month}&format=xlsx`,
  );
  expect(res.status()).toBe(403);

  const page = await ctx.newPage();
  await page.goto('/painel/relatorios');
  await expect(page).toHaveURL(/\/ponto/);
  await ctx.close();
});

test('RH recebe 400 para parâmetros inválidos e 404 para empresa de fora', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.hr.storage });
  expect((await ctx.request.get('/api/payroll/export?month=2026-13')).status()).toBe(400);
  const foreign = await ctx.request.get(
    `/api/payroll/export?companyId=00000000-0000-4000-8000-000000000000&month=${month}`,
  );
  expect(foreign.status()).toBe(404);
  await ctx.close();
});
