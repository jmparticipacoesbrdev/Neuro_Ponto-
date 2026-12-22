export type AuthFailure = 'offline' | 'rate-limit' | 'email-limit' | 'weak-password' | 'same-password' | 'invalid-link' | 'other';

/** Traduz o erro do Supabase Auth para o que as telas de acesso precisam distinguir. */
export function authFailure(error: { status?: number; code?: string; name?: string }): AuthFailure {
  if (error.code === 'over_email_send_rate_limit') return 'email-limit';
  if (error.status === 429) return 'rate-limit';
  if (error.code === 'weak_password') return 'weak-password';
  if (error.code === 'same_password') return 'same-password';
  if (error.code === 'otp_expired' || error.code === 'otp_disabled') return 'invalid-link';
  if (error.name === 'AuthRetryableFetchError') return 'offline';
  return 'other';
}
