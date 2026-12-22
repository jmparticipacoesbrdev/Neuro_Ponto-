'use client';

import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { IconAlert, IconEye, IconEyeOff, IconInfo } from './icons';

export const authButton =
  'inline-flex min-h-13 w-full items-center justify-center rounded-2xl bg-blue-700 px-5 text-center text-lg font-bold text-white shadow-md shadow-blue-900/20 transition hover:bg-blue-800 active:scale-[0.99] disabled:cursor-wait disabled:opacity-70';

export const authLink =
  'inline-flex min-h-11 items-center justify-center font-medium text-blue-700 underline-offset-4 hover:underline';

/** Título do cartão. Com `focus`, a troca de passo é anunciada a quem usa leitor de tela. */
export function AuthHeading({
  icon,
  title,
  focus = false,
  children,
}: {
  icon?: ReactNode;
  title: string;
  focus?: boolean;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <div className="text-center">
      {icon ? <div className="mb-2 flex justify-center text-blue-700">{icon}</div> : null}
      <h1 ref={ref} tabIndex={-1} className="text-[1.75rem] leading-tight font-bold tracking-tight text-blue-950 outline-none!">
        {title}
      </h1>
      {children ? <p className="mx-auto mt-1.5 max-w-sm text-slate-600">{children}</p> : null}
    </div>
  );
}

export function AuthNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2.5 rounded-xl bg-blue-50 px-3 py-3 text-sm text-slate-700">
      <IconInfo size={22} className="shrink-0 text-blue-700" />
      <span className="border-l border-blue-200 pl-2.5">{children}</span>
    </p>
  );
}

export function AuthError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800">
      <IconAlert size={18} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> & {
  id: string;
  label: string;
  icon?: ReactNode;
  /** O nome do campo aparece só dentro dele, como no login. */
  labelHidden?: boolean;
};

/** Campo das telas de acesso. O de senha ganha o botão de mostrar. */
export function AuthField({ id, label, icon, labelHidden = false, type = 'text', ...input }: FieldProps) {
  const [visible, setVisible] = useState(false);
  const isPassword = type === 'password';
  return (
    <div>
      <label htmlFor={id} className={labelHidden ? 'sr-only' : 'mb-1.5 block font-bold text-blue-950'}>
        {label}
      </label>
      <div className="flex min-h-13 items-center rounded-2xl border border-slate-300 bg-slate-50 text-slate-600 focus-within:border-blue-700 focus-within:ring-2 focus-within:ring-blue-700/25">
        {icon ? <span className="ml-3.5 shrink-0 border-r border-slate-300 pr-3">{icon}</span> : null}
        <input
          id={id}
          type={isPassword && visible ? 'text' : type}
          className="min-h-13 w-full min-w-0 rounded-2xl bg-transparent px-3.5 text-base text-slate-900 outline-none placeholder:text-slate-500"
          {...input}
        />
        {isPassword ? (
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-pressed={visible}
            aria-controls={id}
            className="mr-1 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-blue-700 hover:bg-blue-50"
          >
            {visible ? <IconEyeOff size={24} /> : <IconEye size={24} />}
            <span className="sr-only">Mostrar senha</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
