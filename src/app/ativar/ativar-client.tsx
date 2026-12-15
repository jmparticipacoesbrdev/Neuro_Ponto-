'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';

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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMsg(null);
    setLoading(true);

    try {
      const supabase = createSupabaseBrowserClient();

      if (!signedInEmail) {
        if (authMode === 'signup') {
          const { error: signUpErr } = await supabase.auth.signUp({
            email: email.trim(),
            password,
          });
          if (signUpErr) {
            setErrorMsg(signUpErr.message);
            return;
          }
        } else {
          const { error: signInErr } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password,
          });
          if (signInErr) {
            setErrorMsg('E-mail ou senha invalidos.');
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
        setErrorMsg(payload?.message ?? 'Nao foi possivel ativar o convite.');
        return;
      }

      router.push('/ponto');
      router.refresh();
    } catch {
      setErrorMsg('Erro de comunicacao ao ativar convite.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-4">
      {signedInEmail ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          Sessao ativa como <strong>{signedInEmail}</strong>. Confirme o codigo e CPF abaixo.
        </div>
      ) : (
        <>
          <div className="flex rounded-lg border border-slate-200 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setAuthMode('signup')}
              className={`flex-1 rounded-md py-1.5 ${
                authMode === 'signup' ? 'bg-indigo-600 text-white' : 'text-slate-600'
              }`}
            >
              Criar nova conta
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('signin')}
              className={`flex-1 rounded-md py-1.5 ${
                authMode === 'signin' ? 'bg-indigo-600 text-white' : 'text-slate-600'
              }`}
            >
              Ja tenho conta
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
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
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
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </>
      )}

      <div>
        <label htmlFor="act-token" className="block text-sm font-medium text-slate-700">
          Codigo de Convite
        </label>
        <input
          id="act-token"
          type="text"
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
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
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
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
        className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
      >
        {loading ? 'Ativando...' : 'Vincular e Acessar Ponto'}
      </button>
    </form>
  );
}
