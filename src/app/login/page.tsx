import { redirect } from 'next/navigation';
import {
  canAccessPanel,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { LoginClient } from './login-client';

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
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-indigo-50/60 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-lg">
        <div className="mb-6 flex items-start gap-3">
          <span
            aria-hidden="true"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-700 text-sm font-extrabold text-white shadow-sm"
          >
            NP
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-indigo-700">
              REP-P · Portaria MTE 671/2021
            </p>
            <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
              Neuro Ponto
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Entre com sua conta corporativa para registrar ou auditar o ponto.
            </p>
          </div>
        </div>

        {erro === 'confirmacao' && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            Link de confirmação inválido ou expirado. Entre com sua conta ou peça um novo convite ao
            RH.
          </div>
        )}

        <LoginClient />
      </div>
    </main>
  );
}
