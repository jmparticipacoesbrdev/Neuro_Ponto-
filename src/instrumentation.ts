/**
 * Fail-fast do ambiente no boot do servidor Node (Next.js instrumentation).
 * Em produção, configuração inválida — incluindo SUPABASE_SERVICE_ROLE_KEY presente
 * no runtime (regra "zero service_role") — impede a subida do processo.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const { getEnvEvaluation } = await import('./infrastructure/config/env');
  const { logger } = await import('./infrastructure/observability/logger');

  const evaluation = getEnvEvaluation();
  for (const warning of evaluation.warnings) {
    logger.warn('env.warning', { variable: warning.variable, problem: warning.problem });
  }
  if (evaluation.ok) {
    logger.info('env.validated', { fiscal: evaluation.env?.fiscal });
    return;
  }

  logger.error('env.invalid', { issues: evaluation.issues });
  if (process.env.NODE_ENV === 'production') {
    process.exit(1);
  }
}
