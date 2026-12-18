// A10-02/A07-01: leitura do estado de acesso (retrato) com conexão direta ao Postgres.
// Credenciais viram impressões HMAC: o retrato nunca carrega hash de PIN, senha ou template.
import { fingerprint } from './access-ledger.mjs';

const ids = (rows) => rows.map((r) => r.id).sort();

/** Impressões das credenciais presentes no banco, por id. */
export async function readCredentialFingerprints(client, keyHex) {
  const pins = {};
  for (const r of (await client.query('SELECT employee_id, pin_hash FROM public.employee_totem_pins ORDER BY employee_id')).rows) {
    pins[r.employee_id] = fingerprint(keyHex, 'pin', r.employee_id, r.pin_hash);
  }
  const templates = {};
  for (const r of (await client.query(
    'SELECT id, embedding_ciphertext, embedding_iv, embedding_auth_tag FROM public.employee_biometric_templates ORDER BY id',
  )).rows) {
    templates[r.id] = fingerprint(keyHex, 'tpl', r.id, r.embedding_ciphertext, r.embedding_iv, r.embedding_auth_tag);
  }
  const passwords = {};
  const emails = {};
  for (const r of (await client.query(
    "SELECT id, COALESCE(encrypted_password, '') AS pwd, lower(COALESCE(email, '')) AS email FROM auth.users ORDER BY id",
  )).rows) {
    passwords[r.id] = fingerprint(keyHex, 'pwd', r.id, r.pwd);
    emails[r.id] = fingerprint(keyHex, 'email', r.id, r.email);
  }
  return { pins, templates, passwords, emails };
}

/** Retrato completo do estado de acesso. Chamar dentro de uma transação REPEATABLE READ. */
export async function readAccessState(client, keyHex) {
  const q = async (sql) => (await client.query(sql)).rows;
  const organizations = await q('SELECT id, active FROM public.organizations ORDER BY id');
  const members = await q('SELECT id, role, active FROM public.organization_members ORDER BY id');
  const employees = await q('SELECT id, active, user_id FROM public.employees ORDER BY id');
  // Texto ISO do próprio Postgres: preserva 'infinity' e volta igual ao timestamptz.
  const users = await q(`
    SELECT id, to_jsonb(banned_until) #>> '{}' AS banned_until, deleted_at IS NOT NULL AS deleted
      FROM auth.users ORDER BY id`);
  const totems = await q('SELECT id, active FROM public.totem_devices ORDER BY id');
  const consents = ids(await q("SELECT id FROM public.biometric_consents WHERE status = 'GRANTED'"));
  const invitations = ids(await q(
    'SELECT id FROM public.employee_invitations WHERE revoked_at IS NULL AND claimed_at IS NULL',
  ));
  const credentials = await readCredentialFingerprints(client, keyHex);
  return { organizations, members, employees, users, totems, consents, invitations, ...credentials };
}

/** Ids desatualizados por tipo de credencial (restaurado × retrato). */
export function staleCredentials(restored, state, staleIds) {
  return {
    pins: staleIds(restored.pins, state.pins ?? {}),
    templates: staleIds(restored.templates, state.templates ?? {}),
    passwords: staleIds(restored.passwords, state.passwords ?? {}),
    emails: staleIds(restored.emails, state.emails ?? {}),
  };
}
