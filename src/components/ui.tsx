import type { ReactNode } from 'react';

// Peças visuais do Neuro Ponto: cartões brancos arredondados sobre fundo azulado,
// destaque em azul, ícone em "azulejo" claro. Sem estado; servem a server e client components.

export function Card({
  children,
  className = '',
  as: Tag = 'section',
  ...rest
}: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div' | 'article';
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <Tag
      className={`ui-surface ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
}

export function CardHeader({
  icon,
  title,
  titleId,
  subtitle,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  titleId?: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        {icon ? <span className="mt-0.5 text-blue-600">{icon}</span> : null}
        <div className="min-w-0 wrap-break-word">
          <h2 id={titleId} className="text-lg font-bold tracking-tight text-slate-900">
            {title}
          </h2>
          {subtitle ? <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p> : null}
        </div>
      </div>
      {action}
    </div>
  );
}

export function IconTile({
  children,
  tone = 'blue',
  size = 'md',
}: {
  children: ReactNode;
  tone?: 'blue' | 'green' | 'amber' | 'rose' | 'slate';
  size?: 'md' | 'lg';
}) {
  const tones = {
    blue: 'bg-blue-50 text-blue-600',
    green: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    slate: 'bg-slate-100 text-slate-600',
  } as const;
  const sizes = { md: 'h-11 w-11 rounded-xl', lg: 'h-14 w-14 rounded-2xl' } as const;
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${tones[tone]} ${sizes[size]}`}>
      {children}
    </span>
  );
}

export function PageHeader({
  icon,
  title,
  subtitle,
  actions,
  titleInAppBar = false,
}: {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** No celular o título já aparece no cabeçalho azul (nav-client); aqui sobram só as ações. */
  titleInAppBar?: boolean;
}) {
  return (
    <header
      className={`flex flex-wrap items-end justify-between gap-4 ${titleInAppBar && !actions ? 'max-lg:hidden' : ''}`}
    >
      <div
        className={`flex min-w-0 items-start gap-3 sm:items-center sm:gap-4 ${titleInAppBar ? 'max-lg:hidden' : ''}`}
      >
        {icon ? <IconTile>{icon}</IconTile> : null}
        <div className="min-w-0">
          <h1 className="ui-page-title">{title}</h1>
          {subtitle ? <p className="ui-page-description">{subtitle}</p> : null}
        </div>
      </div>
      {actions ? <div className={`flex flex-wrap items-center gap-2 ${titleInAppBar ? 'max-lg:w-full' : ''}`}>{actions}</div> : null}
    </header>
  );
}

export function StatCard({
  icon,
  label,
  value,
  hint,
  tone = 'blue',
  valueTone = 'default',
  className = '',
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'blue' | 'green' | 'amber' | 'rose' | 'slate';
  valueTone?: 'default' | 'positive' | 'negative';
  className?: string;
}) {
  const iconTones = {
    blue: 'text-blue-600',
    green: 'text-emerald-600',
    amber: 'text-amber-600',
    rose: 'text-rose-600',
    slate: 'text-slate-600',
  } as const;
  const valueClass =
    valueTone === 'positive' ? 'text-emerald-600' : valueTone === 'negative' ? 'text-rose-600' : 'text-slate-900';
  return (
    <Card as="div" className={`flex items-start gap-4 p-4 lg:p-5 ${className}`}>
      <span className="contents max-lg:hidden">
        <IconTile tone={tone}>{icon}</IconTile>
      </span>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[0.8125rem] font-medium text-slate-600 lg:text-sm">
          <span className={`shrink-0 lg:hidden ${iconTones[tone]}`}>{icon}</span>
          {label}
        </p>
        <p className={`mt-1 text-2xl font-extrabold tracking-tight tabular-nums ${valueClass}`}>{value}</p>
        {hint ? <p className="mt-0.5 text-xs text-slate-500">{hint}</p> : null}
      </div>
    </Card>
  );
}

export type PillTone = 'green' | 'amber' | 'blue' | 'rose' | 'slate';

export function Pill({ tone, children, icon }: { tone: PillTone; children: ReactNode; icon?: ReactNode }) {
  const tones: Record<PillTone, string> = {
    green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    amber: 'bg-amber-50 text-amber-800 ring-amber-200',
    blue: 'bg-blue-50 text-blue-700 ring-blue-200',
    rose: 'bg-rose-50 text-rose-700 ring-rose-200',
    slate: 'bg-slate-100 text-slate-600 ring-slate-200',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${tones[tone]}`}
    >
      {icon}
      {icon ? <span>{children}</span> : children}
    </span>
  );
}

export const buttonPrimary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-700 px-5 py-2.5 text-center text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-blue-700 disabled:opacity-60';

export const buttonSecondary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-center text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60';

export const buttonOutlineBlue =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-blue-300 bg-white px-5 py-2.5 text-center text-sm font-semibold text-blue-700 transition-colors hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60';

export const inputClass =
  'min-h-11 w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-500 focus:border-blue-600 disabled:bg-slate-50 sm:text-sm';
