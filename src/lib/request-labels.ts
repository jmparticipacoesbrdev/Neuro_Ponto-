import type { PillTone } from '@/components/ui';

// Rótulos em português das solicitações do colaborador (ajustes e férias), comuns às telas.

export type RequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  PENDING: 'Em análise',
  APPROVED: 'Aprovada',
  REJECTED: 'Recusada',
  CANCELLED: 'Cancelada',
};

export const REQUEST_STATUS_TONES: Record<RequestStatus, PillTone> = {
  PENDING: 'amber',
  APPROVED: 'green',
  REJECTED: 'rose',
  CANCELLED: 'slate',
};

export const ADJUSTMENT_TYPE_LABELS: Record<'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE', string> = {
  INCLUDE_PUNCH: 'Inclusão de marcação',
  DISREGARD_PUNCH: 'Desconsiderar marcação',
  EXCUSED_ABSENCE: 'Abono / atestado',
};

/** Alertas do cálculo do dia, em português. */
export const FLAG_LABELS: Record<string, string> = {
  INTRAJORNADA_VIOLATION: 'Intervalo menor que o mínimo',
  INTERJORNADA_VIOLATION: 'Descanso entre jornadas insuficiente',
  WORK_ON_REST_DAY: 'Trabalho em dia de descanso',
  EXCESSIVE_PAIR_DURATION: 'Período contínuo longo demais',
  INCOMPLETE_PUNCHES: 'Marcação faltando',
  GEOFENCE_OUT_OF_RANGE: 'Fora da área da filial',
  GEOFENCE_NO_LOCATION: 'Sem localização',
  LOCATION_NOT_VERIFIED: 'Local não comprovado',
  HAS_ADJUSTMENTS: 'Com ajuste aprovado',
  PUNCH_DURING_VACATION: 'Marcação durante férias',
};

/** Âncora da seção de ajustes em /ponto (aceita `?ajusteData=AAAA-MM-DD`). */
export const ADJUSTMENT_ANCHOR = 'solicitar-ajuste';

const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const MONTHS_LONG = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];
export const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** "2026-12-10" → "10/12/2026". */
export function formatShortDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

/** "2026-12-10" → "10 dez". */
export function formatDayMonth(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-');
  const idx = Number(m) - 1;
  return d && MONTHS_SHORT[idx] ? `${Number(d)} ${MONTHS_SHORT[idx]}` : iso;
}

/** Dia da semana de uma data civil "AAAA-MM-DD" (independe de fuso). */
export function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

/** Minutos desde a meia-noite → "HH:MM" (aceita além de 24h, mostrando o horário do relógio). */
export function minuteToClock(minute: number): string {
  const m = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
