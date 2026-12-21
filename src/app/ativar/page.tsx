import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { AtivarClient } from './ativar-client';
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
    <AuthFrame
      title="Ativar acesso"
      description="Use o código de convite enviado pelo RH e confirme seu CPF para vincular sua conta."
    >
      <AtivarClient initialToken={params.token ?? ''} signedInEmail={user?.email ?? null} />
    </AuthFrame>
  );
}
