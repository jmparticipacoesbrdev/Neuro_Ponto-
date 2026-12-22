'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import { AuthError, AuthField, AuthHeading, AuthNote, authButton, authLink } from '@/components/auth-form';
import { IconAlert, IconCheck, IconPadlock } from '@/components/icons';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';
import { authFailure } from '@/lib/auth-failure';

const MIN_LENGTH = 6; // o mesmo mínimo do cadastro em /ativar

export function RedefinirSenhaClient({ tokenHash }: { tokenHash: string | null }) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [step, setStep] = useState<'form' | 'done' | 'invalid'>(tokenHash ? 'form' : 'invalid');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // O código é de uso único: se a senha for recusada depois dele, a nova tentativa usa a sessão aberta.
  const verified = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    if (password !== confirmation) {
      setErrorMessage('As senhas não são iguais. Digite a mesma senha nos dois campos.');
      return;
    }
    setLoading(true);
    try {
      const { auth } = createSupabaseBrowserClient();
      if (!verified.current) {
        const { error } = await auth.verifyOtp({ type: 'recovery', token_hash: tokenHash! });
        if (error) {
          const failure = authFailure(error);
          if (failure === 'offline') setErrorMessage('Não foi possível conectar. Verifique sua internet e tente de novo.');
          else if (failure === 'rate-limit') setErrorMessage('Muitas tentativas. Aguarde alguns minutos e tente de novo.');
          else setStep('invalid');
          return;
        }
        verified.current = true;
      }
      const { error } = await auth.updateUser({ password });
      if (error) {
        const failure = authFailure(error);
        setErrorMessage(
          failure === 'weak-password'
            ? 'Senha fraca demais. Use uma senha mais longa, com letras e números.'
            : failure === 'same-password'
              ? 'A nova senha precisa ser diferente da atual.'
              : 'Não foi possível salvar a nova senha. Tente de novo.',
        );
        return;
      }
      // Encerra a sessão em todos os aparelhos: quem usava a senha antiga precisa entrar de novo.
      const { error: signOutError } = await auth.signOut({ scope: 'global' });
      if (signOutError) await auth.signOut({ scope: 'local' });
      verified.current = false;
      setStep('done');
    } catch {
      setErrorMessage('Não foi possível conectar. Verifique sua internet e tente de novo.');
    } finally {
      setLoading(false);
    }
  }

  /** Desistir depois do código usado não pode deixar a conta aberta neste aparelho. */
  async function handleLeave() {
    if (verified.current) await createSupabaseBrowserClient().auth.signOut({ scope: 'local' });
    window.location.assign('/login');
  }

  if (step === 'done') {
    return (
      <div className="space-y-6">
        <AuthHeading
          key="done"
          focus
          icon={
            <span className="mb-2 inline-flex size-24 items-center justify-center rounded-full border-8 border-blue-700 text-emerald-600">
              <IconCheck size={56} strokeWidth={3.2} />
            </span>
          }
          title="Senha redefinida!"
        >
          Sua senha foi alterada com sucesso. Agora você já pode entrar com a sua nova senha.
        </AuthHeading>
        <Link href="/login" className={authButton}>
          Ir para o login
        </Link>
      </div>
    );
  }

  if (step === 'invalid') {
    return (
      <div className="space-y-5">
        <AuthHeading key="invalid" focus={tokenHash !== null} icon={<IconAlert size={52} />} title="Link inválido ou expirado">
          Cada link vale por pouco tempo e só pode ser usado uma vez. Peça um novo para redefinir sua senha.
        </AuthHeading>
        <div className="space-y-1 text-center">
          <Link href="/recuperar-senha" className={authButton}>
            Pedir novo link
          </Link>
          <Link href="/login" className={authLink}>
            Voltar para o login
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <AuthHeading key="form" icon={<IconPadlock size={64} />} title="Redefinir senha">
        Crie uma nova senha para acessar sua conta.
      </AuthHeading>
      {errorMessage ? <AuthError>{errorMessage}</AuthError> : null}
      <AuthField
        id="new-password"
        label="Nova senha"
        type="password"
        required
        minLength={MIN_LENGTH}
        autoComplete="new-password"
        aria-describedby="password-rule"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <AuthField
        id="confirm-password"
        label="Confirmar nova senha"
        type="password"
        required
        minLength={MIN_LENGTH}
        autoComplete="new-password"
        value={confirmation}
        onChange={(e) => setConfirmation(e.target.value)}
      />
      <div id="password-rule">
        <AuthNote>Use pelo menos {MIN_LENGTH} caracteres.</AuthNote>
      </div>
      <div className="space-y-1 text-center">
        <button type="submit" disabled={loading} className={authButton}>
          {loading ? 'Salvando...' : 'Salvar nova senha'}
        </button>
        <button type="button" onClick={() => void handleLeave()} className={authLink}>
          Voltar para o login
        </button>
      </div>
    </form>
  );
}
