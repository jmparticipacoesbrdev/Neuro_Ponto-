import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { PASSWORD } from './support/users';

// A02-06: ciclo de vida da sessão real no navegador: login sem vínculo, renovação do token,
// bloqueio da conta e suspensão do vínculo com a sessão aberta, e atributos dos cookies.
const tag = randomUUID().slice(0, 8);
let orgId = '';
const users: Record<'noorg' | 'renew' | 'ban' | 'suspend' | 'cookies', { email: string; id: string }> = {
  noorg: { email: `noorg-a0206-${tag}@test.local`, id: '' },
  renew: { email: `renew-a0206-${tag}@test.local`, id: '' },
  ban: { email: `ban-a0206-${tag}@test.local`, id: '' },
  suspend: { email: `suspend-a0206-${tag}@test.local`, id: '' },
  cookies: { email: `cookies-a0206-${tag}@test.local`, id: '' },
};

test.beforeAll(async () => {
  const db = verifierDb();
  const org = await db.from('organizations').insert({ name: `Sessão ${tag}`, slug: `sessao-a0206-${tag}` }).select('id').single();
  if (org.error) throw new Error(org.error.message);
  orgId = org.data.id;
  for (const u of Object.values(users)) {
    const created = await db.auth.admin.createUser({ email: u.email, password: PASSWORD, email_confirm: true });
    if (created.error) throw new Error(created.error.message);
    u.id = created.data.user!.id;
  }
  const members = await db.from('organization_members').insert(
    [users.renew, users.ban, users.suspend, users.cookies].map((u) => ({ organization_id: orgId, user_id: u.id, role: 'hr' })),
  );
  if (members.error) throw new Error(members.error.message);
});

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

function postNotice(page: Page, title: string) {
  return page.evaluate(async (t) => {
    const res = await fetch('/api/notices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: t, body: 'Aviso de teste A02-06' }),
    });
    return res.status;
  }, title);
}

async function noticesTitled(title: string) {
  const { data, error } = await verifierDb().from('notices').select('id').eq('title', title);
  if (error) throw new Error(error.message);
  return data.length;
}

// Cookie de sessão do @supabase/ssr: "base64-" + base64url(JSON), dividido em .0, .1… se longo.
const CHUNK = 3180;
async function sessionCookies(context: BrowserContext) {
  const all = await context.cookies();
  const parts = all.filter((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name));
  if (parts.length === 0) throw new Error('cookie de sessão ausente');
  return parts.sort((a, b) => Number(a.name.split('.').pop()) - Number(b.name.split('.').pop()));
}

async function readSession(context: BrowserContext) {
  const parts = await sessionCookies(context);
  const raw = parts.map((c) => c.value).join('');
  return JSON.parse(Buffer.from(raw.replace(/^base64-/, ''), 'base64url').toString('utf8')) as {
    access_token: string;
    refresh_token: string;
    expires_at: number;
  } & Record<string, unknown>;
}

async function writeSession(context: BrowserContext, session: Record<string, unknown>) {
  const parts = await sessionCookies(context);
  const base = parts[0]!.name.replace(/\.\d+$/, '');
  const value = `base64-${Buffer.from(JSON.stringify(session), 'utf8').toString('base64url')}`;
  await context.clearCookies({ name: new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.\\d+)?$`) });
  const chunks = value.length <= CHUNK ? [value] : value.match(new RegExp(`.{1,${CHUNK}}`, 'g'))!;
  await context.addCookies(chunks.map((v, i) => ({
    name: chunks.length === 1 ? base : `${base}.${i}`,
    value: v, domain: parts[0]!.domain, path: '/', sameSite: 'Lax' as const,
  })));
}

test('login sem vínculo: aviso, sem painel e sem gravação', async ({ page }) => {
  await login(page, users.noorg.email);
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(page.getByText('Nenhuma organização ativa vinculada a este usuário.')).toBeVisible();
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/ponto$/);
  const title = `Sem vínculo ${tag}`;
  expect(await postNotice(page, title)).toBeGreaterThanOrEqual(400);
  expect(await noticesTitled(title)).toBe(0);
});

test('token expirado é renovado pelo refresh sem perder a sessão', async ({ page, context }) => {
  await login(page, users.renew.email);
  await expect(page).toHaveURL(/\/painel$/);
  const before = await readSession(context);
  await writeSession(context, { ...before, expires_at: Math.floor(Date.now() / 1000) - 60 });

  await page.goto('/painel');
  await expect(page).toHaveURL(/\/painel$/);
  const after = await readSession(context);
  // A10-01: o refresh token é rotacionado a cada renovação. O access token pode sair idêntico
  // quando a renovação cai no mesmo segundo da emissão (mesmo iat/exp), então não é o critério.
  expect(after.refresh_token).not.toBe(before.refresh_token);
  expect(after.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
});

test('conta bloqueada com a sessão aberta: gravação recusada e próxima navegação vai ao login', async ({ page }) => {
  await login(page, users.ban.email);
  await expect(page).toHaveURL(/\/painel$/);
  const { error } = await verifierDb().auth.admin.updateUserById(users.ban.id, { ban_duration: '876000h' });
  expect(error).toBeNull();

  const title = `Bloqueado ${tag}`;
  expect(await postNotice(page, title)).toBe(401);
  expect(await noticesTitled(title)).toBe(0);
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/login/);
});

test('vínculo suspenso com a sessão aberta: perde a organização na requisição seguinte', async ({ page }) => {
  await login(page, users.suspend.email);
  await expect(page).toHaveURL(/\/painel$/);
  const { error } = await verifierDb().from('organization_members').update({ active: false })
    .eq('organization_id', orgId).eq('user_id', users.suspend.id);
  expect(error).toBeNull();

  const title = `Suspenso ${tag}`;
  expect(await postNotice(page, title)).toBeGreaterThanOrEqual(400);
  expect(await noticesTitled(title)).toBe(0);
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/ponto$/);
  await expect(page.getByText('Nenhuma organização ativa vinculada a este usuário.')).toBeVisible();
});

test('atributos dos cookies de sessão e de organização ativa', async ({ page, context }) => {
  await login(page, users.cookies.email);
  await expect(page).toHaveURL(/\/painel$/);
  const status = await page.evaluate(async (id) => {
    const res = await fetch('/api/active-org', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ organizationId: id }),
    });
    return res.status;
  }, orgId);
  expect(status).toBe(200);

  const all = await context.cookies();
  const session = all.filter((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name));
  expect(session.length).toBeGreaterThan(0);
  for (const c of session) {
    // Lido pelo cliente do navegador (ativação e saída): sem HttpOnly; host-only, Lax.
    expect(c).toMatchObject({ path: '/', sameSite: 'Lax', httpOnly: false, secure: false, domain: '127.0.0.1' });
  }
  const org = all.find((c) => c.name === 'np_active_org_id');
  expect(org).toMatchObject({ value: orgId, path: '/', sameSite: 'Lax', httpOnly: true, secure: false, domain: '127.0.0.1' });
});
