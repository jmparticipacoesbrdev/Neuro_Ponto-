import type { GeofenceStatus, PunchType } from '@/domain/punch/integrity-hash';

export type ScheduleType = '5x2' | '6x1' | '12x36' | 'flexible';

export type BreakMode12x36 = 'TAKEN' | 'INDEMNIFIED';

export interface WorkScheduleConfig {
  dsrWeekday?: number;
  /** Dias da semana de trabalho para 5x2, 6x1 e flexible (0 = Dom .. 6 = Sab) */
  workDays?: number[];
  /** Data-ancora YYYY-MM-DD de plantao para escala 12x36 */
  anchorDate?: string;
  /** Intervalo gozado (expected=660, break=60) ou indenizado (expected=720, sem Art. 71) na 12x36 */
  breakMode?: BreakMode12x36;
  /** Horarios fixos opcionais de intervalo (HH:MM) quando a empresa adota almoco fixo */
  breakStartTime?: string | null;
  breakEndTime?: string | null;
  /** Minimo legal de intrajornada para jornadas > 6h (padrao 60; minimo 30 via ACT) */
  minIntrajornadaMinutes?: number;
  /** Prorrogacao noturna pos-05h (padrao true para 5x2/6x1/flexible, false para 12x36) */
  nightExtensionEnabled?: boolean;
  /** Limite de sanidade para um unico par continuo em minutos (padrao 840 = 14h) */
  maxSinglePairMinutes?: number;
}

export interface WorkSchedule {
  scheduleType: ScheduleType;
  dailyExpectedMinutes: number;
  breakMinutes: number;
  entryTime: string | null; // "HH:MM" ou "HH:MM:SS"
  exitTime: string | null;  // "HH:MM" ou "HH:MM:SS"
  tolerancePerPunchMinutes: number;
  toleranceDailyMinutes: number;
  config: WorkScheduleConfig;
}

/** Como o local da batida foi comprovado (time_punches.location_verification); ausente em batidas antigas e do totem. */
export type LocationVerification = 'GPS' | 'NETWORK' | 'QR' | 'NOT_REQUIRED' | 'UNVERIFIED';

export interface PunchEvent {
  id: string;
  punchedAtUtc: string;
  punchType: PunchType | null;
  geofenceStatus: GeofenceStatus;
  locationVerification?: LocationVerification | null;
  /**
   * Fuso IANA capturado no registro da batida (rep_fiscal_records.zone). Quando
   * presente, prevalece sobre o fuso informado ao cálculo: a hora local histórica não
   * muda se a filial trocar de fuso depois (auditoria A05-01).
   */
  timeZone?: string;
}

export type AbsenceCategory =
  | 'MEDICAL_CERTIFICATE'
  | 'LEGAL_LEAVE'
  | 'COMPANY_EXCUSED'
  | 'OTHER';

export type ApprovedAdjustment =
  | {
      id: string;
      adjustmentType: 'INCLUDE_PUNCH';
      shiftDate: string;
      requestedPunchedAtUtc: string;
      requestedPunchType: PunchType | null;
      /** A08-02: fuso congelado na aprovação; ausente em inclusões anteriores. */
      timeZone?: string;
    }
  | {
      id: string;
      adjustmentType: 'DISREGARD_PUNCH';
      shiftDate: string;
      targetPunchId: string;
    }
  | {
      id: string;
      adjustmentType: 'EXCUSED_ABSENCE';
      shiftDate: string;
      excusedMinutes: number | null;
      absenceCategory: AbsenceCategory;
    };

export interface CalculateDayInput {
  shiftDate: string; // YYYY-MM-DD
  timeZone: string;  // IANA timezone, ex.: America/Sao_Paulo
  schedule: WorkSchedule;
  punches: PunchEvent[];
  adjustments?: ApprovedAdjustment[];
  isHoliday?: boolean;
  isVacation?: boolean;
  /** D5: dia antes da admissão ou depois do desligamento. */
  isOutsideEmployment?: boolean;
}

export interface PunchPair {
  entryPunchId: string;
  exitPunchId: string;
  entryMinute: number;
  exitMinute: number;
  durationMinutes: number;
}

export type CalculationFlag =
  | 'INCOMPLETE_PUNCHES'
  | 'INTRAJORNADA_VIOLATION'
  | 'WORK_ON_REST_DAY'
  | 'EXCESSIVE_PAIR_DURATION'
  | 'GEOFENCE_OUT_OF_RANGE'
  | 'GEOFENCE_NO_LOCATION'
  | 'LOCATION_NOT_VERIFIED'
  | 'HAS_ADJUSTMENTS'
  | 'PUNCH_DURING_VACATION'
  | 'PUNCH_OUTSIDE_EMPLOYMENT'
  | 'INTERJORNADA_VIOLATION';

export type DailyStatus =
  | 'OK'
  | 'INCOMPLETE_PUNCHES'
  | 'ABSENT'
  | 'DAY_OFF'
  | 'EXCUSED'
  | 'VACATION'
  | 'NOT_EMPLOYED';

export interface DailyCalculationResult {
  shiftDate: string;
  status: DailyStatus;
  pairs: PunchPair[];
  unpairedPunchIds: string[];
  disregardedPunchIds: string[];
  includedAdjustmentIds: string[];
  excusedMinutes: number;
  workedClockMinutes: number;
  nightClockMinutes: number;
  nightExtensionMinutes: number;
  nightReductionMinutes: number;
  totalComputedMinutes: number;
  expectedMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  breakTakenMinutes: number;
  maxBreakMinutes: number;
  intrajornadaDeficitMinutes: number;
  toleranceApplied: boolean;
  flags: CalculationFlag[];
}
