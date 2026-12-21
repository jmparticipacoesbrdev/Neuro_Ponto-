'use client';

import { buttonPrimary, inputClass } from '@/components/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';

// A02-01: com confirmação de e-mail, o cadastro volta sem sessão. O código do convite fica só
// nesta aba (sessionStorage) para a retomada; nunca vai no link do e-mail.
const PENDING_INVITE_KEY = 'np.pendingInvite';

interface AtivarClientProps {
  initialToken: string;
  signedInEmail: string | null;
}

export function AtivarClient({ initialToken, signedInEmail }: AtivarClientProps) {
  const router = useRouter();
  const [authMode, setAuthMode] = useState<'signup' | 'signin'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(initialToken);
  const [cpf, setCpf] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmationEmail, setConfirmationEmail] = useState<string | null>(null);

  useEffect(() => {
    if (initialToken) return;
    const pending = window.sessionStorage.getItem(PENDING_INVITE_KEY);
    if (pending) setToken(pending);
  }, [initialToken]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMsg(null);
    setLoading(true);

    try {
      const supabase = createSupabaseBrowserClient();

      if (!signedInEmail) {
        if (authMode === 'signup') {
          const { data, error: signUpErr } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: {
              emailRedirectTo: `${window.location.origin}/auth/confirm?next=/ativar`,
            },
          });
          if (signUpErr) {
            setErrorMsg(
              "Não foi possível criar a conta. Se você já tem conta, use 'Já tenho conta'.",
            );
            return;
          }
          if (!data.session) {
            // Sem sessão: o resgate responderia 401. O convite continua intacto até a confirmação.
            window.sessionStorage.setItem(PENDING_INVITE_KEY, token.trim());
            setConfirmationEmail(email.trim());
            return;
          }
        } else {
          const { error: signInErr } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password,
          });
          if (signInErr) {
            setErrorMsg('E-mail ou senha inválidos.');
            return;
          }
        }
      }

      const res = await fetch('/api/invitations/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: token.trim(),
          cpf: cpf.trim(),
        }),
      });

      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setErrorMsg(payload?.message ?? 'Não foi possível ativar o convite.');
        return;
      }

      window.sessionStorage.removeItem(PENDING_INVITE_KEY);

      router.push('/ponto');
      router.refresh();
    } catch {
      setErrorMsg('Erro de comunicação ao ativar o convite.');
    } finally {
      setLoading(false);
    }
  }

  if (confirmationEmail) {
    return (
      <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
        <div
          role="status"
          className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-3 text-sm text-blue-900"
        >
          Enviamos um link de confirmação para <strong>{confirmationEmail}</strong>. Abra-o para
          concluir a ativação. Seu convite continua válido.
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {signedInEmail ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          Sessão ativa como <strong>{signedInEmail}</strong>. Confirme o código e o CPF abaixo.
        </div>
      ) : (
        <>
          <div role="group" aria-label="Tipo de acesso" className="flex gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setAuthMode('signup')}
              aria-pressed={authMode === 'signup'}
              className={`min-h-11 flex-1 rounded-lg px-2 ${
                authMode === 'signup' ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-blue-50'
              }`}
            >
              Criar nova conta
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('signin')}
              aria-pressed={authMode === 'signin'}
              className={`min-h-11 flex-1 rounded-lg px-2 ${
                authMode === 'signin' ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-blue-50'
              }`}
            >
              Já tenho conta
            </button>
          </div>

          <div>
            <label htmlFor="act-email" className="block text-sm font-medium text-slate-700">
              E-mail
            </label>
            <input
              id="act-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={`mt-1 ${inputClass}`}
            />
          </div>

          <div>
            <label htmlFor="act-pass" className="block text-sm font-medium text-slate-700">
              Senha
            </label>
            <input
              id="act-pass"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`mt-1 ${inputClass}`}
            />
          </div>
        </>
      )}

      <div>
        <label htmlFor="act-token" className="block text-sm font-medium text-slate-700">
          Código de convite
        </label>
        <input
          id="act-token"
          type="text"
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className={`mt-1 font-mono ${inputClass}`}
        />
      </div>

      <div>
        <label htmlFor="act-cpf" className="block text-sm font-medium text-slate-700">
          Confirme seu CPF
        </label>
        <input
          id="act-cpf"
          type="text"
          required
          placeholder="000.000.000-00"
          value={cpf}
          onChange={(e) => setCpf(e.target.value)}
          className={`mt-1 font-mono ${inputClass}`}
        />
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {errorMsg}
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        className={`w-full ${buttonPrimary}`}
      >
        {loading ? 'Ativando...' : 'Vincular e Acessar Ponto'}
      </button>
    </form>
  );
}
