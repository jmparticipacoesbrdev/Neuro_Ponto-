import { expect, test } from '@playwright/test';
import { verifierDb } from './support/env';
import { USERS } from './support/users';

// Aviso segmentado para a Matriz Paulista (Joao e Carlos); Maria (Pinheiros) nao deve ve-lo.
test.describe.configure({ mode: 'serial' });

const title = `Aviso E2E Matriz ${Date.now()}`;
const body = 'Conferir as marcações do mês até sexta-feira.';
let noticeId = '';

test('RH publica aviso segmentado por filial', async ({ browser }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await hr.newPage();
  await page.goto('/painel/avisos');

  await page.getByPlaceholder('Ex.: Fechamento de ponto').fill(title);
  await page.getByPlaceholder('Escreva as orientações para a equipe...').fill(body);
  await page.locator('select').filter({ hasText: 'Toda a Organização' }).selectOption('BRANCH');
  const branchSelect = page.locator('select').filter({ hasText: 'Matriz Paulista' });
  const matrizValue = await branchSelect.locator('option', { hasText: 'Matriz Paulista' }).getAttribute('value');
  await branchSelect.selectOption(matrizValue!);
  await page.getByRole('button', { name: 'Publicar Aviso' }).click();

  const card = page.locator('article', { hasText: title });
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Leituras (0/2)' })).toBeVisible();

  const { data } = await verifierDb().from('notices').select('id').eq('title', title).single();
  noticeId = data!.id;
  await hr.close();
});

test('Maria, de outra filial, nao ve nem confirma o aviso', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.maria.storage });
  const page = await ctx.newPage();
  await page.goto('/ponto');
  await expect(page.getByText(title)).toHaveCount(0);

  const ack = await page.request.post(`/api/notices/${noticeId}/ack`);
  expect(ack.ok()).toBe(false);
  await ctx.close();
});

test('Joao confirma a leitura e a ciencia e idempotente', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.joao.storage });
  const page = await ctx.newPage();
  await page.goto('/ponto');

  const card = page.locator('article', { hasText: title });
  await expect(card).toContainText(body);
  await card.getByRole('button', { name: 'Li e estou ciente' }).click();
  await expect(card.getByText(/Ciência confirmada em/)).toBeVisible();

  // Repetir a confirmacao nao cria um segundo registro
  const again = await page.request.post(`/api/notices/${noticeId}/ack`);
  expect(again.status()).toBeLessThan(500);

  const { count } = await verifierDb()
    .from('notice_acknowledgments')
    .select('id', { count: 'exact', head: true })
    .eq('notice_id', noticeId);
  expect(count).toBe(1);
  await ctx.close();
});

test('RH ve quem confirmou e quem esta pendente', async ({ browser }) => {
  const hr = await browser.newContext({ storageState: USERS.hr.storage });
  const page = await hr.newPage();
  await page.goto('/painel/avisos');

  const card = page.locator('article', { hasText: title });
  await card.getByRole('button', { name: 'Leituras (1/2)' }).click();
  await expect(card.getByText('Confirmaram Leitura (1)')).toBeVisible();
  await expect(card.getByText('Joao Silva')).toBeVisible();
  await expect(card.getByText('Pendentes (1)')).toBeVisible();
  await expect(card.getByText(/Carlos Pereira/)).toBeVisible();
  await hr.close();
});

test('a confirmacao de leitura e append-only', async () => {
  const { error } = await verifierDb()
    .from('notice_acknowledgments')
    .delete()
    .eq('notice_id', noticeId);
  expect(error).not.toBeNull();
});
