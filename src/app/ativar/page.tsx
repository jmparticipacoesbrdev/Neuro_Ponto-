import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { AtivarClient } from './ativar-client';
import { AuthHeading } from '@/components/auth-form';
import { AuthFrame } from '@/components/auth-frame';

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
    <AuthFrame>
      <div className="mb-5">
        <AuthHeading title="Ativar acesso">
          Use o código de convite enviado pelo RH e confirme seu CPF para vincular sua conta.
        </AuthHeading>
      </div>
      <AtivarClient initialToken={params.token ?? ''} signedInEmail={user?.email ?? null} />
    </AuthFrame>
  );
}
