import 'server-only';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/infrastructure/supabase/database.types';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import {
  BIOMETRIC_MATCH_THRESHOLD,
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
  buildTotemQrPayload,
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
  type TotemVerificationMethod,
  type TotpStepSeconds,
  verifyTotpCode,
} from '@/domain/totem/totp';

type ServerSupabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export class TotemServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// Protecao leve contra reuso do mesmo codigo TOTP em janelas distintas de idempotencyKey
const usedTotpBuckets = new Map<string, { idempotencyKey: string; expiresAt: number }>();

function checkAndRememberTotpBucket(
  bucketKey: string,
  idempotencyKey: string,
  nowMs: number,
): void {
  // Limpa entradas expiradas
  if (usedTotpBuckets.size > 500) {
    for (const [k, v] of usedTotpBuckets) {
      if (v.expiresAt <= nowMs) usedTotpBuckets.delete(k);
    }
  }
  const existing = usedTotpBuckets.get(bucketKey);
  if (existing && existing.expiresAt > nowMs && existing.idempotencyKey !== idempotencyKey) {
    throw new TotemServiceError(
      'TOTP_REPLAYED',
      'Este código QR já foi utilizado. Aguarde a rotação do próximo código no Totem.',
      409,
    );
  }
  usedTotpBuckets.set(bucketKey, { idempotencyKey, expiresAt: nowMs + 120_000 });
}

function createSupabaseAnonClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new TotemServiceError(
      'SERVER_CONFIG_ERROR',
      'Configuração Supabase indisponível no servidor.',
      500,
    );
  }
  return createClient<Database>(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getServerKeys(): { hmacKey: string; encryptionKey: string } {
  const hmacKey = process.env.CLOSURE_HMAC_KEY?.trim() ?? '';
  const encryptionKey = process.env.BIOMETRIC_ENCRYPTION_KEY?.trim() ?? '';
  if (!/^[a-f0-9]{64}$/i.test(hmacKey)) {
    throw new TotemServiceError(
      'SERVER_CONFIG_ERROR',
      'Chave de assinatura do servidor (CLOSURE_HMAC_KEY) indisponível.',
      500,
    );
  }
  if (!/^[a-f0-9]{64}$/i.test(encryptionKey)) {
    throw new TotemServiceError(
      'SERVER_CONFIG_ERROR',
      'Chave de criptografia biométrica (BIOMETRIC_ENCRYPTION_KEY) indisponível.',
      500,
    );
  }
  return { hmacKey, encryptionKey };
}

function mapRpcError(message: string): TotemServiceError {
  const code = message.split(':')[0]?.trim() ?? 'TOTEM_ERROR';
  if (code === 'UNAUTHORIZED') {
    return new TotemServiceError(code, 'Sessão não autenticada.', 401);
  }
  if (code === 'FORBIDDEN' || code === 'INVALID_TOTEM_PROOF') {
    return new TotemServiceError(code, 'Acesso negado para esta operação.', 403);
  }
  if (code === 'LOCKOUT_NOT_FOUND') {
    return new TotemServiceError(code, 'Bloqueio já expirado ou liberado.', 404);
  }
  if (code === 'KIOSK_LOCKED') {
    return kioskLockedError();
  }
  if (code === 'PUNCH_TOO_SOON') {
    return new TotemServiceError(
      code,
      'Aguarde pelo menos 60 segundos entre batidas consecutivas.',
      429,
    );
  }
  if (code === 'BIOMETRIC_CONSENT_REQUIRED') {
    return new TotemServiceError(
      code,
      'Consentimento LGPD ativo é obrigatório antes de cadastrar biometria facial.',
      422,
    );
  }
  if (code === 'TOTEM_NOT_FOUND' || code === 'TOTEM_INACTIVE' || code === 'BRANCH_NOT_FOUND') {
    return new TotemServiceError(code, 'Dispositivo Totem ou filial inativa/não encontrada.', 404);
  }
  if (code === 'EMPLOYEE_INACTIVE' || code === 'EMPLOYEE_NOT_FOUND') {
    return new TotemServiceError(
      code,
      'Colaborador inativo ou não encontrado na empresa deste Totem.',
      403,
    );
  }
  return new TotemServiceError(code, message, 400);
}

export interface TotemDeviceSummary {
  id: string;
  name: string;
  branchId: string;
  branchName: string;
  companyName: string;
  totpStepSeconds: number;
  active: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface EmployeeLgpdOverview {
  employeeId: string;
  fullName: string;
  cpf: string;
  hasLoginAccount: boolean;
  branchName: string;
  consentStatus: 'GRANTED' | 'REVOKED' | 'NONE';
  grantedAt: string | null;
  revokedAt: string | null;
  termVersion: string | null;
}

export interface TotensPanelData {
  devices: TotemDeviceSummary[];
  branches: Array<{ id: string; name: string; companyName: string }>;
  employeesLgpd: EmployeeLgpdOverview[];
}

export async function getTotensPanelData(organizationId: string): Promise<TotensPanelData> {
  const supabase = await createSupabaseServerClient();

  const [devicesRes, branchesRes, employeesRes, consentsRes] = await Promise.all([
    supabase
      .from('totem_devices')
      .select(
        'id, name, branch_id, company_id, totp_step_seconds, active, last_seen_at, created_at, branches(name, companies(legal_name, trade_name))',
      )
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false }),
    supabase
      .from('branches')
      .select('id, name, companies(legal_name, trade_name)')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('name', { ascending: true }),
    supabase
      .from('employees')
      .select('id, full_name, cpf, user_id, branches(name)')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('full_name', { ascending: true }),
    supabase
      .from('biometric_consents')
      .select('employee_id, status, granted_at, revoked_at, term_version')
      .eq('organization_id', organizationId)
      .order('granted_at', { ascending: false }),
  ]);

  const devices: TotemDeviceSummary[] = (devicesRes.data ?? []).map((row) => {
    const branch = Array.isArray(row.branches) ? row.branches[0] : row.branches;
    const company = branch
      ? Array.isArray(branch.companies)
        ? branch.companies[0]
        : branch.companies
      : null;
    return {
      id: row.id,
      name: row.name,
      branchId: row.branch_id,
      branchName: branch?.name ?? 'Filial',
      companyName: company?.trade_name || company?.legal_name || 'Empresa',
      totpStepSeconds: row.totp_step_seconds,
      active: row.active,
      lastSeenAt: row.last_seen_at,
      createdAt: row.created_at,
    };
  });

  const branches = (branchesRes.data ?? []).map((b) => {
    const company = Array.isArray(b.companies) ? b.companies[0] : b.companies;
    return {
      id: b.id,
      name: b.name,
      companyName: company?.trade_name || company?.legal_name || 'Empresa',
    };
  });

  // Mantem o consentimento mais recente por colaborador
  const latestConsentByEmp = new Map<
    string,
    { status: 'GRANTED' | 'REVOKED'; grantedAt: string; revokedAt: string | null; termVersion: string }
  >();
  for (const c of consentsRes.data ?? []) {
    if (!latestConsentByEmp.has(c.employee_id)) {
      latestConsentByEmp.set(c.employee_id, {
        status: c.status as 'GRANTED' | 'REVOKED',
        grantedAt: c.granted_at,
        revokedAt: c.revoked_at,
        termVersion: c.term_version,
      });
    }
  }

  const employeesLgpd: EmployeeLgpdOverview[] = (employeesRes.data ?? []).map((e) => {
    const branch = Array.isArray(e.branches) ? e.branches[0] : e.branches;
    const consent = latestConsentByEmp.get(e.id);
    return {
      employeeId: e.id,
      fullName: e.full_name,
      cpf: e.cpf.trim(),
      hasLoginAccount: Boolean(e.user_id),
      branchName: branch?.name ?? 'Filial',
      consentStatus: consent?.status ?? 'NONE',
      grantedAt: consent?.grantedAt ?? null,
      revokedAt: consent?.revokedAt ?? null,
      termVersion: consent?.termVersion ?? null,
    };
  });

  return { devices, branches, employeesLgpd };
}

export interface SelfTotemLgpdContext {
  employeeId: string;
  consentStatus: 'GRANTED' | 'REVOKED' | 'NONE';
  grantedAt: string | null;
  revokedAt: string | null;
  termVersion: string;
  termText: string;
}

