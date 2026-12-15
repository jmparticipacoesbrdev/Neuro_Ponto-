import { redirect } from 'next/navigation';
import {
  canAccessPanel,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { LoginClient } from './login-client';

export default async function LoginPage() {
  const session = await getSessionContext();
  if (session) {
    redirect(canAccessPanel(session.activeOrg?.role) ? '/painel' : '/ponto');
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6">
          <p className="text-xs font-semibold uppercase tracking-widest text-indigo-600">
            REP-P · Portaria MTE 671/2021
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Neuro Ponto
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Entre com sua conta corporativa para registrar ou auditar o ponto.
          </p>
        </div>

        <LoginClient />
      </div>
    </main>
  );
}
