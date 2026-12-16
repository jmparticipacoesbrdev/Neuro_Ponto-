import 'server-only';

export type LivePresenceState =
  | 'WORKING'
  | 'ON_BREAK'
  | 'FINISHED'
  | 'VACATION'
  | 'DAY_OFF'
  | 'NOT_STARTED';

export interface ClassifyLiveStatusInput {
  punchesUtc: readonly string[];
  nowUtc: string;
  timezone: string;
  isOnVacation: boolean;
  isExpectedWorkDay: boolean;
  entryTimeMinutes: number | null;
  exitTimeMinutes: number | null;
  breakMinutes: number;
  lateToleranceMinutes?: number;
}

export interface LiveStatusClassification {
  state: LivePresenceState;
  isLate: boolean;
  lateMinutes: number;
  punchCount: number;
  firstPunchUtc: string | null;
  lastPunchUtc: string | null;
  warning: 'PUNCH_DURING_VACATION' | null;
}

export interface LiveTeamSummary {
  total: number;
  working: number;
  onBreak: number;
  finished: number;
  vacation: number;
  dayOff: number;
  notStarted: number;
  late: number;
}

function getLocalMinutesOfDay(isoUtc: string, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(isoUtc));

  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

export function classifyEmployeeLiveStatus(
  input: ClassifyLiveStatusInput,
): LiveStatusClassification {
  const sorted = [...input.punchesUtc].sort((a, b) => a.localeCompare(b));
  const punchCount = sorted.length;
  const firstPunchUtc = sorted[0] ?? null;
  const lastPunchUtc = sorted[punchCount - 1] ?? null;
  const tolerance = input.lateToleranceMinutes ?? 10;

  if (input.isOnVacation) {
    return {
      state: 'VACATION',
      isLate: false,
      lateMinutes: 0,
      punchCount,
      firstPunchUtc,
      lastPunchUtc,
      warning: punchCount > 0 ? 'PUNCH_DURING_VACATION' : null,
    };
  }

  const nowLocalMinutes = getLocalMinutesOfDay(input.nowUtc, input.timezone);

  if (punchCount === 0) {
    if (!input.isExpectedWorkDay) {
      return {
        state: 'DAY_OFF',
        isLate: false,
        lateMinutes: 0,
        punchCount: 0,
        firstPunchUtc: null,
        lastPunchUtc: null,
        warning: null,
      };
    }

    if (
      input.entryTimeMinutes !== null &&
      nowLocalMinutes > input.entryTimeMinutes + tolerance
    ) {
      return {
        state: 'NOT_STARTED',
        isLate: true,
        lateMinutes: nowLocalMinutes - input.entryTimeMinutes,
        punchCount: 0,
        firstPunchUtc: null,
        lastPunchUtc: null,
        warning: null,
      };
    }

    return {
      state: 'NOT_STARTED',
      isLate: false,
      lateMinutes: 0,
      punchCount: 0,
      firstPunchUtc: null,
      lastPunchUtc: null,
      warning: null,
    };
  }

  if (punchCount % 2 === 1) {
    return {
      state: 'WORKING',
      isLate: false,
      lateMinutes: 0,
      punchCount,
      firstPunchUtc,
      lastPunchUtc,
      warning: null,
    };
  }

  // Numero par de batidas: se sao 2 batidas em escala com intervalo e ainda antes da saida prevista -> ON_BREAK
  const isLikelyBreak =
    punchCount === 2 &&
    input.breakMinutes > 0 &&
    (input.exitTimeMinutes === null || nowLocalMinutes < input.exitTimeMinutes - 30);

  return {
    state: isLikelyBreak ? 'ON_BREAK' : 'FINISHED',
    isLate: false,
    lateMinutes: 0,
    punchCount,
    firstPunchUtc,
    lastPunchUtc,
    warning: null,
  };
}

export function summarizeLiveTeam(
  items: ReadonlyArray<Pick<LiveStatusClassification, 'state' | 'isLate'>>,
): LiveTeamSummary {
  const summary: LiveTeamSummary = {
    total: items.length,
    working: 0,
    onBreak: 0,
    finished: 0,
    vacation: 0,
    dayOff: 0,
    notStarted: 0,
    late: 0,
  };

  for (const item of items) {
    switch (item.state) {
      case 'WORKING':
        summary.working++;
        break;
      case 'ON_BREAK':
        summary.onBreak++;
        break;
      case 'FINISHED':
        summary.finished++;
        break;
      case 'VACATION':
        summary.vacation++;
        break;
      case 'DAY_OFF':
        summary.dayOff++;
        break;
      case 'NOT_STARTED':
        summary.notStarted++;
        break;
    }
    if (item.isLate) {
      summary.late++;
    }
  }

  return summary;
}
