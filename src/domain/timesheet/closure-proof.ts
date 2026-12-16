import 'server-only';
import { createHmac } from 'node:crypto';
import { canonicalJson, computeTimesheetHash, type TimesheetHashInput } from './timesheet-hash';

export function verifiedClosureArgs(input: TimesheetHashInput, userId: string, key: string) {
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('Invalid closure key');
  const hash = computeTimesheetHash(input);
  return {
    p_employee_id: input.employeeId,
    p_reference_month: input.referenceMonth,
    p_snapshot: canonicalJson(input.snapshot),
    p_totals: canonicalJson(input.totals),
    p_timesheet_hash: hash,
    p_proof: createHmac('sha256', Buffer.from(key, 'hex'))
      .update('closure-v1|' + userId + '|' + hash).digest('hex'),
  };
}
