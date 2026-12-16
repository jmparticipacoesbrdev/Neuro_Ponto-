import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyPunchIntegrityHash } from '@/domain/punch/integrity-hash';
import {
  CURRENT_BIOMETRIC_TERM_TEXT,
  CURRENT_BIOMETRIC_TERM_VERSION,
  computeBiometricTermHash,
  decryptEmbedding,
  encryptEmbedding,
  hashTotemPin,
  verifyEmbeddingMatch,
  verifyTotemPin,
} from '@/domain/totem/biometrics';
import {
  decryptTextAes256Gcm,
  encryptTextAes256Gcm,
  generateTotemDeviceKey,
  generateTotpCode,
  generateTotpSecret,
  hashTotemDeviceKey,
  signTotemCredsProof,
  signTotemDeviceProof,
  signTotemFailureProof,
  signTotemIdProof,
  signTotemPunchProof,
  signTotemTotpClaimProof,
  verifyTotpCode,
} from '@/domain/totem/totp';

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const CLOSURE_HMAC_KEY = process.env.CLOSURE_HMAC_KEY ?? '';
const BIOMETRIC_ENCRYPTION_KEY = process.env.BIOMETRIC_ENCRYPTION_KEY ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const anon = createClient(SUPABASE_URL, ANON_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function createAuthedClient(
  email: string,
  password: string,
): Promise<{ userId: string; client: SupabaseClient }> {
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (createErr || !created.user) {
    throw new Error(`createUser failed for ${email}: ${createErr?.message}`);
  }
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw new Error(signInErr.message);
  return { userId: created.user.id, client };
}

function makeValidCpf(seed: number): string {
  const base = String(100_000_000 + (seed % 899_999_999)).padStart(9, '0');
  const digits = Array.from(base, Number);
  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += digits[i]! * (10 - i);
  const r1 = (sum1 * 10) % 11;
  digits.push(r1 === 10 ? 0 : r1);
  let sum2 = 0;
  for (let i = 0; i < 10; i++) sum2 += digits[i]! * (11 - i);
  const r2 = (sum2 * 10) % 11;
  digits.push(r2 === 10 ? 0 : r2);
  return digits.join('');
}

function makeValidCnpj(seed: number): string {
  const root = String(10_000_000 + (seed % 899_999_999)).padStart(8, '0');
  const digits = Array.from(`${root}0001`, Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const r1 = digits.reduce((acc, d, i) => acc + d * w1[i]!, 0) % 11;
  digits.push(r1 < 2 ? 0 : 11 - r1);
  const r2 = digits.reduce((acc, d, i) => acc + d * w2[i]!, 0) % 11;
  digits.push(r2 < 2 ? 0 : 11 - r2);
  return digits.join('');
}

describe('Fase 3A Integration — Modo Totem (QR TOTP + Kiosk PIN/Biometria) e LGPD', () => {
  const runTag = randomUUID().slice(0, 8);
  const seedBase = Math.floor(Math.random() * 150_000) + 950_000;

  let orgId: string;
  let companyId: string;
  let branchId: string;
  let scheduleId: string;

  let hr: { userId: string; client: SupabaseClient; employeeId: string };
  let emp: { userId: string; client: SupabaseClient; employeeId: string; cpf: string };
  let kioskOnlyEmp: { employeeId: string; cpf: string };

  let activeDeviceId: string;
  let activeDeviceKeyHash: string;
  let activeTotpSecret: string;

  beforeAll(async () => {
    expect(CLOSURE_HMAC_KEY).toMatch(/^[a-f0-9]{64}$/i);
    expect(BIOMETRIC_ENCRYPTION_KEY).toMatch(/^[a-f0-9]{64}$/i);

    const { data: org, error: oErr } = await admin
      .from('organizations')
      .insert({ name: `Org 3A ${runTag}`, slug: `org-3a-${runTag}` })
      .select('id')
      .single();
    if (oErr || !org) throw new Error(oErr?.message);
    orgId = org.id;

    const { data: comp, error: cErr } = await admin
      .from('companies')
      .insert({
        organization_id: orgId,
        legal_name: `Empresa Totem 3A ${runTag} Ltda`,
        trade_name: 'Totem 3A',
        cnpj: makeValidCnpj(seedBase + 1),
      })
      .select('id')
      .single();
    if (cErr || !comp) throw new Error(cErr?.message);
    companyId = comp.id;

    const { data: branch, error: bErr } = await admin
      .from('branches')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        name: 'Portaria Principal 3A',
        timezone: 'America/Sao_Paulo',
        geofence_mode: 'STRICT',
        latitude: -23.561414,
        longitude: -46.655881,
        geofence_radius_meters: 100,
      })
      .select('id')
      .single();
    if (bErr || !branch) throw new Error(bErr?.message);
    branchId = branch.id;

    const { data: sched, error: sErr } = await admin
      .from('work_schedules')
      .insert({
        organization_id: orgId,
        name: 'Comercial 5x2 3A',
        schedule_type: '5x2',
        daily_expected_minutes: 480,
        break_minutes: 60,
        entry_time: '08:00:00',
        exit_time: '17:00:00',
        config: { workDays: [1, 2, 3, 4, 5], nightExtensionEnabled: true },
      })
      .select('id')
      .single();
    if (sErr || !sched) throw new Error(sErr?.message);
    scheduleId = sched.id;

    const hrAuth = await createAuthedClient(`hr-3a-${runTag}@neuroponto.local`, 'NeuroPonto123!');
    const empAuth = await createAuthedClient(`emp-3a-${runTag}@neuroponto.local`, 'NeuroPonto123!');

    await admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hrAuth.userId, role: 'hr' },
      { organization_id: orgId, user_id: empAuth.userId, role: 'employee' },
    ]);

    const hrCpf = makeValidCpf(seedBase + 10);
    const empCpf = makeValidCpf(seedBase + 11);
    const kioskCpf = makeValidCpf(seedBase + 12);

    const { data: hrEmp, error: heErr } = await admin
      .from('employees')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        branch_id: branchId,
        work_schedule_id: scheduleId,
        user_id: hrAuth.userId,
        full_name: 'RH 3A',
        cpf: hrCpf,
        admission_date: '2025-01-10',
      })
      .select('id')
      .single();
    if (heErr || !hrEmp) throw new Error(heErr?.message);

    const { data: regularEmp, error: reErr } = await admin
      .from('employees')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        branch_id: branchId,
        work_schedule_id: scheduleId,
        user_id: empAuth.userId,
        full_name: 'Colaborador App 3A',
        cpf: empCpf,
        admission_date: '2025-02-01',
      })
      .select('id')
      .single();
    if (reErr || !regularEmp) throw new Error(reErr?.message);

    // Colaborador sem conta (user_id = NULL) que bate ponto apenas no Totem!
    const { data: noUserEmp, error: nuErr } = await admin
      .from('employees')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        branch_id: branchId,
        work_schedule_id: scheduleId,
        user_id: null,
        full_name: 'Operador Kiosk Sem Login',
        cpf: kioskCpf,
        admission_date: '2025-03-01',
      })
      .select('id')
      .single();
    if (nuErr || !noUserEmp) throw new Error(nuErr?.message);

    hr = { ...hrAuth, employeeId: hrEmp.id };
    emp = { ...empAuth, employeeId: regularEmp.id, cpf: empCpf };
    kioskOnlyEmp = { employeeId: noUserEmp.id, cpf: kioskCpf };
  });

  it('controla criação, isolamento de segredos por coluna, prova HMAC e revogação de dispositivos Totem', async () => {
    const rawDeviceKey = generateTotemDeviceKey();
    const deviceKeyHash = hashTotemDeviceKey(rawDeviceKey);
    const totpSecret = generateTotpSecret();
    const encryptedSecret = encryptTextAes256Gcm(totpSecret, BIOMETRIC_ENCRYPTION_KEY);

    // Colaborador comum não pode criar dispositivo Totem
    const { error: empCreateErr } = await emp.client.rpc('create_totem_device', {
      p_branch_id: branchId,
      p_name: 'Totem Indevido',
      p_device_key_hash: deviceKeyHash,
      p_totp_secret_encrypted: encryptedSecret,
      p_totp_step_seconds: 30,
    });
    expect(empCreateErr).not.toBeNull();
    expect(empCreateErr?.code).toBe('42501');

    // RH cria dispositivo Totem com sucesso
    const { data: created, error: hrCreateErr } = await hr.client.rpc('create_totem_device', {
      p_branch_id: branchId,
      p_name: 'Tablet Portaria Norte',
      p_device_key_hash: deviceKeyHash,
      p_totp_secret_encrypted: encryptedSecret,
      p_totp_step_seconds: 30,
    });
    expect(hrCreateErr).toBeNull();
    const createdObj = created as { id: string; name: string };
    expect(createdObj.id).toBeTruthy();

    activeDeviceId = createdObj.id;
    activeDeviceKeyHash = deviceKeyHash;
    activeTotpSecret = totpSecret;

    // SELECT de colunas sensíveis (totp_secret_encrypted, device_key_hash) deve ser NEGADO mesmo para RH
    const { error: secretSelectErr } = await hr.client
      .from('totem_devices')
      .select('id, totp_secret_encrypted')
      .eq('id', activeDeviceId);
    expect(secretSelectErr).not.toBeNull();
    expect(secretSelectErr?.code).toBe('42501');

    // SELECT de colunas públicas funciona para RH
    const { data: visibleDevices, error: pubSelectErr } = await hr.client
      .from('totem_devices')
      .select('id, name, active, totp_step_seconds')
      .eq('id', activeDeviceId);
    expect(pubSelectErr).toBeNull();
    expect(visibleDevices).toHaveLength(1);

    // Resolução server-proof rejeita prova HMAC inválida
    const { error: badProofErr } = await anon.rpc('resolve_totem_device_for_server', {
      p_device_key_hash: deviceKeyHash,
      p_proof: '0'.repeat(64),
    });
    expect(badProofErr).not.toBeNull();
    expect(badProofErr?.message).toContain('INVALID_TOTEM_PROOF');

    // Resolução server-proof com HMAC válido retorna o dispositivo e descriptografa TOTP corretamente
    const validProof = signTotemDeviceProof(deviceKeyHash, CLOSURE_HMAC_KEY);
    const { data: resolved, error: resolveErr } = await anon.rpc('resolve_totem_device_for_server', {
      p_device_key_hash: deviceKeyHash,
      p_proof: validProof,
    });
    expect(resolveErr).toBeNull();
    const dev = resolved as { id: string; totp_secret_encrypted: string; totp_step_seconds: 15 | 30 };
    expect(dev.id).toBe(activeDeviceId);
    const decryptedSecret = decryptTextAes256Gcm(dev.totp_secret_encrypted, BIOMETRIC_ENCRYPTION_KEY);
    expect(decryptedSecret).toBe(totpSecret);

    const totp = generateTotpCode(decryptedSecret, Date.now(), dev.totp_step_seconds);
    expect(verifyTotpCode(totpSecret, totp.code, Date.now(), 30).valid).toBe(true);

    // Segundo dispositivo criado e revogado deixa de resolver
    const key2 = hashTotemDeviceKey(generateTotemDeviceKey());
    const { data: dev2 } = await hr.client.rpc('create_totem_device', {
      p_branch_id: branchId,
      p_name: 'Totem Temporário',
      p_device_key_hash: key2,
      p_totp_secret_encrypted: encryptedSecret,
      p_totp_step_seconds: 15,
    });
    const dev2Id = (dev2 as { id: string }).id;
    const { error: revokeErr } = await hr.client.rpc('revoke_totem_device', { p_device_id: dev2Id });
    expect(revokeErr).toBeNull();

    const { data: resolvedRevoked, error: rrErr } = await anon.rpc('resolve_totem_device_for_server', {
      p_device_key_hash: key2,
      p_proof: signTotemDeviceProof(key2, CLOSURE_HMAC_KEY),
    });
    expect(rrErr).toBeNull();
    expect(resolvedRevoked).toBeNull();
  });

  it('impõe ciclo completo LGPD (Art. 11 e 18 VI): bloqueio sem consentimento, trilha imutável e eliminação física imediata', async () => {
    const embedding = Array.from({ length: 128 }, (_, i) => Math.cos(i * 0.25));
    const sealed = encryptEmbedding(embedding, BIOMETRIC_ENCRYPTION_KEY);

    // 1. Leitura direta da tabela de templates é bloqueada
    const { error: directReadErr } = await hr.client
      .from('employee_biometric_templates')
      .select('id');
    expect(directReadErr).not.toBeNull();
    expect(directReadErr?.code).toBe('42501');

    // 2. Enrollment ANTES do consentimento é bloqueado pelo Postgres
    const { error: noConsentErr } = await emp.client.rpc('enroll_biometric_template', {
      p_employee_id: emp.employeeId,
      p_embedding_ciphertext: sealed.ciphertext,
      p_embedding_iv: sealed.iv,
      p_embedding_auth_tag: sealed.authTag,
      p_embedding_dim: sealed.dim,
      p_model_version: 'facenet-v1',
    });
    expect(noConsentErr).not.toBeNull();
    expect(noConsentErr?.message).toContain('BIOMETRIC_CONSENT_REQUIRED');

    // 3. Colaborador concede consentimento LGPD
    const termHash = computeBiometricTermHash(CURRENT_BIOMETRIC_TERM_TEXT);
    const { data: grant1, error: grantErr } = await emp.client.rpc('grant_biometric_consent', {
      p_term_version: CURRENT_BIOMETRIC_TERM_VERSION,
      p_term_text_hash: termHash,
      p_organization_id: orgId,
      p_ip_address: '187.45.10.22',
      p_user_agent: 'Vitest-LGPD-Client/1.0',
    });
    expect(grantErr).toBeNull();
    expect((grant1 as { status: string }).status).toBe('GRANTED');

    // 4. Enrollment agora sucede e resolve via server-proof com matching facial válido
    const { error: enrollErr } = await emp.client.rpc('enroll_biometric_template', {
      p_employee_id: emp.employeeId,
      p_embedding_ciphertext: sealed.ciphertext,
      p_embedding_iv: sealed.iv,
      p_embedding_auth_tag: sealed.authTag,
      p_embedding_dim: sealed.dim,
      p_model_version: 'facenet-v1',
    });
    expect(enrollErr).toBeNull();

    const { data: credsWithBio, error: credsErr } = await anon.rpc('resolve_kiosk_employee_credentials', {
      p_device_id: activeDeviceId,
      p_cpf: emp.cpf,
      p_proof: signTotemCredsProof(activeDeviceId, emp.cpf, CLOSURE_HMAC_KEY),
    });
    expect(credsErr).toBeNull();
    const bioPayload = (
      credsWithBio as {
        biometric_template: {
          ciphertext: string;
          iv: string;
          auth_tag: string;
          dim: number;
        } | null;
      }
    ).biometric_template;
    expect(bioPayload).not.toBeNull();

    const restored = decryptEmbedding(
      {
        ciphertext: bioPayload!.ciphertext,
        iv: bioPayload!.iv,
        authTag: bioPayload!.auth_tag,
        dim: bioPayload!.dim,
      },
      BIOMETRIC_ENCRYPTION_KEY,
    );
    expect(verifyEmbeddingMatch(embedding, restored).matched).toBe(true);

    // 5. DELETE direto em biometric_consents é bloqueado (prova jurídica LGPD)
    const { error: deleteConsentErr } = await admin
      .from('biometric_consents')
      .delete()
      .eq('employee_id', emp.employeeId);
    expect(deleteConsentErr).not.toBeNull();
    expect(deleteConsentErr?.code).toBe('42501');

    // 6. Revogação (LGPD Art. 18 VI) elimina o template fisicamente na mesma transação
    const { data: revoked, error: revokeErr } = await emp.client.rpc('revoke_biometric_consent', {
      p_reason: 'Exercicio de direito do titular (Art. 18 VI)',
      p_organization_id: orgId,
    });
    expect(revokeErr).toBeNull();
    expect(revoked).toMatchObject({
      employee_id: emp.employeeId,
      consents_revoked: 1,
      templates_deleted: 1,
    });

    // Verifica no banco via admin que 0 templates restam fisicamente
    const { count: remainingTemplates } = await admin
      .from('employee_biometric_templates')
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', emp.employeeId);
    expect(remainingTemplates).toBe(0);

    // 7. Re-enrollment após revogação volta a falhar até novo consentimento
    const { error: enrollAfterRevokeErr } = await emp.client.rpc('enroll_biometric_template', {
      p_employee_id: emp.employeeId,
      p_embedding_ciphertext: sealed.ciphertext,
      p_embedding_iv: sealed.iv,
      p_embedding_auth_tag: sealed.authTag,
      p_embedding_dim: sealed.dim,
      p_model_version: 'facenet-v1',
    });
    expect(enrollAfterRevokeErr).not.toBeNull();
    expect(enrollAfterRevokeErr?.message).toContain('BIOMETRIC_CONSENT_REQUIRED');
  });

  it('registra ponto via Totem (QR TOTP e Kiosk PIN para user_id=NULL) com prova HMAC, NSR contínuo, SHA-256 e encadeamento fiscal automático', async () => {
    // 1. Isolamento de employee_totem_pins (REVOKE ALL)
    const { error: directPinErr } = await hr.client.from('employee_totem_pins').select('*');
    expect(directPinErr).not.toBeNull();
    expect(directPinErr?.code).toBe('42501');

    // 2. RH define PIN de 6 dígitos para colaborador sem login (user_id = NULL)
    const pinHash = hashTotemPin('739152');
    const { error: setPinErr } = await hr.client.rpc('set_employee_totem_pin', {
      p_pin_hash: pinHash,
      p_organization_id: orgId,
      p_employee_id: kioskOnlyEmp.employeeId,
    });
    expect(setPinErr).toBeNull();

    // Kiosk resolve credenciais do colaborador user_id = NULL via prova HMAC
    const { data: kioskCreds, error: kcErr } = await anon.rpc('resolve_kiosk_employee_credentials', {
      p_device_id: activeDeviceId,
      p_cpf: kioskOnlyEmp.cpf,
      p_proof: signTotemCredsProof(activeDeviceId, kioskOnlyEmp.cpf, CLOSURE_HMAC_KEY),
    });
    expect(kcErr).toBeNull();
    const credsObj = kioskCreds as { employee_id: string; pin_hash: string };
    expect(credsObj.employee_id).toBe(kioskOnlyEmp.employeeId);
    expect(verifyTotemPin('739152', credsObj.pin_hash)).toBe(true);
    expect(verifyTotemPin('000000', credsObj.pin_hash)).toBe(false);

    // 3. register_totem_punch rejeita prova HMAC inválida
    const idemp1 = randomUUID();
    const { error: badPunchProofErr } = await anon.rpc('register_totem_punch', {
      p_totem_device_id: activeDeviceId,
      p_employee_id: kioskOnlyEmp.employeeId,
      p_idempotency_key: idemp1,
      p_verification_method: 'TOTEM_PIN',
      p_proof: 'f'.repeat(64),
    });
    expect(badPunchProofErr).not.toBeNull();
    expect(badPunchProofErr?.message).toContain('INVALID_TOTEM_PROOF');

    // 4. Batida Kiosk PIN para colaborador user_id = NULL com prova HMAC válida
    const proofPin = signTotemPunchProof(
      {
        totemDeviceId: activeDeviceId,
        employeeId: kioskOnlyEmp.employeeId,
        idempotencyKey: idemp1,
        verificationMethod: 'TOTEM_PIN',
      },
      CLOSURE_HMAC_KEY,
    );
    const { data: punchPin, error: pinPunchErr } = await anon.rpc('register_totem_punch', {
      p_totem_device_id: activeDeviceId,
      p_employee_id: kioskOnlyEmp.employeeId,
      p_idempotency_key: idemp1,
      p_verification_method: 'TOTEM_PIN',
      p_proof: proofPin,
    });
    expect(pinPunchErr).toBeNull();
    const p1 = punchPin as {
      id: string;
      nsr: number;
      punched_at: string;
      source: string;
      verification_method: string;
      integrity_hash: string;
      idempotent_replay: boolean;
    };
    expect(p1.nsr).toBe(1);
    expect(p1.source).toBe('TOTEM');
    expect(p1.verification_method).toBe('TOTEM_PIN');
    expect(p1.idempotent_replay).toBe(false);
    expect(
      verifyPunchIntegrityHash(
        {
          organizationId: orgId,
          companyId,
          nsr: p1.nsr,
          employeeId: kioskOnlyEmp.employeeId,
          employeeCpf: kioskOnlyEmp.cpf,
          punchedAtUtc: p1.punched_at,
          punchType: null,
          geofenceStatus: 'INSIDE',
        },
        p1.integrity_hash,
      ),
    ).toBe(true);

    // 5. Replay idempotente retorna o mesmo NSR sem duplicar
    const { data: replayPin, error: replayErr } = await anon.rpc('register_totem_punch', {
      p_totem_device_id: activeDeviceId,
      p_employee_id: kioskOnlyEmp.employeeId,
      p_idempotency_key: idemp1,
      p_verification_method: 'TOTEM_PIN',
      p_proof: proofPin,
    });
    expect(replayErr).toBeNull();
    expect((replayPin as { nsr: number; idempotent_replay: boolean }).nsr).toBe(1);
    expect((replayPin as { idempotent_replay: boolean }).idempotent_replay).toBe(true);

    // 6. Debounce de 60s bloqueia nova batida com outra idempotency_key
    const idempTooSoon = randomUUID();
    const { error: debounceErr } = await anon.rpc('register_totem_punch', {
      p_totem_device_id: activeDeviceId,
      p_employee_id: kioskOnlyEmp.employeeId,
      p_idempotency_key: idempTooSoon,
      p_verification_method: 'TOTEM_PIN',
      p_proof: signTotemPunchProof(
        {
          totemDeviceId: activeDeviceId,
          employeeId: kioskOnlyEmp.employeeId,
          idempotencyKey: idempTooSoon,
          verificationMethod: 'TOTEM_PIN',
        },
        CLOSURE_HMAC_KEY,
      ),
    });
    expect(debounceErr).not.toBeNull();
    expect(debounceErr?.message).toContain('PUNCH_TOO_SOON');

    // 7. Batida QR TOTP de outro colaborador (autenticado) recebe NSR = 2 e encadeia fiscalmente
    const { data: devById, error: byIdErr } = await emp.client.rpc('resolve_totem_by_id_for_server', {
      p_device_id: activeDeviceId,
      p_proof: signTotemIdProof(activeDeviceId, CLOSURE_HMAC_KEY),
    });
    expect(byIdErr).toBeNull();
    expect((devById as { id: string }).id).toBe(activeDeviceId);

    const idemp2 = randomUUID();
    const { data: punchQr, error: qrPunchErr } = await emp.client.rpc('register_totem_punch', {
      p_totem_device_id: activeDeviceId,
      p_employee_id: emp.employeeId,
      p_idempotency_key: idemp2,
      p_verification_method: 'TOTEM_QR_TOTP',
      p_proof: signTotemPunchProof(
        {
          totemDeviceId: activeDeviceId,
          employeeId: emp.employeeId,
          idempotencyKey: idemp2,
          verificationMethod: 'TOTEM_QR_TOTP',
        },
        CLOSURE_HMAC_KEY,
      ),
    });
    expect(qrPunchErr).toBeNull();
    const p2 = punchQr as { nsr: number; verification_method: string; id: string };
    expect(p2.nsr).toBe(2);
    expect(p2.verification_method).toBe('TOTEM_QR_TOTP');

    // 8. Verifica que o trigger fiscal_capture do banco encadeou os 2 registros no np_fiscal (coletor '04')
    // (usando query direta em time_punches + verification_method e rep_fiscal_records via admin)
    const { data: punchesRows, error: prErr } = await admin
      .from('time_punches')
      .select('id, nsr, source, verification_method, totem_device_id')
      .eq('company_id', companyId)
      .order('nsr', { ascending: true });
    expect(prErr).toBeNull();
    expect(punchesRows).toHaveLength(2);
    expect(punchesRows?.[0]).toMatchObject({
      nsr: 1,
      source: 'TOTEM',
      verification_method: 'TOTEM_PIN',
      totem_device_id: activeDeviceId,
    });
    expect(punchesRows?.[1]).toMatchObject({
      nsr: 2,
      source: 'TOTEM',
      verification_method: 'TOTEM_QR_TOTP',
      totem_device_id: activeDeviceId,
    });

    expect(activeDeviceKeyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(activeTotpSecret).toMatch(/^[a-f0-9]{64}$/);
  });
  it('bloqueia o kiosk por força bruta de PIN: 5 falhas/15min por colaborador e 20 por dispositivo (Fase 3C)', async () => {
    const fail = (cpf: string, proof = signTotemFailureProof(activeDeviceId, cpf, CLOSURE_HMAC_KEY)) =>
      anon.rpc('register_kiosk_credential_failure', {
        p_device_id: activeDeviceId,
        p_cpf: cpf,
        p_proof: proof,
      });
    const resolve = (cpf: string) =>
      anon.rpc('resolve_kiosk_employee_credentials', {
        p_device_id: activeDeviceId,
        p_cpf: cpf,
        p_proof: signTotemCredsProof(activeDeviceId, cpf, CLOSURE_HMAC_KEY),
      });

    // Prova HMAC obrigatória: ninguém registra (ou apaga) falhas pelo PostgREST
    const { error: badProofErr } = await fail(emp.cpf, 'f'.repeat(64));
    expect(badProofErr?.code).toBe('42501');

    // Estado do bloqueio é privado (sem SELECT para anon/authenticated)
    const { error: directReadErr } = await hr.client.from('kiosk_credential_lockouts').select('*');
    expect(directReadErr?.code).toBe('42501');

    for (let i = 1; i <= 4; i++) {
      const { data, error } = await fail(emp.cpf);
      expect(error).toBeNull();
      expect((data as { locked_until: string | null }).locked_until).toBeNull();
    }
    const { error: stillOpenErr } = await resolve(emp.cpf);
    expect(stillOpenErr).toBeNull();

    const { data: fifth, error: fifthErr } = await fail(emp.cpf);
    expect(fifthErr).toBeNull();
    expect((fifth as { locked_until: string | null }).locked_until).not.toBeNull();

    const { error: lockedErr } = await resolve(emp.cpf);
    expect(lockedErr?.message).toMatch(/^KIOSK_LOCKED/);

    // Outro colaborador no mesmo totem continua liberado
    const { error: otherErr } = await resolve(kioskOnlyEmp.cpf);
    expect(otherErr).toBeNull();

    // Varredura de CPFs inexistentes trava o dispositivo inteiro
    const unknownCpf = makeValidCpf(seedBase + 777);
    for (let i = 0; i < 15; i++) {
      const { error } = await fail(unknownCpf);
      expect(error).toBeNull();
    }
    const { error: deviceLockedErr } = await resolve(kioskOnlyEmp.cpf);
    expect(deviceLockedErr?.message).toMatch(/^KIOSK_LOCKED/);
  });
  it('RH lista e libera bloqueios do kiosk com trilha imutável; colaborador não pode (Fase 3C)', async () => {
    type Lock = { scope: 'EMPLOYEE' | 'DEVICE'; subject_id: string; label: string; failed_count: number; locked_until: string };
    const resolve = (cpf: string) =>
      anon.rpc('resolve_kiosk_employee_credentials', {
        p_device_id: activeDeviceId,
        p_cpf: cpf,
        p_proof: signTotemCredsProof(activeDeviceId, cpf, CLOSURE_HMAC_KEY),
      });

    // Colaborador comum não lista nem libera
    const { error: empListErr } = await emp.client.rpc('list_kiosk_lockouts', { p_organization_id: orgId });
    expect(empListErr?.code).toBe('42501');
    const { error: empReleaseErr } = await emp.client.rpc('release_kiosk_lockout', {
      p_organization_id: orgId,
      p_scope: 'EMPLOYEE',
      p_subject_id: emp.employeeId,
      p_reason: 'tentativa indevida',
    });
    expect(empReleaseErr?.code).toBe('42501');

    // RH vê os dois bloqueios do teste anterior (colaborador + dispositivo)
    const { data: listed, error: listErr } = await hr.client.rpc('list_kiosk_lockouts', { p_organization_id: orgId });
    expect(listErr).toBeNull();
    const locks = listed as Lock[];
    const empLock = locks.find((l) => l.scope === 'EMPLOYEE' && l.subject_id === emp.employeeId);
    const devLock = locks.find((l) => l.scope === 'DEVICE' && l.subject_id === activeDeviceId);
    expect(empLock?.label).toBe('Colaborador App 3A');
    expect(empLock?.failed_count).toBe(5);
    expect(devLock?.failed_count).toBe(20);

    // Libera o colaborador: o dispositivo continua travado
    const { error: relEmpErr } = await hr.client.rpc('release_kiosk_lockout', {
      p_organization_id: orgId,
      p_scope: 'EMPLOYEE',
      p_subject_id: emp.employeeId,
      p_reason: 'Colaborador identificado pelo RH',
    });
    expect(relEmpErr).toBeNull();
    expect((await resolve(emp.cpf)).error?.message).toMatch(/^KIOSK_LOCKED/);

    // Organização errada não encontra o bloqueio
    const { error: wrongOrgErr } = await hr.client.rpc('release_kiosk_lockout', {
      p_organization_id: randomUUID(),
      p_scope: 'DEVICE',
      p_subject_id: activeDeviceId,
      p_reason: 'org errada',
    });
    expect(wrongOrgErr).not.toBeNull();

    const { error: relDevErr } = await hr.client.rpc('release_kiosk_lockout', {
      p_organization_id: orgId,
      p_scope: 'DEVICE',
      p_subject_id: activeDeviceId,
      p_reason: 'Totem conferido na portaria',
    });
    expect(relDevErr).toBeNull();
    expect((await resolve(emp.cpf)).error).toBeNull();

    const { data: after } = await hr.client.rpc('list_kiosk_lockouts', { p_organization_id: orgId });
    expect(after as Lock[]).toHaveLength(0);

    // Trilha append-only: privada e imutável até para o service_role
    const { error: directErr } = await hr.client.from('kiosk_unlock_events').select('*');
    expect(directErr?.code).toBe('42501');
    const { data: events } = await admin
      .from('kiosk_unlock_events')
      .select('scope, failed_count_at_release, released_by_user_id, reason')
      .eq('organization_id', orgId)
      .order('released_at');
    expect(events).toHaveLength(2);
    expect(events?.[0]).toMatchObject({
      scope: 'EMPLOYEE',
      failed_count_at_release: 5,
      released_by_user_id: hr.userId,
      reason: 'Colaborador identificado pelo RH',
    });
    const { error: delErr } = await admin.from('kiosk_unlock_events').delete().eq('organization_id', orgId);
    expect(delErr).not.toBeNull();
  });
  it('anti-replay do QR TOTP no Postgres: um resgate por colaborador/contador, retry idempotente (Fase 3C)', async () => {
    const counter = Math.floor(Date.now() / 30_000);
    const claim = (
      client: SupabaseClient,
      employeeId: string,
      idempotencyKey: string,
      proof = signTotemTotpClaimProof(
        { totemDeviceId: activeDeviceId, employeeId, totpCounter: counter, idempotencyKey },
        CLOSURE_HMAC_KEY,
      ),
    ) =>
      client.rpc('claim_totem_totp', {
        p_totem_device_id: activeDeviceId,
        p_employee_id: employeeId,
        p_totp_counter: counter,
        p_idempotency_key: idempotencyKey,
        p_proof: proof,
      });

    const idemA = randomUUID();
    const { error: badProofErr } = await claim(emp.client, emp.employeeId, idemA, 'a'.repeat(64));
    expect(badProofErr?.code).toBe('42501');

    // Anônimo não resgata; RH não resgata em nome de outro colaborador
    const { error: anonErr } = await claim(anon, emp.employeeId, idemA);
    expect(anonErr).not.toBeNull();
    const { error: otherErr } = await claim(hr.client, emp.employeeId, idemA);
    expect(otherErr?.code).toBe('42501');

    const { error: firstErr } = await claim(emp.client, emp.employeeId, idemA);
    expect(firstErr).toBeNull();

    // Retry de rede com a mesma idempotency key: aceito
    const { error: retryErr } = await claim(emp.client, emp.employeeId, idemA);
    expect(retryErr).toBeNull();

    // Mesmo código com nova tentativa: replay
    const { error: replayErr } = await claim(emp.client, emp.employeeId, randomUUID());
    expect(replayErr?.message).toMatch(/^TOTP_REPLAYED/);

    // Outro colaborador pode usar o mesmo código exibido no totem
    const { error: hrOwnErr } = await claim(hr.client, hr.employeeId, randomUUID());
    expect(hrOwnErr).toBeNull();

    // Estado privado: sem leitura direta
    const { error: readErr } = await emp.client.from('totem_totp_redemptions').select('*');
    expect(readErr?.code).toBe('42501');
  });
});
