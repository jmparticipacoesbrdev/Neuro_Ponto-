import type { Metadata } from 'next';
import { AuthFrame } from '@/components/auth-frame';
import { RedefinirSenhaClient } from './redefinir-senha-client';

export const metadata: Metadata = { title: 'Redefinir senha — Neuro Ponto', referrer: 'no-referrer' };

interface RedefinirSenhaPageProps {
  searchParams: Promise<{ token_hash?: string | string[] }>;
}

// O código do e-mail só é usado ao salvar: abrir o link (ou um antivírus visitá-lo) não o gasta.
export default async function RedefinirSenhaPage({ searchParams }: RedefinirSenhaPageProps) {
  const { token_hash: tokenHash } = await searchParams;
  return (
    <AuthFrame>
      <RedefinirSenhaClient tokenHash={typeof tokenHash === 'string' && tokenHash ? tokenHash : null} />
    </AuthFrame>
  );
}
