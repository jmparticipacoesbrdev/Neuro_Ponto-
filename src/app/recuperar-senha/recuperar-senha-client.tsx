'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AuthError, AuthField, AuthHeading, AuthNote, authButton, authLink } from '@/components/auth-form';
import { IconMail, IconMailCheck, IconPadlock } from '@/components/icons';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';
import { authFailure } from '@/lib/auth-failure';

export function RecuperarSenhaClient() {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'form' | 'sent' | 'retry'>('form');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setLoading(true);
    try {
      const { error } = await createSupabaseBrowserClient().auth.resetPasswordForEmail(email.trim());
      const failure = error ? authFailure(error) : null;
      // O limite de envio só vale para contas que existem: mostrar um erro revelaria a conta.
      if (failure && failure !== 'email-limit') {
        setErrorMessage(
          failure === 'offline'
            ? 'Não foi possível conectar. Verifique sua internet e tente de novo.'
            : failure === 'rate-limit'
              ? 'Muitas tentativas. Aguarde alguns minutos e tente de novo.'
              : 'Não foi possível enviar agora. Confira o e-mail digitado e tente de novo em alguns minutos.',
        );
        return;
      }
      setStep('sent');
    } catch {
      setErrorMessage('Não foi possível conectar. Verifique sua internet e tente de novo.');
    } finally {
      setLoading(false);
    }
  }

  if (step === 'sent') {
    return (
      <div className="space-y-5">
        <AuthHeading key="sent" focus icon={<IconMailCheck size={76} />} title="Confira seu e-mail">
          Se houver uma conta vinculada ao e-mail informado, você receberá as instruções para redefinir sua senha.
        </AuthHeading>
        <AuthNote>Verifique também sua caixa de spam.</AuthNote>
        <div className="space-y-1 text-center">
          <Link href="/login" className={authButton}>
            Voltar para o login
          </Link>
          <button type="button" onClick={() => setStep('retry')} className={authLink}>
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <AuthHeading key="form" focus={step === 'retry'} icon={<IconPadlock size={64} />} title="Recuperar senha">
        Informe seu e-mail para receber as instruções de recuperação.
      </AuthHeading>
      {errorMessage ? <AuthError>{errorMessage}</AuthError> : null}
      <AuthField
        id="email"
        label="E-mail"
        icon={<IconMail size={24} />}
        type="email"
        required
        autoComplete="email"
        placeholder="Digite seu e-mail"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <div className="space-y-1 text-center">
        <button type="submit" disabled={loading} className={authButton}>
          {loading ? 'Enviando...' : 'Enviar instruções'}
        </button>
        <Link href="/login" className={authLink}>
          Voltar para o login
        </Link>
      </div>
    </form>
  );
}
