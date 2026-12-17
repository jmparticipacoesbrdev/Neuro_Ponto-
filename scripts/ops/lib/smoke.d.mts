export interface ForbiddenValue {
  label: string;
  value: string;
}

export interface Leak {
  label: string;
  where: string;
}

export function assertSafeUrl(raw: string, label: string): URL;
export function parseForbiddenValues(text: string): ForbiddenValue[];
export function findLeaks(
  forbidden: ForbiddenValue[],
  response: { headers: Headers; body: Uint8Array | null },
): Leak[];
export function checkSecurityHeaders(headers: Headers): string[];
export function previousMonthInSaoPaulo(now?: Date): string;
