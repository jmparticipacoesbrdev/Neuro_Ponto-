import type { Metadata } from 'next';
import { TotemKioskClient } from './totem-client';

export const metadata: Metadata = {
  title: 'Modo Totem | Neuro Ponto',
  description: 'Quiosque REP-P com QR Code dinâmico TOTP e registro via CPF + PIN.',
};

export default function TotemPage() {
  return <TotemKioskClient />;
}
