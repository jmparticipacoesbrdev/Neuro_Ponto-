import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { SUPABASE_URL, verifierDb } from './support/env';

// Recuperação de senha de ponta a ponta: pedido, e-mail (caixa local do Supabase), nova senha e login.
const email = `recupera-${randomUUID().slice(0, 8)}@test.local`;
const OLD_PASSWORD = 'SenhaAntiga123!';
const NEW_PASSWORD = 'SenhaNova456!';

// A caixa de e-mail local fica três portas acima da API (supabase/config.toml: api 54421, local_smtp 54424).
function mailUrl(path: string): string {
  const url = new URL(path, SUPABASE_URL);
  url.port = String(Number(url.port) + 3);
  return url.href;
}

async function recoveryPath(to: string): Promise<string> {
  let html = '';
  await expect
    .poll(
      async () => {
        const list = await (await fetch(mailUrl(`/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`))).json();
        const id = list.messages?.[0]?.ID as string | undefined;
        if (!id) return false;
        html = (await (await fetch(mailUrl(`/api/v1/message/${id}`))).json()).HTML;
        return true;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  const path = /\/redefinir-senha\?token_hash=[\w-]+/.exec(html)?.[0];
  if (!path) throw new Error('o e-mail não traz o link de redefinição');
  return path;
}

async function request(page: Page, address: string) {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Esqueci minha senha' }).click();
  await expect(page.getByRole('heading', { name: 'Recuperar senha' })).toBeVisible();
  await page.getByLabel('E-mail').fill(address);
  await page.getByRole('button', { name: 'Enviar instruções' }).click();
  await expect(page.getByRole('heading', { name: 'Confira seu e-mail' })).toBeFocused();
}

async function login(page: Page, password: string) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const { error } = await verifierDb().auth.admin.createUser({ email, password: OLD_PASSWORD, email_confirm: true });
  if (error) throw new Error(error.message);
});

test('recupera a senha pelo e-mail e o link só vale uma vez', async ({ page, browser }) => {
  await request(page, email);
  const path = await recoveryPath(email);

  // O link costuma abrir em outro aparelho ou navegador.
  const context = await browser.newContext();
  const other = await context.newPage();
  await other.goto(path);
  await other.getByLabel('Nova senha', { exact: true }).fill(NEW_PASSWORD);
  await other.getByLabel('Confirmar nova senha').fill('outra-coisa');
  await other.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(other.getByText('As senhas não são iguais.')).toBeVisible();

  // A senha atual é recusada depois de o código já ter sido usado; a nova tentativa ainda funciona.
  await other.getByLabel('Nova senha', { exact: true }).fill(OLD_PASSWORD);
  await other.getByLabel('Confirmar nova senha').fill(OLD_PASSWORD);
  await other.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(other.getByText('A nova senha precisa ser diferente da atual.')).toBeVisible();

  await other.getByLabel('Nova senha', { exact: true }).fill(NEW_PASSWORD);
  await other.getByLabel('Confirmar nova senha').fill(NEW_PASSWORD);
  await other.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(other.getByRole('heading', { name: 'Senha redefinida!' })).toBeFocused();
  expect((await context.cookies()).filter((c) => c.name.includes('auth-token') && c.value)).toEqual([]);
  await other.getByRole('link', { name: 'Ir para o login' }).click();
  await expect(other).toHaveURL(/\/login$/);

  await other.goto(path);
  await other.getByLabel('Nova senha', { exact: true }).fill('TerceiraSenha789!');
  await other.getByLabel('Confirmar nova senha').fill('TerceiraSenha789!');
  await other.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(other.getByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible();
  await context.close();

  await login(page, OLD_PASSWORD);
  await expect(page.getByText('Credenciais invalidas.')).toBeVisible();
  await login(page, NEW_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
});

test('e-mail sem conta mostra a mesma tela, e dá para tentar de novo', async ({ page }) => {
  await request(page, `ninguem-${randomUUID().slice(0, 8)}@test.local`);
  await expect(page.getByText('Se houver uma conta vinculada ao e-mail informado')).toBeVisible();
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.getByRole('heading', { name: 'Recuperar senha' })).toBeFocused();
});

test('link sem código oferece pedir outro', async ({ page }) => {
  await page.goto('/redefinir-senha');
  await page.getByRole('link', { name: 'Pedir novo link' }).click();
  await expect(page).toHaveURL(/\/recuperar-senha$/);
});

test('o botão do campo mostra e esconde a senha', async ({ page }) => {
  await page.goto('/login');
  const field = page.getByLabel('Senha');
  await expect(field).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Mostrar senha' }).click();
  await expect(field).toHaveAttribute('type', 'text');
});

test('telas de acesso cabem num celular estreito', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ['/login', '/recuperar-senha', '/redefinir-senha', '/redefinir-senha?token_hash=x', '/ativar']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
  }
});
