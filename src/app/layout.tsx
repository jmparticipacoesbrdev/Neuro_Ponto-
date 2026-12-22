import type { Metadata, Viewport } from 'next';
import { NativeBars } from '@/components/native-bars';
import './globals.css';

// Render dinâmico em todas as rotas: o nonce da CSP muda a cada requisição, e uma
// página estática (gerada no build) não teria como carregar o nonce nos scripts.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Neuro Ponto — Controle de Ponto REP-P',
  description: 'Controle de ponto multi-tenant em conformidade com a Portaria MTE 671/2021',
};

// `cover`: no app a página ocupa a tela toda e o CSS reserva o espaço do relógio e do gesto de início.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen antialiased">
        <NativeBars />
        {children}
      </body>
    </html>
  );
}
