import { randomUUID } from 'node:crypto';
import { expect, test, type APIResponse, type BrowserContext, type Page } from '@playwright/test';
import { verifierDb } from './support/env';
import { PASSWORD } from './support/users';

// A04-03: gravações em /api/* só aceitam a origem configurada (APP_ORIGINS) e respostas
// autenticadas nunca vão para cache compartilhado.
test.describe.configure({ mode: 'default' });

const tag = randomUUID().slice(0, 8);
const APP = 'http://127.0.0.1:3100';
// Mesmo site (a porta não conta para SameSite): o navegador envia os cookies Lax.
const SAME_SITE_OTHER_PORT = 'http://127.0.0.1:3999';
const multiEmail = `rh-multi-a0403-${tag}@test.local`;
const soloEmail = `rh-solo-a0403-${tag}@test.local`;
const orgs: Record<'alfa' | 'beta', { id: string; name: string }> = {
  alfa: { id: '', name: `Origem Alfa ${tag}` },
  beta: { id: '', name: `Origem Beta ${tag}` },
};

test.beforeAll(async () => {
  const db = verifierDb();
  const created = await db.from('organizations').insert([
    { name: orgs.alfa.name, slug: `origem-alfa-a0403-${tag}` },
    { name: orgs.beta.name, slug: `origem-beta-a0403-${tag}` },
  ]).select('id, name');
  if (created.error) throw new Error(created.error.message);
  for (const o of created.data) orgs[o.name === orgs.alfa.name ? 'alfa' : 'beta'].id = o.id;
  const multi = await db.auth.admin.createUser({ email: multiEmail, password: PASSWORD, email_confirm: true });
  const solo = await db.auth.admin.createUser({ email: soloEmail, password: PASSWORD, email_confirm: true });
  if (multi.error || solo.error) throw new Error(multi.error?.message ?? solo.error?.message);
  const members = await db.from('organization_members').insert([
    { organization_id: orgs.alfa.id, user_id: multi.data.user!.id, role: 'hr' },
    { organization_id: orgs.beta.id, user_id: multi.data.user!.id, role: 'hr' },
    { organization_id: orgs.beta.id, user_id: solo.data.user!.id, role: 'hr' },
  ]);
  if (members.error) throw new Error(members.error.message);
});

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

/** Login do RH com duas organizações, já em Alfa. */
async function loginInAlfa(page: Page) {
  await login(page, multiEmail);
  const chooser = page.getByRole('heading', { name: 'Selecione a organização' });
  const select = page.getByLabel('Organizacao ativa');
  await expect(chooser.or(select).first()).toBeVisible();
  if (await chooser.isVisible()) await page.getByRole('button', { name: new RegExp(`^${orgs.alfa.name}`) }).click();
  else if ((await select.inputValue()) !== orgs.alfa.id) await select.selectOption(orgs.alfa.id);
  await expect(select).toHaveValue(orgs.alfa.id);
}

async function activeOrgCookie(context: BrowserContext) {
  return (await context.cookies()).find((c) => c.name === 'np_active_org_id')?.value ?? null;
}

async function noticesTitled(title: string) {
  const { data, error } = await verifierDb().from('notices').select('organization_id').eq('title', title);
  if (error) throw new Error(error.message);
  return data.map((n) => n.organization_id);
}

async function expectRejected(res: APIResponse) {
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ code: 'ORIGIN_REJECTED' });
  expect(res.headers()['set-cookie']).toBeUndefined();
  expect(res.headers()['cache-control']).toContain('no-store');
}

const FORGED: Array<{ label: string; headers: Record<string, string> }> = [
  { label: 'Origin de outro site', headers: { origin: 'https://evil.example' } },
  { label: 'Origin da mesma máquina em outra porta', headers: { origin: SAME_SITE_OTHER_PORT } },
  { label: 'Origin null', headers: { origin: 'null' } },
  { label: 'sem Origin, Sec-Fetch-Site cross-site', headers: { 'sec-fetch-site': 'cross-site' } },
  { label: 'sem Origin, Sec-Fetch-Site same-site', headers: { 'sec-fetch-site': 'same-site' } },
  { label: 'Origin confiável com Sec-Fetch-Site cross-site', headers: { origin: APP, 'sec-fetch-site': 'cross-site' } },
];

test('cabeçalhos forjados com sessão real: 403 antes da sessão, sem efeito no banco nem no cookie', async ({ page, context }) => {
  await loginInAlfa(page);
  const cookieBefore = await activeOrgCookie(context);
  expect(cookieBefore).toBe(orgs.alfa.id);
  const punchesBefore = await verifierDb().from('time_punches').select('id', { count: 'exact', head: true });

  for (const { label, headers } of FORGED) {
    const title = `Forjado ${label} ${tag}`;
    await test.step(label, async () => {
      await expectRejected(await page.request.post('/api/active-org', { headers, data: { organizationId: orgs.beta.id } }));
      await expectRejected(await page.request.post('/api/notices', { headers, data: { title, body: 'Aviso forjado A04-03' } }));
      await expectRejected(await page.request.patch('/api/admin/employees', { headers, data: { id: randomUUID(), fullName: 'Forjado' } }));
      await expectRejected(await page.request.post('/api/punches', { headers, data: { type: 'IN' } }));
      expect(await noticesTitled(title)).toEqual([]);
      expect(await activeOrgCookie(context)).toBe(cookieBefore);
    });
  }
  const punchesAfter = await verifierDb().from('time_punches').select('id', { count: 'exact', head: true });
  expect(punchesAfter.count).toBe(punchesBefore.count);

  // Controle positivo: a mesma sessão, com a origem configurada, grava.
  const title = `Origem própria ${tag}`;
  const ok = await page.request.post('/api/notices', {
    headers: { origin: APP, 'sec-fetch-site': 'same-origin' },
    data: { title, body: 'Aviso com a origem configurada' },
  });
  expect(ok.status()).toBeLessThan(300);
  expect(await noticesTitled(title)).toEqual([orgs.alfa.id]);
});

