import type { Metadata } from 'next';
import { AuthFrame } from '@/components/auth-frame';
import { RecuperarSenhaClient } from './recuperar-senha-client';

export const metadata: Metadata = { title: 'Recuperar senha — Neuro Ponto' };

export default function RecuperarSenhaPage() {
  return (
    <AuthFrame>
      <RecuperarSenhaClient />
    </AuthFrame>
  );
}
