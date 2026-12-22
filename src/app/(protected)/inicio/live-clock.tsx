'use client';

import { useEffect, useState } from 'react';

/** Relógio HH:MM no fuso da filial, atualizado a cada segundo. */
const LARGE = 'font-mono text-5xl font-extrabold tracking-tight text-slate-900 tabular-nums sm:text-6xl';

export function LiveClock({
  timeZone,
  initial,
  className = LARGE,
}: {
  timeZone: string;
  initial: string;
  className?: string;
}) {
  const [text, setText] = useState(initial);
  useEffect(() => {
    const fmt = new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
    const tick = () => setText(fmt.format(new Date()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [timeZone]);
  return <span className={className}>{text}</span>;
}
