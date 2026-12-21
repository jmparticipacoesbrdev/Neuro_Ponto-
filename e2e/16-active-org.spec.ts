import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { PASSWORD } from './support/users';

// A02-04: com mais de um vínculo, a organização nunca é escolhida em silêncio, e uma aba
// desatualizada não grava na organização trocada em outra aba.
const tag = randomUUID().slice(0, 8);
const multiEmail = `rh-multi-a0204-${tag}@test.local`;
const singleEmail = `rh-single-a0204-${tag}@test.local`;
const orgs: Record<'alfa' | 'beta' | 'cesta', string> = { alfa: '', beta: '', cesta: '' };
let multiUserId = '';

test.beforeAll(async () => {
  const db = verifierDb();
  const multi = await db.auth.admin.createUser({ email: multiEmail, password: PASSWORD, email_confirm: true });
  const single = await db.auth.admin.createUser({ email: singleEmail, password: PASSWORD, email_confirm: true });
  if (multi.error || single.error) throw new Error(multi.error?.message ?? single.error?.message);
  multiUserId = multi.data.user!.id;
  const created = await db.from('organizations').insert([
    { name: `Alfa ${tag}`, slug: `alfa-a0204-${tag}` },
    { name: `Beta ${tag}`, slug: `beta-a0204-${tag}` },
    { name: `Cesta ${tag}`, slug: `cesta-a0204-${tag}` },
  ]).select('id, name');
  if (created.error) throw new Error(created.error.message);
  for (const o of created.data) orgs[o.name.split(' ')[0]!.toLowerCase() as keyof typeof orgs] = o.id;
  const members = await db.from('organization_members').insert([
    ...Object.values(orgs).map((organization_id) => ({ organization_id, user_id: multiUserId, role: 'hr' })),
    { organization_id: orgs.alfa, user_id: single.data.user!.id, role: 'hr' },
  ]);
  if (members.error) throw new Error(members.error.message);
});

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

async function noticesTitled(title: string) {
  const { data, error } = await verifierDb().from('notices').select('organization_id').eq('title', title);
  if (error) throw new Error(error.message);
  return data.map((n) => n.organization_id);
}

/** Gravação feita pelo navegador sem passar pela interface (sem organização declarada). */
function postNotice(page: Page, title: string) {
  return page.evaluate(async (t) => {
    const res = await fetch('/api/notices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: t, body: 'Aviso de teste A02-04' }),
    });
    return { status: res.status, body: await res.json() };
  }, title);
}

test('primeiro acesso com vários vínculos: tela de escolha e nenhuma gravação antes dela', async ({ page }) => {
  await login(page, multiEmail);
  await expect(page.getByRole('heading', { name: 'Selecione a organização' })).toBeVisible();
  await expect(page.getByText('Você tem acesso a mais de uma organização')).toBeVisible();
  const names = await page.getByRole('region', { name: 'Selecione a organização' }).getByRole('button').allTextContents();
  expect(names.map((n) => n.split(' ')[0])).toEqual(['Alfa', 'Beta', 'Cesta']);

  const title = `Sem escolha ${tag}`;
  const res = await postNotice(page, title);
  expect(res).toMatchObject({ status: 409, body: { code: 'ORG_SELECTION_REQUIRED' } });
  expect(await noticesTitled(title)).toEqual([]);

  await page.getByRole('button', { name: new RegExp(`^Beta ${tag}`) }).click();
  await expect(page.getByRole('heading', { name: 'Selecione a organização' })).toBeHidden();
  await expect(page.getByLabel('Organização ativa')).toHaveValue(orgs.beta);
});

test('duas abas: a aba desatualizada não grava na organização trocada na outra', async ({ context, page }) => {
  await login(page, multiEmail);
  await page.getByLabel('Organização ativa').waitFor();
  if ((await page.getByLabel('Organização ativa').inputValue()) !== orgs.alfa) {
    await page.getByLabel('Organização ativa').selectOption(orgs.alfa);
    await expect(page.getByLabel('Organização ativa')).toHaveValue(orgs.alfa);
  }
  await page.goto('/painel/avisos');

  const other = await context.newPage();
  await other.goto('/painel/avisos');
  await other.getByLabel('Organização ativa').selectOption(orgs.beta);
  await expect(other.getByLabel('Organização ativa')).toHaveValue(orgs.beta);

  const title = `Aba antiga ${tag}`;
  await page.getByLabel('Título').fill(title);
  await page.getByLabel('Mensagem').fill('Gravação a partir da aba desatualizada.');
  await page.getByRole('button', { name: 'Publicar Aviso' }).click();
  await expect(page.getByText('A organização ativa mudou em outra aba. Recarregue a página.')).toBeVisible();
  expect(await noticesTitled(title)).toEqual([]);

  // Recarregada, a aba passa a mostrar Beta e grava em Beta.
  await page.reload();
  await expect(page.getByLabel('Organização ativa')).toHaveValue(orgs.beta);
  await page.getByLabel('Título').fill(title);
  await page.getByLabel('Mensagem').fill('Gravação após recarregar.');
  await page.getByRole('button', { name: 'Publicar Aviso' }).click();
  await expect.poll(() => noticesTitled(title)).toEqual([orgs.beta]);
});

test('preferência revogada: aviso, escolha explícita e gravação recusada até escolher', async ({ page }) => {
  await login(page, multiEmail);
  await page.getByLabel('Organização ativa').waitFor();
  await page.getByLabel('Organização ativa').selectOption(orgs.cesta);
  await expect(page.getByLabel('Organização ativa')).toHaveValue(orgs.cesta);

  const suspended = await verifierDb().from('organization_members')
    .update({ active: false }).eq('organization_id', orgs.cesta).eq('user_id', multiUserId);
  if (suspended.error) throw new Error(suspended.error.message);

  await page.reload();
  await expect(page.getByText('Seu acesso à organização anterior foi encerrado')).toBeVisible();
  const title = `Revogada ${tag}`;
  const res = await postNotice(page, title);
  expect(res).toMatchObject({ status: 409, body: { code: 'ORG_SELECTION_REQUIRED' } });
  expect(await noticesTitled(title)).toEqual([]);
});

test('vínculo único: seleção automática, sem tela de escolha', async ({ page }) => {
  await login(page, singleEmail);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page.getByRole('heading', { name: 'Selecione a organização' })).toHaveCount(0);
});