test('formulário em outra porta da mesma máquina: navegador envia cookies, servidor recusa', async ({ page, context }) => {
  await loginInAlfa(page);
  const title = `Mesmo site ${tag}`;
  // CSRF clássico: POST de navegação com corpo text/plain que vira JSON válido
  // ({"title":…,"x":"="}). Mesmo site, então os cookies SameSite=Lax vão junto.
  const fieldName = JSON.stringify({ title, body: 'Aviso de outra origem' }).replace(/}$/, ',"x":"');
  const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  await context.route(`${SAME_SITE_OTHER_PORT}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>outra origem</title>
        <form method="post" action="${APP}/api/notices" enctype="text/plain">
          <input type="hidden" name="${escapeAttr(fieldName)}" value='"}'>
          <button type="submit">Enviar</button>
        </form>`,
    }),
  );
  await page.goto(`${SAME_SITE_OTHER_PORT}/`);

  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${APP}/api/notices` && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Enviar' }).click(),
  ]);
  const sent = await response.request().allHeaders();
  expect(sent.origin).toBe(SAME_SITE_OTHER_PORT);
  expect(sent.cookie ?? '').toContain('np_active_org_id=');
  expect(response.request().postData()).toBe(`${fieldName}="}\r\n`);
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ code: 'ORIGIN_REJECTED' });
  expect(await noticesTitled(title)).toEqual([]);
});

test('uso legítimo pela interface: troca de organização e gravação continuam funcionando', async ({ page, context }) => {
  await loginInAlfa(page);
  await page.goto('/painel/avisos');
  await page.getByLabel('Organizacao ativa').selectOption(orgs.beta.id);
  await expect(page.getByLabel('Organizacao ativa')).toHaveValue(orgs.beta.id);
  await expect.poll(() => activeOrgCookie(context)).toBe(orgs.beta.id);

  const title = `Interface ${tag}`;
  await page.getByLabel('Título').fill(title);
  await page.getByLabel('Mensagem').fill('Gravação legítima pela interface.');
  await page.getByRole('button', { name: 'Publicar Aviso' }).click();
  await expect.poll(() => noticesTitled(title)).toEqual([orgs.beta.id]);
});

test('Cache-Control privado em API (sucesso e erro), páginas e renovação de sessão', async ({ page, context }) => {
  await loginInAlfa(page);
  const noStore = (value: string | undefined, where: string) => {
    expect(value, where).toContain('no-store');
    expect(value, where).not.toMatch(/\bpublic\b|s-maxage/);
  };

  for (const path of ['/painel', '/ponto', '/painel/avisos']) {
    const res = await page.goto(path);
    noStore(res!.headers()['cache-control'], path);
  }
  noStore((await page.request.get('/api/panel/live-status')).headers()['cache-control'], 'API com sucesso');
  const invalid = await page.request.post('/api/notices', { headers: { origin: APP }, data: { title: '' } });
  expect(invalid.status()).toBeGreaterThanOrEqual(400);
  noStore(invalid.headers()['cache-control'], 'API com erro');

  // Renovação: access token expirado, o middleware grava cookies novos na resposta da página.
  const parts = (await context.cookies()).filter((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name));
  const sorted = parts.sort((a, b) => Number(a.name.split('.').pop()) - Number(b.name.split('.').pop()));
  const session = JSON.parse(Buffer.from(sorted.map((c) => c.value).join('').replace(/^base64-/, ''), 'base64url').toString('utf8'));
  const base = sorted[0]!.name.replace(/\.\d+$/, '');
  const value = `base64-${Buffer.from(JSON.stringify({ ...session, expires_at: Math.floor(Date.now() / 1000) - 60 })).toString('base64url')}`;
  const chunks = value.match(/.{1,3180}/g)!;
  await context.clearCookies({ name: new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.\\d+)?$`) });
  await context.addCookies(chunks.map((v, i) => ({
    name: chunks.length === 1 ? base : `${base}.${i}`, value: v, domain: sorted[0]!.domain, path: '/', sameSite: 'Lax' as const,
  })));
  const renewed = await page.request.get('/painel', { maxRedirects: 0 });
  expect(renewed.status()).toBe(200);
  expect(renewed.headers()['set-cookie'] ?? '').toMatch(/sb-.+-auth-token/);
  noStore(renewed.headers()['cache-control'], 'renovação de sessão');
});

test('duas contas na mesma URL: cada uma vê só a própria organização', async ({ browser }) => {
  const multiCtx = await browser.newContext();
  const soloCtx = await browser.newContext();
  try {
    const multiPage = await multiCtx.newPage();
    await loginInAlfa(multiPage);
    const soloPage = await soloCtx.newPage();
    await login(soloPage, soloEmail);
    await expect(soloPage).toHaveURL(/\/painel$/);

    const multiHtml = await (await multiPage.goto('/painel'))!.text();
    const soloHtml = await (await soloPage.goto('/painel'))!.text();
    expect(multiHtml).toContain(orgs.alfa.name);
    expect(soloHtml).toContain(orgs.beta.name);
    expect(soloHtml).not.toContain(orgs.alfa.name);
  } finally {
    await multiCtx.close();
    await soloCtx.close();
  }
});