export async function getSelfTotemLgpdContext(
  organizationId: string,
  employeeId: string,
): Promise<SelfTotemLgpdContext> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('biometric_consents')
    .select('status, granted_at, revoked_at, term_version')
    .eq('organization_id', organizationId)
    .eq('employee_id', employeeId)
    .order('granted_at', { ascending: false })
    .limit(1);

  const latest = data?.[0];
  return {
    employeeId,
    consentStatus: (latest?.status as 'GRANTED' | 'REVOKED' | undefined) ?? 'NONE',
    grantedAt: latest?.granted_at ?? null,
    revokedAt: latest?.revoked_at ?? null,
    termVersion: CURRENT_BIOMETRIC_TERM_VERSION,
    termText: CURRENT_BIOMETRIC_TERM_TEXT,
  };
}

export async function createTotemDeviceForOrg(
  supabase: ServerSupabase,
  input: { branchId: string; name: string; totpStepSeconds: TotpStepSeconds },
) {
  const { encryptionKey } = getServerKeys();
  const deviceKey = generateTotemDeviceKey();
  const deviceKeyHash = hashTotemDeviceKey(deviceKey);
  const totpSecret = generateTotpSecret();
  const encryptedSecret = encryptTextAes256Gcm(totpSecret, encryptionKey);

  const { data, error } = await supabase.rpc('create_totem_device', {
    p_branch_id: input.branchId,
    p_name: input.name,
    p_device_key_hash: deviceKeyHash,
    p_totp_secret_encrypted: encryptedSecret,
    p_totp_step_seconds: input.totpStepSeconds,
  });

  if (error) {
    throw mapRpcError(error.message);
  }

  return {
    device: data as {
      id: string;
      branch_id: string;
      branch_name: string;
      name: string;
      totp_step_seconds: number;
    },
    deviceKey,
  };
}

export async function revokeTotemDeviceForOrg(supabase: ServerSupabase, deviceId: string) {
  const { data, error } = await supabase.rpc('revoke_totem_device', {
    p_device_id: deviceId,
  });
  if (error) {
    throw mapRpcError(error.message);
  }
  return data;
}

export interface LiveTotemQrPayload {
  deviceId: string;
  deviceName: string;
  branchName: string;
  branchTimezone: string;
  companyLegalName: string;
  companyCnpj: string;
  code: string;
  qrPayload: string;
  stepSeconds: TotpStepSeconds;
  expiresInSeconds: number;
  serverTimeUtc: string;
}

export interface KioskLockoutItem {
  scope: 'EMPLOYEE' | 'DEVICE';
  subjectId: string;
  label: string;
  detail: string | null;
  failedCount: number;
  lockedUntil: string;
}

// Bloqueios ativos do kiosk (anti força bruta). A RPC exige owner/admin/hr;
// para outros papeis (ou falha) devolve lista vazia, pois e usado tambem no alerta do /painel.
export async function listKioskLockoutsForOrg(organizationId: string): Promise<KioskLockoutItem[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc('list_kiosk_lockouts', {
    p_organization_id: organizationId,
  });
  if (error || !Array.isArray(data)) return [];
  return (data as Array<{
    scope: 'EMPLOYEE' | 'DEVICE';
    subject_id: string;
    label: string;
    detail: string | null;
    failed_count: number;
    locked_until: string;
  }>).map((row) => ({
    scope: row.scope,
    subjectId: row.subject_id,
    label: row.label,
    detail: row.detail,
    failedCount: row.failed_count,
    lockedUntil: row.locked_until,
  }));
}

export async function releaseKioskLockoutForOrg(
  supabase: ServerSupabase,
  input: { organizationId: string; scope: 'EMPLOYEE' | 'DEVICE'; subjectId: string; reason: string },
) {
  const { data, error } = await supabase.rpc('release_kiosk_lockout', {
    p_organization_id: input.organizationId,
    p_scope: input.scope,
    p_subject_id: input.subjectId,
    p_reason: input.reason,
  });
  if (error) {
    throw mapRpcError(error.message);
  }
  return data;
}

