import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { AtivarClient } from './ativar-client';

interface AtivarPageProps {
  searchParams: Promise<{ token?: string }>;
}

export default async function AtivarPage({ searchParams }: AtivarPageProps) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-widest text-indigo-600">
          Neuro Ponto · Ativacao de Colaborador
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">Ativar Acesso</h1>
        <p className="mt-1 text-sm text-slate-600">
          Use o codigo de convite enviado pelo RH e confirme seu CPF para vincular sua conta.
        </p>

        <AtivarClient
          initialToken={params.token ?? ''}
          signedInEmail={user?.email ?? null}
        />
      </div>
    </main>
  );
}
