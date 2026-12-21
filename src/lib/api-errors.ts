/**
 * A04-01: respostas de erro públicas e padronizadas para as rotas de API.
 * Puro e sem dependências: a rota registra o erro original (mascarado) no log e devolve
 * apenas o que este módulo classificar. A mensagem crua do banco/driver nunca vai ao corpo.
 */

export const GENERIC_MESSAGE = 'Não foi possível concluir a operação.';
const UNLISTED_CODE_MESSAGE = 'Operação recusada pelo servidor.';

export interface PublicError {
  status: number;
  message: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  requestId?: string;
}

export interface ClassifiedApiError {
  status: number;
  body: ApiErrorBody;
}

export type ApiErrorOverrides = Partial<Record<string, Partial<PublicError>>>;

/** Códigos de domínio levantados pelo banco (`RAISE EXCEPTION 'CÓDIGO: detalhe'`). */
export const API_ERROR_CATALOG: Readonly<Record<string, PublicError>> = {
  // Sessão e permissão
  UNAUTHORIZED: { status: 401, message: 'Sessão inválida. Entre novamente.' },
  // A02-06: conta bloqueada, excluída ou sessão encerrada (trava db_pre_request do PostgREST).
  SESSION_REVOKED: { status: 401, message: 'Sua sessão foi encerrada. Entre novamente.' },
  // A10-02: banco restaurado ainda sem reconciliação de acessos (quarentena no db_pre_request).
  RESTORE_QUARANTINE: { status: 503, message: 'Sistema em manutenção. Tente novamente em alguns minutos.' },
  FORBIDDEN: { status: 403, message: 'Sem permissão para esta operação.' },
  MEMBERSHIP_REVOKED: { status: 403, message: 'Seu acesso a esta organização foi suspenso.' },
  ORGANIZATION_INACTIVE: { status: 403, message: 'Organização inativa.' },
  SELF_APPROVAL_FORBIDDEN: { status: 403, message: 'Você não pode decidir a sua própria solicitação.' },
  EMPLOYEE_INACTIVE: { status: 403, message: 'Colaborador inativo ou sem perfil ativo.' },
  AMBIGUOUS_EMPLOYMENT: {
    status: 409,
    message: 'Múltiplos vínculos ativos encontrados. Selecione a organização antes de continuar.',
  },
  // Registros inexistentes
  EMPLOYEE_NOT_FOUND: { status: 404, message: 'Colaborador não encontrado.' },
  COMPANY_NOT_FOUND: { status: 404, message: 'Empresa não encontrada.' },
  TOTEM_NOT_FOUND: { status: 404, message: 'Dispositivo de totem não encontrado.' },
  LOCKOUT_NOT_FOUND: { status: 404, message: 'Bloqueio não encontrado.' },
  BRANCH_NOT_FOUND: { status: 404, message: 'Filial não encontrada.' },
  ADJUSTMENT_NOT_FOUND: { status: 404, message: 'Solicitação de ajuste não encontrada.' },
  VACATION_NOT_FOUND: { status: 404, message: 'Solicitação de férias não encontrada.' },
  TIMESHEET_NOT_FOUND: { status: 404, message: 'Espelho de ponto não encontrado.' },
  NOTICE_NOT_FOUND: { status: 404, message: 'Comunicado não encontrado.' },
  // Competência e fechamento
  PERIOD_CLOSED: { status: 409, message: 'Competência fechada: o registro não pode ser alterado.' },
  PERIOD_OPEN: { status: 409, message: 'A competência ainda não terminou. Aguarde o fim da janela de jornada.' },
  PUNCH_OUTSIDE_EMPLOYMENT: {
    status: 409,
    message: 'Há batidas fora do período do contrato. Desconsidere-as por ajuste antes de fechar.',
  },
  SCHEDULE_REFERENCE_HOURS_REQUIRED: {
    status: 422,
    message: 'Informe entrada e saída da escala (horário de referência exigido no AEJ).',
  },
  LATER_PERIOD_CLOSED: { status: 409, message: 'Já existe uma competência posterior fechada.' },
  STALE_CLOSURE: { status: 409, message: 'Os dados mudaram durante o fechamento. Recalcule a competência.' },
  PENDING_ADJUSTMENTS_EXIST: { status: 409, message: 'Há ajustes pendentes de decisão nesta competência.' },
  PENDING_VACATIONS_EXIST: { status: 409, message: 'Há férias pendentes de decisão nesta competência.' },
  INVALID_CLOSURE_PROOF: { status: 422, message: 'Falha de integridade no fechamento. Recalcule a competência.' },
  INVALID_MONTH: { status: 422, message: 'Competência inválida.' },
  ALREADY_SIGNED: { status: 409, message: 'Este espelho já foi assinado.' },
  // Revisões
  ALREADY_REVIEWED: { status: 409, message: 'Esta solicitação já foi decidida.' },
  REVIEW_NOTE_REQUIRED: { status: 422, message: 'Informe uma justificativa com pelo menos 5 caracteres.' },
  INVALID_DECISION: { status: 422, message: 'Decisão inválida.' },
  ADJUSTMENT_IMMUTABLE: { status: 409, message: 'Esta solicitação de ajuste não pode mais ser alterada.' },
  VACATION_IMMUTABLE: { status: 409, message: 'Esta solicitação de férias não pode mais ser alterada.' },
  INVALID_TARGET_PUNCH: { status: 422, message: 'Batida de referência inválida.' },
  INVALID_REASON: { status: 422, message: 'Motivo inválido.' },
  // Férias
  VACATION_OVERLAP: { status: 409, message: 'As datas se sobrepõem a outra solicitação de férias.' },
  VACATION_MIN_5_DAYS: { status: 422, message: 'Cada período de férias deve ter no mínimo 5 dias (CLT art. 134 §1º).' },
  VACATION_MAX_3_SPLITS: { status: 422, message: 'Limite de 3 períodos de férias por período aquisitivo.' },
  VACATION_INSUFFICIENT_BALANCE: { status: 422, message: 'Saldo de férias insuficiente no período aquisitivo.' },
  VACATION_SPLIT_RULE_VIOLATION: {
    status: 422,
    message: 'Fracionamento inválido: um período deve ter ao menos 14 dias e nenhum menos de 5 (CLT art. 134 §1º).',
  },
  VACATION_START_BEFORE_REST_FORBIDDEN: {
    status: 422,
    message: 'As férias não podem começar nos 2 dias que antecedem folga ou feriado (CLT art. 134 §3º).',
  },
  ABONO_EXCEEDS_ONE_THIRD: { status: 422, message: 'O abono pecuniário não pode passar de 1/3 dos dias (CLT art. 143).' },
  INVALID_ENTITLED_DAYS: { status: 422, message: 'Dias de direito inválidos (CLT art. 130).' },
  INVALID_DATES: { status: 422, message: 'Datas inválidas.' },
  // Sobreaviso
  ON_CALL_OVERLAP: { status: 409, message: 'O sobreaviso se sobrepõe a outra escala agendada.' },
  ON_CALL_OVERLAPS_WORK_SHIFT: { status: 422, message: 'O sobreaviso não pode coincidir com a jornada de trabalho.' },
  // Marcação
  PUNCH_TOO_SOON: { status: 429, message: 'Aguarde pelo menos 60 segundos entre batidas consecutivas.' },
  LOCATION_REQUIRED: {
    status: 422,
    message: 'Localização obrigatória pela política da filial. Ative o GPS para registrar o ponto.',
  },
  OUT_OF_GEOFENCE: { status: 422, message: 'Fora da cerca eletrônica permitida.' },
  LOCATION_NOT_VERIFIED: {
    status: 422,
    message: 'Não foi possível comprovar o local da batida pelos métodos aceitos pela filial.',
  },
  FUTURE_PUNCH_NOT_ALLOWED: { status: 422, message: 'Não é permitido registrar marcação no futuro.' },
  INVALID_PUNCH_TYPE: { status: 422, message: 'Tipo de marcação inválido.' },
  BRANCH_GEOFENCE_NOT_CONFIGURED: { status: 422, message: 'A cerca eletrônica da filial não está configurada.' },
  BRANCH_GEOFENCE_REQUIRED_BY_EMPLOYEE_OVERRIDE: {
    status: 422,
    message: 'Há colaboradores que exigem cerca eletrônica nesta filial.',
  },
  BRANCH_COMPANY_MISMATCH: { status: 422, message: 'A filial não pertence à empresa informada.' },
  INVALID_HOLIDAY_BRANCH: { status: 422, message: 'Filial do feriado inválida.' },
  // Convites
  CPF_MISMATCH: { status: 403, message: 'CPF não confere com o cadastro do convite.' },
  INVITATION_INVALID: { status: 404, message: 'Convite não encontrado.' },
  INVALID_INVITATION: { status: 404, message: 'Convite não encontrado.' },
  INVITATION_REVOKED: { status: 410, message: 'Este convite foi revogado pelo RH.' },
  INVITATION_EXPIRED: { status: 410, message: 'Este convite expirou. Solicite um novo ao RH.' },
  INVITATION_ALREADY_CLAIMED: { status: 409, message: 'Este convite já foi utilizado.' },
  EMPLOYEE_ALREADY_LINKED: { status: 409, message: 'Este colaborador já possui conta vinculada.' },
  USER_ALREADY_LINKED_IN_COMPANY: {
    status: 409,
    message: 'Sua conta já está vinculada a outro cadastro nesta empresa.',
  },
  INVALID_EXPIRY: { status: 422, message: 'Validade do convite inválida.' },
  // Mural
  NOTICE_OUT_OF_SCOPE: { status: 403, message: 'Este comunicado não se aplica a você.' },
  NOTICE_NOT_AVAILABLE: { status: 409, message: 'Este comunicado não está mais disponível.' },
  INVALID_PRIORITY: { status: 422, message: 'Prioridade inválida.' },
  INVALID_SCOPE: { status: 422, message: 'Público do comunicado inválido.' },
  // LGPD
  BIOMETRIC_CONSENT_REQUIRED: {
    status: 422,
    message: 'Consentimento LGPD ativo é obrigatório antes de cadastrar biometria facial.',
  },
  CONSENT_ALREADY_REVOKED: { status: 409, message: 'O consentimento já foi revogado.' },
  // Genéricos de entrada
  INVALID_INPUT: { status: 422, message: 'Dados inválidos.' },
};