export async function getLiveTotemQr(rawDeviceKey: string): Promise<LiveTotemQrPayload> {
  const { hmacKey, encryptionKey } = getServerKeys();
  const deviceKeyHash = hashTotemDeviceKey(rawDeviceKey);
  const proof = signTotemDeviceProof(deviceKeyHash, hmacKey);
  const anon = createSupabaseAnonClient();

  const { data, error } = await anon.rpc('resolve_totem_device_for_server', {
    p_device_key_hash: deviceKeyHash,
    p_proof: proof,
  });

  if (error) {
    throw mapRpcError(error.message);
  }
  if (!data) {
    throw new TotemServiceError(
      'TOTEM_UNAUTHORIZED',
      'Chave do Totem inválida ou dispositivo revogado.',
      401,
    );
  }

  const dev = data as {
    id: string;
    name: string;
    branch_name: string;
    branch_timezone: string;
    company_legal_name: string;
    company_cnpj: string;
    totp_secret_encrypted: string;
    totp_step_seconds: TotpStepSeconds;
  };

  const secret = decryptTextAes256Gcm(dev.totp_secret_encrypted, encryptionKey);
  const nowMs = Date.now();
  const totp = generateTotpCode(secret, nowMs, dev.totp_step_seconds);

  return {
    deviceId: dev.id,
    deviceName: dev.name,
    branchName: dev.branch_name,
    branchTimezone: dev.branch_timezone,
    companyLegalName: dev.company_legal_name,
    companyCnpj: dev.company_cnpj,
    code: totp.code,
    qrPayload: buildTotemQrPayload(dev.id, totp.code),
    stepSeconds: dev.totp_step_seconds,
    expiresInSeconds: totp.expiresInSeconds,
    serverTimeUtc: new Date(nowMs).toISOString(),
  };
}

export async function registerPunchViaTotemQr(
  supabase: ServerSupabase,
  input: {
    organizationId: string;
    userId: string;
    deviceId: string;
    totpCode: string;
    idempotencyKey: string;
    punchType?: 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT' | null;
  },
) {
  const { hmacKey, encryptionKey } = getServerKeys();

  // Identifica o colaborador ativo do usuario autenticado na organizacao ativa
  const { data: emp, error: empErr } = await supabase
    .from('employees')
    .select('id, company_id, organization_id')
    .eq('organization_id', input.organizationId)
    .eq('user_id', input.userId)
    .eq('active', true)
    .maybeSingle();

  if (empErr || !emp) {
    throw new TotemServiceError(
      'EMPLOYEE_INACTIVE',
      'Nenhum vínculo ativo de colaborador encontrado para sua conta nesta organização.',
      403,
    );
  }

  const { data: devRaw, error: devErr } = await supabase.rpc('resolve_totem_by_id_for_server', {
    p_device_id: input.deviceId,
    p_proof: signTotemIdProof(input.deviceId, hmacKey),
  });

  if (devErr) {
    throw mapRpcError(devErr.message);
  }
  if (!devRaw) {
    throw new TotemServiceError('TOTEM_INACTIVE', 'Totem não encontrado ou revogado.', 404);
  }

  const dev = devRaw as {
    id: string;
    organization_id: string;
    company_id: string;
    totp_secret_encrypted: string;
    totp_step_seconds: TotpStepSeconds;
  };

  if (dev.organization_id !== emp.organization_id || dev.company_id !== emp.company_id) {
    throw new TotemServiceError(
      'TOTEM_COMPANY_MISMATCH',
      'Este Totem pertence a outra empresa/organização.',
      403,
    );
  }

  const secret = decryptTextAes256Gcm(dev.totp_secret_encrypted, encryptionKey);
  const nowMs = Date.now();
  const verification = verifyTotpCode(secret, input.totpCode, nowMs, dev.totp_step_seconds, 1);

  if (!verification.valid || verification.matchedCounter === null) {
    throw new TotemServiceError(
      'INVALID_TOTP_CODE',
      'Código QR/TOTP inválido ou expirado. Leia o código atualizado na tela do Totem.',
      422,
    );
  }

  checkAndRememberTotpBucket(
    `${dev.id}:${emp.id}:${verification.matchedCounter}`,
    input.idempotencyKey,
    nowMs,
  );

  const proof = signTotemPunchProof(
    {
      totemDeviceId: dev.id,
      employeeId: emp.id,
      idempotencyKey: input.idempotencyKey,
      verificationMethod: 'TOTEM_QR_TOTP',
    },
    hmacKey,
  );

  const { data: receipt, error: punchErr } = await supabase.rpc('register_totem_punch', {
    p_totem_device_id: dev.id,
    p_employee_id: emp.id,
    p_idempotency_key: input.idempotencyKey,
    p_verification_method: 'TOTEM_QR_TOTP',
    p_proof: proof,
    p_punch_type: input.punchType ?? undefined,
  });

  if (punchErr) {
    throw mapRpcError(punchErr.message);
  }

  return receipt;
}

