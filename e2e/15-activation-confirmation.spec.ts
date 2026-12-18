import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { ANON_KEY, SUPABASE_URL, verifierDb } from './support/env';
import { PASSWORD } from './support/users';

// A02-01: ativação quando o cadastro exige confirmação de e-mail (sem sessão imediata).
// O convite só é consumido no resgate, com sessão; a confirmação volta por /auth/confirm,
// que só redireciona para caminhos internos permitidos.
const tag = randomUUID().slice(0, 8);
const seed = Math.floor(Math.random() * 300_000) + 700_000;

function cpfFrom(n: number): string {
  const digits = Array.from(String(100_000_000 + (n % 899_999_999)).padStart(9, '0'), Number);
  for (const len of [9, 10]) {
    const sum = digits.slice(0, len).reduce((acc, d, i) => acc + d * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    digits.push(r === 10 ? 0 : r);
  }
  return digits.join('');
}

function cnpjFrom(n: number): string {
  const digits = Array.from(`${String(10_000_000 + (n % 89_999_999)).padStart(8, '0')}0001`, Number);
  for (const weights of [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ]) {
    const r = digits.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    digits.push(r < 2 ? 0 : 11 - r);
  }
  return digits.join('');
}

type Invite = { employeeId: string; cpf: string; token: string; invitationId: string };
const invites: Invite[] = [];

test.beforeAll(async () => {
  const db = verifierDb();
  const hrEmail = `rh-a0201-${tag}@test.local`;
  const hrUser = await db.auth.admin.createUser({ email: hrEmail, password: PASSWORD, email_confirm: true });
  if (hrUser.error || !hrUser.data.user) throw new Error(hrUser.error?.message);
  const org = await db.from('organizations').insert({ name: `Org A0201 ${tag}`, slug: `org-a0201-${tag}` }).select('id').single();
  if (org.error) throw new Error(org.error.message);
  const company = await db.from('companies').insert({
    organization_id: org.data.id, legal_name: `Empresa A0201 ${tag} Ltda`, trade_name: 'A0201', cnpj: cnpjFrom(seed),
  }).select('id').single();
  if (company.error) throw new Error(company.error.message);
  const branch = await db.from('branches').insert({
    organization_id: org.data.id, company_id: company.data.id, name: 'Matriz A0201', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
  }).select('id').single();
  if (branch.error) throw new Error(branch.error.message);
  const schedule = await db.from('work_schedules').insert({
    organization_id: org.data.id, name: '5x2 A0201', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
    entry_time: '08:00', exit_time: '17:00',
  }).select('id').single();
  if (schedule.error) throw new Error(schedule.error.message);
  const member = await db.from('organization_members').insert({ organization_id: org.data.id, user_id: hrUser.data.user.id, role: 'hr' });
  if (member.error) throw new Error(member.error.message);

  const hr = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const signIn = await hr.auth.signInWithPassword({ email: hrEmail, password: PASSWORD });
  if (signIn.error) throw new Error(signIn.error.message);

  for (let i = 1; i <= 3; i++) {
    const cpf = cpfFrom(seed + i);
    const emp = await db.from('employees').insert({
      organization_id: org.data.id, company_id: company.data.id, branch_id: branch.data.id, work_schedule_id: schedule.data.id,
      full_name: `Convidado ${i} A0201`, cpf, admission_date: '2026-01-02',
    }).select('id').single();
    if (emp.error) throw new Error(emp.error.message);
    const inv = await hr.rpc('create_employee_invitation', { p_employee_id: emp.data.id, p_expires_hours: 48 });
    if (inv.error) throw new Error(inv.error.message);
    invites.push({ employeeId: emp.data.id, cpf, token: inv.data.token, invitationId: inv.data.id });
  }
});

async function invitationRow(id: string) {
  const { data, error } = await verifierDb().from('employee_invitations').select('claimed_at, claimed_by_user_id').eq('id', id).single();
  if (error) throw new Error(error.message);
  return data;
}

async function confirmationLink(email: string) {
  const link = await verifierDb().auth.admin.generateLink({ type: 'signup', email, password: PASSWORD });
  if (link.error) throw new Error(link.error.message);
  return { hashedToken: link.data.properties.hashed_token, userId: link.data.user.id };
}

function trackClaims(page: Page) {
  const claims: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/invitations/claim')) claims.push(req.url());
  });
  return claims;
}

