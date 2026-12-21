import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { PASSWORD } from './support/users';

// A02-02 e A02-03: logout e troca de organização só avançam com confirmação do servidor.
// Usuário próprio (RH em duas organizações): o signOut encerra TODAS as sessões do usuário,
// então não pode usar as contas do seed, cujas sessões salvas os outros testes reaproveitam.
const tag = randomUUID().slice(0, 8);
const email = `rh-5d-${tag}@test.local`;
let orgA = '';
let orgB = '';

test.beforeAll(async () => {
  const db = verifierDb();
  const created = await db.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(created.error?.message);
  const orgs = await db.from('organizations')
    .insert([{ name: `Org A 5D ${tag}`, slug: `org-a-5d-${tag}` }, { name: `Org B 5D ${tag}`, slug: `org-b-5d-${tag}` }])
    .select('id, name');
  if (orgs.error || !orgs.data) throw new Error(orgs.error?.message);
  orgA = orgs.data.find((o) => o.name.startsWith('Org A'))!.id;
  orgB = orgs.data.find((o) => o.name.startsWith('Org B'))!.id;
  const members = await db.from('organization_members').insert([
    { organization_id: orgA, user_id: created.data.user.id, role: 'hr' },
    { organization_id: orgB, user_id: created.data.user.id, role: 'hr' },
  ]);
  if (members.error) throw new Error(members.error.message);
});

// A02-04: com dois vínculos, o primeiro acesso exige escolher a organização.
async function loginChoosingOrg(page: Page) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  const chooser = page.getByRole('region', { name: 'Selecione a organização' });
  await chooser.getByRole('button').first().click();
  await expect(chooser).toBeHidden();
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/painel$/);
}

test('troca de organização recusada ou sem rede mantém a organização confirmada', async ({ page }) => {
  await loginChoosingOrg(page);

  const selector = page.getByLabel('Organização ativa');
  const confirmed = await selector.inputValue();
  const other = confirmed === orgA ? orgB : orgA;

  await page.route('**/api/active-org', (route) =>
    route.fulfill({ status: 403, json: { message: 'Organização não autorizada ou acesso suspenso.' } }),
  );
  await selector.selectOption(other);
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Organização não autorizada');
  await expect(selector).toHaveValue(confirmed);

  await page.unroute('**/api/active-org');
  await page.route('**/api/active-org', (route) => route.abort('internetdisconnected'));
  await selector.selectOption(other);
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Verifique sua conexão');
  await expect(selector).toHaveValue(confirmed);

  await page.unroute('**/api/active-org');
  await selector.selectOption(other);
  await expect(selector).toHaveValue(other);
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
});

test('falha no logout mantém a sessão e avisa; sem falha, sai e as rotas protegidas voltam ao login', async ({ page }) => {
  await loginChoosingOrg(page);

  await page.route('**/auth/v1/logout**', (route) =>
    route.fulfill({ status: 500, json: { code: 500, error_code: 'unexpected_failure', msg: 'falha' } }),
  );
  await page.getByRole('button', { name: 'Menu da conta' }).click();
  await page.getByRole('menuitem', { name: 'Sair' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Não foi possível sair');
  await expect(page).toHaveURL(/\/painel$/);

  await page.unroute('**/auth/v1/logout**');
  await page.getByRole('menuitem', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/login$/);
});