// Registra a falha no Postgres (bloqueio progressivo compartilhado entre instancias)
// e devolve o erro a ser exibido. Falha ao registrar nao pode liberar a tentativa.
async function recordKioskFailure(
  anon: ReturnType<typeof createSupabaseAnonClient>,
  deviceId: string,
  cpf: string,
  hmacKey: string,
  fallback: TotemServiceError,
): Promise<TotemServiceError> {
  const { data, error } = await anon.rpc('register_kiosk_credential_failure', {
    p_device_id: deviceId,
    p_cpf: cpf,
    p_proof: signTotemFailureProof(deviceId, cpf, hmacKey),
  });
  if (error) {
    return mapRpcError(error.message);
  }
  const lockedUntil = (data as { locked_until: string | null } | null)?.locked_until ?? null;
  return lockedUntil ? kioskLockedError() : fallback;
}

function kioskLockedError(): TotemServiceError {
  return new TotemServiceError(
    'KIOSK_LOCKED',
    'Muitas tentativas inválidas. Registro por PIN/biometria bloqueado por 15 minutos; procure o RH ou use o QR Code no app.',
    429,
  );
}

export async function registerKioskPunch(input: {
  rawDeviceKey: string;
  cpf: string;
  pin?: string;
  embedding?: number[];
  idempotencyKey: string;
  punchType?: 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT' | null;
}) {
  const { hmacKey, encryptionKey } = getServerKeys();
  const anon = createSupabaseAnonClient();
  const deviceKeyHash = hashTotemDeviceKey(input.rawDeviceKey);

  const { data: devRaw, error: devErr } = await anon.rpc('resolve_totem_device_for_server', {
    p_device_key_hash: deviceKeyHash,
    p_proof: signTotemDeviceProof(deviceKeyHash, hmacKey),
  });

  if (devErr) {
    throw mapRpcError(devErr.message);
  }
  if (!devRaw) {
    throw new TotemServiceError(
      'TOTEM_UNAUTHORIZED',
      'Chave do Totem inválida ou dispositivo revogado.',
      401,
    );
  }

  const dev = devRaw as { id: string };
  const cleanCpf = input.cpf.replace(/\D/g, '');
  if (cleanCpf.length !== 11) {
    throw new TotemServiceError('INVALID_CPF', 'Informe um CPF válido de 11 dígitos.', 400);
  }

  const { data: credsRaw, error: credsErr } = await anon.rpc('resolve_kiosk_employee_credentials', {
    p_device_id: dev.id,
    p_cpf: cleanCpf,
    p_proof: signTotemCredsProof(dev.id, cleanCpf, hmacKey),
  });

  if (credsErr) {
    throw mapRpcError(credsErr.message);
  }
  if (!credsRaw) {
    // CPF desconhecido conta para o bloqueio do dispositivo (varredura de CPFs)
    throw await recordKioskFailure(
      anon,
      dev.id,
      cleanCpf,
      hmacKey,
      new TotemServiceError(
        'INVALID_KIOSK_CREDENTIALS',
        'CPF ou credencial inválida para esta unidade.',
        401,
      ),
    );
  }

  const creds = credsRaw as {
    employee_id: string;
    pin_hash: string | null;
    biometric_template: {
      ciphertext: string;
      iv: string;
      auth_tag: string;
      dim: number;
    } | null;
  };

  let method: TotemVerificationMethod;

  if (input.embedding && input.embedding.length > 0) {
    if (!creds.biometric_template) {
      throw new TotemServiceError(
        'BIOMETRIC_NOT_ENROLLED',
        'Biometria não cadastrada ou consentimento LGPD revogado. Utilize PIN de 6 dígitos ou QR Code.',
        422,
      );
    }
    const enrolled = decryptEmbedding(
      {
        ciphertext: creds.biometric_template.ciphertext,
        iv: creds.biometric_template.iv,
        authTag: creds.biometric_template.auth_tag,
        dim: creds.biometric_template.dim,
      },
      encryptionKey,
    );
    let match;
    try {
      match = verifyEmbeddingMatch(input.embedding, enrolled, BIOMETRIC_MATCH_THRESHOLD);
    } catch {
      throw new TotemServiceError('BIOMETRIC_MISMATCH', 'Vetor biométrico incompatível.', 422);
    }
    if (!match.matched) {
      throw await recordKioskFailure(
        anon,
        dev.id,
        cleanCpf,
        hmacKey,
        new TotemServiceError(
          'BIOMETRIC_MISMATCH',
          'Reconhecimento facial não confirmado. Tente novamente ou use CPF + PIN.',
          401,
        ),
      );
    }
    method = 'TOTEM_BIOMETRIC';
  } else if (input.pin) {
    if (!creds.pin_hash || !verifyTotemPin(input.pin, creds.pin_hash)) {
      throw await recordKioskFailure(
        anon,
        dev.id,
        cleanCpf,
        hmacKey,
        new TotemServiceError('INVALID_KIOSK_CREDENTIALS', 'CPF ou PIN de 6 dígitos inválido.', 401),
      );
    }
    method = 'TOTEM_PIN';
  } else {
    throw new TotemServiceError(
      'CREDENTIALS_REQUIRED',
      'Informe o PIN de 6 dígitos ou envie a leitura biométrica.',
      400,
    );
  }

  const proof = signTotemPunchProof(
    {
      totemDeviceId: dev.id,
      employeeId: creds.employee_id,
      idempotencyKey: input.idempotencyKey,
      verificationMethod: method,
    },
    hmacKey,
  );

  const { data: receipt, error: punchErr } = await anon.rpc('register_totem_punch', {
    p_totem_device_id: dev.id,
    p_employee_id: creds.employee_id,
    p_idempotency_key: input.idempotencyKey,
    p_verification_method: method,
    p_proof: proof,
    p_punch_type: input.punchType ?? undefined,
  });

  if (punchErr) {
    throw mapRpcError(punchErr.message);
  }

  return receipt;
}