const CODE_PREFIX = /^([A-Z][A-Z0-9_]{2,63}):/;
const BARE_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;

const PG_ERRORS: Readonly<Record<string, ApiErrorBody & { status: number }>> = {
  '23505': { status: 409, code: 'DUPLICATE', message: 'Registro duplicado.' },
  '23503': { status: 422, code: 'INVALID_DATA', message: 'Dados inválidos.' },
  '23514': { status: 422, code: 'INVALID_DATA', message: 'Dados inválidos.' },
  '23502': { status: 422, code: 'INVALID_DATA', message: 'Dados inválidos.' },
  '42501': { status: 403, code: 'FORBIDDEN', message: 'Sem permissão.' },
};

function field(error: unknown, key: 'message' | 'code'): string | null {
  if (error === null || typeof error !== 'object') return null;
  const value = (error as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

/** Código de domínio no início da mensagem (`CÓDIGO: ...`), ou null. */
export function domainErrorCode(error: unknown): string | null {
  const message = field(error, 'message');
  if (!message) return null;
  const prefixed = CODE_PREFIX.exec(message)?.[1];
  if (prefixed) return prefixed;
  // A03-03: RAISE só com o código (sem ": detalhe") vale apenas para códigos catalogados.
  const bare = message.trim();
  return BARE_CODE.test(bare) && Object.hasOwn(API_ERROR_CATALOG, bare) ? bare : null;
}

export function classifyApiError(
  error: unknown,
  overrides?: ApiErrorOverrides,
  requestId?: string,
): ClassifiedApiError {
  const code = domainErrorCode(error);
  if (code) {
    const base = API_ERROR_CATALOG[code];
    const override = overrides?.[code];
    if (base || override) {
      return {
        status: override?.status ?? base?.status ?? 422,
        body: { code, message: override?.message ?? base?.message ?? UNLISTED_CODE_MESSAGE },
      };
    }
    return { status: 422, body: { code, message: UNLISTED_CODE_MESSAGE } };
  }

  const pgCode = field(error, 'code');
  if (pgCode) {
    const known = PG_ERRORS[pgCode] ?? (pgCode.startsWith('22') ? PG_ERRORS['23514'] : undefined);
    if (known) {
      const { status, ...body } = known;
      const override = overrides?.[body.code];
      return {
        status: override?.status ?? status,
        body: { code: body.code, message: override?.message ?? body.message },
      };
    }
  }

  return {
    status: 500,
    body: { code: 'INTERNAL_ERROR', message: GENERIC_MESSAGE, ...(requestId ? { requestId } : {}) },
  };
}
