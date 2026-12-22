import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { getSupportUrl } from '@/infrastructure/config/env';
import { BrandMark } from './brand-mark';

// A mesma fonte da abertura do app, para o login continuar o desenho.
const figtree = localFont({ src: './fonts/figtree-latin.woff2', weight: '300 900', display: 'swap' });

const DIAL_TICKS =
  'M300 66V30M417 97L435 66M503 183L534 165M534 300H570M503 417L534 435M417 503L435 534M300 534V570M183 503L165 534M97 417L66 435M66 300H30M97 183L66 165M183 97L165 66';

function Backdrop() {
  return (
    <div aria-hidden="true" className="auth-backdrop">
      <svg className="auth-net auth-net-top" viewBox="0 0 480 390">
        <path d="M46 47C90 85 145 100 201 102C255 90 275 40 276 0M46 47C80 110 95 190 105 267C130 180 160 120 201 102C250 135 300 160 352 187M201 102C290 95 370 70 443 28C435 100 410 165 352 187C270 210 200 205 105 267M443 28L480 0M46 47L38 0M46 47C25 65 10 100 0 132M0 255C35 254 70 258 105 267C75 330 40 365 0 388" />
        <circle cx="46" cy="47" r="9" />
        <circle cx="201" cy="102" r="10" />
        <circle cx="443" cy="28" r="9" />
        <circle cx="105" cy="267" r="9" />
        <circle cx="352" cy="187" r="9" />
      </svg>
      <svg className="auth-net auth-net-bottom" viewBox="367 1260 574 412">
        <path d="M367 1672C400 1640 440 1615 481 1600C555 1570 630 1552 706 1546C775 1540 850 1525 916 1523M481 1600C535 1620 590 1640 638 1664C645 1620 670 1580 706 1546C770 1500 775 1420 823 1384M916 1523C880 1480 855 1425 823 1384C850 1330 890 1285 941 1260M823 1384C860 1365 900 1354 941 1355M916 1523C905 1580 875 1635 830 1672M916 1523L941 1510M916 1523L941 1555" />
        <circle cx="481" cy="1600" r="9" />
        <circle cx="706" cy="1546" r="9" />
        <circle cx="823" cy="1384" r="9" />
        <circle cx="916" cy="1523" r="9" />
        <circle cx="638" cy="1664" r="7" />
      </svg>
      {['auth-dial-top', 'auth-dial-bottom'].map((name) => (
        <svg key={name} className={`auth-dial ${name}`} viewBox="0 0 600 600">
          <circle cx="300" cy="300" r="290" strokeWidth={16} opacity={0.6} />
          <path d={DIAL_TICKS} strokeWidth={10} />
        </svg>
      ))}
    </div>
  );
}

/** Moldura das telas de acesso (entrar, recuperar senha, ativar): fundo azul, marca e cartão. */
export function AuthFrame({ children }: { children: ReactNode }) {
  const supportUrl = getSupportUrl();
  return (
    <main className={`auth-screen ${figtree.className}`}>
      <Backdrop />
      <div className="relative flex w-full max-w-md flex-col items-center">
        <BrandMark className="w-[clamp(5.5rem,25vw,8.5rem)]" />
        <p className="mt-1 text-[clamp(2rem,10vw,2.75rem)] leading-none font-bold tracking-tight">Neuro Ponto</p>
        <p className="mt-2 text-base">Sua jornada, mais simples.</p>
        <div className="pop-in mt-6 w-full rounded-[1.75rem] bg-white px-5 py-7 text-slate-900 shadow-2xl shadow-blue-950/40 sm:px-8">
          {children}
        </div>
        <p className="mt-5 text-center text-sm">
          Precisa de ajuda?{' '}
          {supportUrl ? (
            <a href={supportUrl} className="inline-flex min-h-6 items-center font-bold underline-offset-4 hover:underline">
              Fale com o suporte
            </a>
          ) : (
            <strong>Fale com o RH da sua empresa.</strong>
          )}
        </p>
      </div>
    </main>
  );
}