export async function grantBiometricConsentForUser(
  supabase: ServerSupabase,
  input: {
    organizationId: string;
    employeeId?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
) {
  const termHash = computeBiometricTermHash(CURRENT_BIOMETRIC_TERM_TEXT);
  const { data, error } = await supabase.rpc('grant_biometric_consent', {
    p_term_version: CURRENT_BIOMETRIC_TERM_VERSION,
    p_term_text_hash: termHash,
    p_organization_id: input.organizationId,
    p_employee_id: input.employeeId ?? undefined,
    p_ip_address: input.ipAddress ?? undefined,
    p_user_agent: input.userAgent ?? undefined,
  });
  if (error) {
    throw mapRpcError(error.message);
  }
  return data;
}

export async function revokeBiometricConsentForUser(
  supabase: ServerSupabase,
  input: {
    organizationId: string;
    employeeId?: string | null;
    reason?: string | null;
  },
) {
  const { data, error } = await supabase.rpc('revoke_biometric_consent', {
    p_reason: input.reason ?? undefined,
    p_organization_id: input.organizationId,
    p_employee_id: input.employeeId ?? undefined,
  });
  if (error) {
    throw mapRpcError(error.message);
  }
  return data;
}

export async function enrollBiometricEmbeddingForUser(
  supabase: ServerSupabase,
  input: {
    employeeId: string;
    embedding: number[];
    modelVersion: string;
  },
) {
  const { encryptionKey } = getServerKeys();
  const sealed = encryptEmbedding(input.embedding, encryptionKey);

  const { data, error } = await supabase.rpc('enroll_biometric_template', {
    p_employee_id: input.employeeId,
    p_embedding_ciphertext: sealed.ciphertext,
    p_embedding_iv: sealed.iv,
    p_embedding_auth_tag: sealed.authTag,
    p_embedding_dim: sealed.dim,
    p_model_version: input.modelVersion,
  });
  if (error) {
    throw mapRpcError(error.message);
  }
  return data;
}

export async function setEmployeeTotemPinForUser(
  supabase: ServerSupabase,
  input: {
    organizationId: string;
    employeeId?: string | null;
    pin: string;
  },
) {
  let pinHash: string;
  try {
    pinHash = hashTotemPin(input.pin);
  } catch (err) {
    throw new TotemServiceError(
      'INVALID_PIN',
      err instanceof Error ? err.message : 'PIN de 6 dígitos inválido.',
      400,
    );
  }

  const { data, error } = await supabase.rpc('set_employee_totem_pin', {
    p_pin_hash: pinHash,
    p_organization_id: input.organizationId,
    p_employee_id: input.employeeId ?? undefined,
  });
  if (error) {
    throw mapRpcError(error.message);
  }
  return data;
}
