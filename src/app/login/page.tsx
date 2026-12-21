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
    <AuthFrame title="Neuro Ponto" description="Entre com sua conta corporativa para acessar o controle de ponto.">
      {erro === 'confirmacao' && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          Link de confirmação inválido ou expirado. Entre com sua conta ou peça um novo convite ao RH.
        </div>
      )}

      <LoginClient />
    </AuthFrame>
  );
}
