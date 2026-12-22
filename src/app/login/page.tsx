import { redirect } from 'next/navigation';
import {
  canAccessPanel,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { LoginClient } from './login-client';
import { AuthFrame } from '@/components/auth-frame';

interface LoginPageProps {
  searchParams: Promise<{ erro?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { erro } = await searchParams;
  const session = await getSessionContext();
  if (session) {
    redirect(canAccessPanel(session.activeOrg?.role) ? '/painel' : '/inicio');
  }

  return (
    <AuthFrame>
      <LoginClient
        notice={
          erro === 'confirmacao'
            ? 'Link de confirmação inválido ou expirado. Entre com sua conta ou peça um novo convite ao RH.'
            : null
        }
      />
    </AuthFrame>
  );
}
