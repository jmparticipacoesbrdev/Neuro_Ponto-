'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AuthError, AuthField, AuthHeading, authButton, authLink } from '@/components/auth-form';
import { IconLock, IconMail } from '@/components/icons';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';
import { authFailure } from '@/lib/auth-failure';

export function LoginClient({ notice }: { notice?: string | null }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(notice ?? null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setLoading(true);

    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        const failure = authFailure(error);
        setErrorMessage(
          failure === 'offline'
            ? 'Não foi possível conectar. Verifique sua internet e tente de novo.'
            : failure === 'rate-limit'
              ? 'Muitas tentativas. Aguarde alguns minutos e tente de novo.'
              : 'Credenciais invalidas. Verifique e-mail e senha.',
        );
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setErrorMessage('Não foi possível conectar. Verifique sua internet e tente de novo.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <AuthHeading title="Bem-vindo de volta">Acesse sua conta para continuar.</AuthHeading>
      {errorMessage ? <AuthError>{errorMessage}</AuthError> : null}
      <AuthField
        id="email"
        label="E-mail"
        labelHidden
        icon={<IconMail size={24} />}
        type="email"
        required
        autoComplete="email"
        placeholder="E-mail"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <div>
        <AuthField
          id="password"
          label="Senha"
          labelHidden
          icon={<IconLock size={24} />}
          type="password"
          required
          autoComplete="current-password"
          placeholder="Senha"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <div className="mt-1 text-right">
          <Link href="/recuperar-senha" className={authLink}>
            Esqueci minha senha
          </Link>
        </div>
      </div>
      <button type="submit" disabled={loading} className={authButton}>
        {loading ? 'Entrando...' : 'Entrar'}
      </button>
    </form>
  );
}