test('cadastro sem sessão orienta a confirmação, não consome o convite e retoma após o link', async ({ page }) => {
  const invite = invites[0]!;
  const email = `convidado-a0201-${tag}@test.local`;
  const claims = trackClaims(page);
  // Destino com confirmação de e-mail: o cadastro volta só com o usuário, sem sessão.
  await page.route('**/auth/v1/signup**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: randomUUID(), aud: 'authenticated', role: '', email, phone: '',
        confirmation_sent_at: new Date().toISOString(), app_metadata: { provider: 'email', providers: ['email'] },
        user_metadata: {}, identities: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        is_anonymous: false,
      }),
    }),
  );

  await page.goto(`/ativar?token=${invite.token}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByLabel('Confirme seu CPF').fill(invite.cpf);
  await page.getByRole('button', { name: 'Vincular e Acessar Ponto' }).click();

  await expect(page.locator('form').getByRole('status')).toContainText('Enviamos um link de confirmação');
  await expect(page.locator('form').getByRole('status')).toContainText(email);
  expect(claims).toEqual([]);
  expect((await invitationRow(invite.invitationId)).claimed_at).toBeNull();

  // A pessoa abre o link de confirmação na mesma aba: a sessão é criada e o código volta preenchido.
  await page.unroute('**/auth/v1/signup**');
  const { hashedToken, userId } = await confirmationLink(email);
  await page.goto(`/auth/confirm?token_hash=${hashedToken}&type=signup&next=/ativar`);
  await expect(page).toHaveURL(/\/ativar$/);
  await expect(page.getByText(`Sessão ativa como ${email}`)).toBeVisible();
  await expect(page.getByLabel('Código de convite')).toHaveValue(invite.token);
  await page.getByLabel('Confirme seu CPF').fill(invite.cpf);
  await page.getByRole('button', { name: 'Vincular e Acessar Ponto' }).click();
  await expect(page).toHaveURL(/\/ponto$/);

  const row = await invitationRow(invite.invitationId);
  expect(row.claimed_by_user_id).toBe(userId);
  expect(claims).toHaveLength(1);
});

test('/auth/confirm não redireciona para fora e recusa link inválido com mensagem genérica', async ({ page }) => {
  const email = `externo-a0201-${tag}@test.local`;
  const { hashedToken } = await confirmationLink(email);
  await page.goto(`/auth/confirm?token_hash=${hashedToken}&type=signup&next=https://externo.example/roubo`);
  await expect(page).toHaveURL(/127\.0\.0\.1:3100\/ativar$/);

  await page.context().clearCookies();
  await page.goto('/auth/confirm?token_hash=invalido&type=signup&next=/ativar');
  await expect(page).toHaveURL(/\/login\?erro=confirmacao$/);
  await expect(page.getByRole('alert').filter({ hasText: 'Link de confirmação' })).toContainText('Link de confirmação inválido ou expirado');
});

test('cadastro com sessão imediata continua resgatando direto; erro de cadastro não expõe o Supabase', async ({ page }) => {
  const invite = invites[1]!;
  const email = `direto-a0201-${tag}@test.local`;
  await page.goto(`/ativar?token=${invite.token}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByLabel('Confirme seu CPF').fill(invite.cpf);
  await page.getByRole('button', { name: 'Vincular e Acessar Ponto' }).click();
  await expect(page).toHaveURL(/\/ponto$/);
  expect((await invitationRow(invite.invitationId)).claimed_at).not.toBeNull();

  // E-mail já cadastrado: mensagem fixa, sem o texto do Supabase.
  await page.context().clearCookies();
  await page.goto(`/ativar?token=${invites[2]!.token}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByLabel('Confirme seu CPF').fill(invites[2]!.cpf);
  await page.getByRole('button', { name: 'Vincular e Acessar Ponto' }).click();
  const alert = page.locator('form').getByRole('alert');
  await expect(alert).toContainText('Não foi possível criar a conta');
  await expect(alert).not.toContainText(/registered|already/i);
  expect((await invitationRow(invites[2]!.invitationId)).claimed_at).toBeNull();
});
