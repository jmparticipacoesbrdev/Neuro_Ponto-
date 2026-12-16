import { expect, test } from '@playwright/test';
import { employeeIdByCpf, verifierDb } from './support/env';
import { CPF, USERS } from './support/users';

// LGPD Art. 18 VI: consentimento -> cadastro do template -> revogacao com eliminacao fisica.
test.describe.configure({ mode: 'serial' });
test.use({ storageState: USERS.joao.storage });

const embedding = Array.from({ length: 128 }, (_, i) => Math.sin(i + 1) / 2);

test('consentimento, cadastro biometrico e revogacao com eliminacao imediata', async ({ page }) => {
  const employeeId = await employeeIdByCpf(CPF.joao);
  const db = verifierDb();

  await page.goto('/ponto');
  await expect(page.getByText('Não autorizado')).toBeVisible();

  // Sem consentimento o servidor recusa o template
  const refused = await page.request.post('/api/lgpd/biometrics/enroll', {
    data: { employeeId, embedding },
  });
  expect(refused.ok()).toBe(false);

  // Termo + consentimento expresso
  await page.getByRole('button', { name: 'Ler e Autorizar Biometria' }).click();
  const confirm = page.getByRole('button', { name: 'Confirmar Consentimento LGPD' });
  await expect(confirm).toBeDisabled();
  await page.getByRole('checkbox').check();
  await confirm.click();
  await expect(page.getByText('Consentimento biométrico LGPD registrado com sucesso.')).toBeVisible();
  await expect(page.getByText('Autorizado', { exact: true })).toBeVisible();

  // Cadastro do template (captura simulada: a UI web nao tem camera)
  const enrolled = await page.request.post('/api/lgpd/biometrics/enroll', {
    data: { employeeId, embedding },
  });
  expect(enrolled.status()).toBe(201);

  const { data: stored } = await db
    .from('employee_biometric_templates')
    .select('embedding_ciphertext, embedding_dim')
    .eq('employee_id', employeeId)
    .single();
  expect(stored?.embedding_dim).toBe(128);
  // Criptografado em repouso: nenhum valor do vetor aparece em claro
  expect(stored?.embedding_ciphertext).not.toContain(String(embedding[0]));

  // Revogacao pelo titular
  await page.reload();
  await page.getByRole('button', { name: 'Revogar & Excluir Biometria (Art. 18 VI)' }).click();
  await expect(page.getByText(/Consentimento revogado\. 1 template\(s\) biométrico\(s\) eliminado\(s\)/)).toBeVisible();
  await expect(page.getByText('Revogado (Template Eliminado)')).toBeVisible();

  const { count: templatesLeft } = await db
    .from('employee_biometric_templates')
    .select('id', { count: 'exact', head: true })
    .eq('employee_id', employeeId);
  expect(templatesLeft).toBe(0);

  const { data: consents } = await db
    .from('biometric_consents')
    .select('status, revoked_at, revocation_reason, granted_at')
    .eq('employee_id', employeeId);
  expect(consents).toHaveLength(1);
  expect(consents?.[0]?.status).toBe('REVOKED');
  expect(consents?.[0]?.revoked_at).not.toBeNull();

  // Depois da revogacao, nenhum template novo e aceito
  const afterRevoke = await page.request.post('/api/lgpd/biometrics/enroll', {
    data: { employeeId, embedding },
  });
  expect(afterRevoke.ok()).toBe(false);
});

test('a trilha de consentimento e imutavel mesmo para o service_role', async () => {
  const employeeId = await employeeIdByCpf(CPF.joao);
  const { error } = await verifierDb()
    .from('biometric_consents')
    .delete()
    .eq('employee_id', employeeId);
  expect(error).not.toBeNull();
});
