'use client';

import { useState } from 'react';
import { formatCpf } from '@/lib/formatters';
import { formatShortDate } from '@/lib/request-labels';
import { IconBuilding, IconChevronRight, IconInfo, IconLock, IconShield, IconUsers } from '@/components/icons';
import { BiometricConsentCard, KioskPinCard } from '@/components/self-security';
import { Card, Pill } from '@/components/ui';

const ROLE_LABELS: Record<string, string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  hr: 'RH',
  manager: 'Gestor',
  employee: 'Colaborador',
};

interface PerfilClientProps {
  email: string;
  role: string;
  organizationName: string;
  lastSignIn: string | null;
  profile: {
    employeeId: string;
    fullName: string;
    cpf: string;
    registration: string | null;
    admissionDate: string;
    companyName: string;
    branchName: string;
    scheduleName: string;
  } | null;
  lgpd: {
    employeeId: string;
    consentStatus: 'GRANTED' | 'REVOKED' | 'NONE';
    grantedAt: string | null;
    revokedAt: string | null;
    termVersion: string;
    termText: string;
  } | null;
}

type Tab = 'DADOS' | 'PRIVACIDADE' | 'SEGURANCA';

function initialsOf(name: string): string {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return `${parts[0]?.[0] ?? '?'}${parts.length > 1 ? parts[parts.length - 1]![0] : ''}`.toUpperCase();
}

function ReadOnlyField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold text-slate-700">
        {label}
      </label>
      <input
        id={id}
        readOnly
        value={value}
        className="mt-1.5 w-full cursor-default rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none"
      />
    </div>
  );
}

export function PerfilClient({ email, role, organizationName, lastSignIn, profile, lgpd }: PerfilClientProps) {
  const [tab, setTab] = useState<Tab>('DADOS');
  const name = profile?.fullName ?? email;

  const tabs: Array<[Tab, string, React.ReactNode]> = [
    ['DADOS', 'Dados pessoais', <IconUsers key="i" size={20} />],
    ['PRIVACIDADE', 'Privacidade', <IconShield key="i" size={20} />],
    ['SEGURANCA', 'Segurança', <IconLock key="i" size={20} />],
  ];

  return (
    <div className="space-y-4 lg:space-y-6">
      <div className="max-lg:hidden">
        <h1 className="ui-page-title">Perfil e configurações</h1>
        <p className="ui-page-description">Gerencie suas informações e preferências.</p>
      </div>

      <Card className="flex items-center gap-4 p-4 lg:gap-6 lg:p-6">
        <span
          aria-hidden="true"
          className="inline-flex size-18 shrink-0 items-center justify-center rounded-full bg-blue-700 text-2xl lg:size-24 lg:text-3xl font-bold text-white"
        >
          {initialsOf(name)}
        </span>
        <div className="min-w-0 border-slate-200 wrap-break-word lg:border-l lg:pl-6">
          <p className="text-xl lg:text-2xl font-extrabold tracking-tight text-slate-900">{name}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 lg:gap-3">
            <Pill tone="blue" icon={<IconUsers size={14} />}>
              {ROLE_LABELS[role] ?? role}
            </Pill>
            <span className="inline-flex items-center gap-1.5 text-sm text-slate-600">
              <IconBuilding size={16} /> Empresa:{' '}
              <strong className="text-slate-900">{profile?.companyName ?? organizationName}</strong>
            </span>
          </div>
        </div>
      </Card>

      <div
        role="tablist"
        aria-label="Seções do perfil"
        className="ui-tab-list max-lg:rounded-2xl max-lg:border max-lg:bg-white max-lg:flex-col max-lg:items-stretch max-lg:gap-0 max-lg:divide-y max-lg:divide-slate-100 max-lg:p-2"
      >
        {tabs.map(([key, label, icon]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`aba-${key}`}
            aria-selected={tab === key}
            aria-controls="painel-perfil"
            onClick={() => setTab(key)}
            className="ui-tab max-lg:min-h-14 max-lg:gap-3 max-lg:text-base max-lg:font-medium"
          >
            {icon}
            <span className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              {label}
              {key === 'PRIVACIDADE' && lgpd && lgpd.consentStatus !== 'GRANTED' ? (
                <span className="lg:hidden">
                  <Pill tone="rose">Biometria não autorizada</Pill>
                </span>
              ) : null}
            </span>
            <IconChevronRight size={20} className={`shrink-0 transition lg:hidden ${tab === key ? 'rotate-90' : ''}`} />
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
        <div id="painel-perfil" role="tabpanel" aria-labelledby={`aba-${tab}`}>
          {tab === 'DADOS' ? (
            <Card className="p-4 lg:p-6">
              <h2 className="flex items-center gap-3 text-lg font-bold text-slate-900">
                <IconUsers className="text-blue-600" /> Dados pessoais
              </h2>
              {profile ? (
                <div className="mt-5 space-y-4">
                  <ReadOnlyField id="perfil-nome" label="Nome completo" value={profile.fullName} />
                  <ReadOnlyField id="perfil-email" label="E-mail" value={email} />
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <ReadOnlyField id="perfil-cpf" label="CPF" value={formatCpf(profile.cpf)} />
                    <ReadOnlyField id="perfil-matricula" label="Matrícula" value={profile.registration ?? '—'} />
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <ReadOnlyField id="perfil-unidade" label="Unidade" value={profile.branchName} />
                    <ReadOnlyField id="perfil-admissao" label="Admissão" value={formatShortDate(profile.admissionDate)} />
                  </div>
                  <ReadOnlyField id="perfil-jornada" label="Jornada" value={profile.scheduleName} />
                  <p className="flex items-start gap-3 rounded-xl bg-blue-50 px-4 py-3 text-sm text-slate-700">
                    <IconInfo size={20} className="mt-px shrink-0 text-blue-600" />
                    Seus dados (nome, CPF, matrícula, unidade e jornada) são mantidos pelo RH e não podem ser
                    alterados aqui. Se algo estiver errado, fale com o RH.
                  </p>
                </div>
              ) : (
                <div className="mt-5 space-y-4">
                  <ReadOnlyField id="perfil-email" label="E-mail" value={email} />
                  <p className="text-sm text-slate-500">
                    Seu usuário não tem cadastro de colaborador nesta organização.
                  </p>
                </div>
              )}
            </Card>
          ) : null}

          {tab === 'PRIVACIDADE' ? (
            <Card className="p-4 lg:p-6">
              <h2 className="flex items-center gap-3 text-lg font-bold text-slate-900">
                <IconShield className="text-blue-600" /> Como seus dados são usados
              </h2>
              <ul className="mt-5 space-y-3 text-sm leading-relaxed text-slate-600">
                <li>
                  <strong className="text-slate-800">Marcações de ponto:</strong> guardadas sem possibilidade de
                  alteração, como exige a Portaria 671/2021. Correções entram como ajustes aprovados, e a marcação
                  original continua registrada.
                </li>
                <li>
                  <strong className="text-slate-800">Localização:</strong> o GPS só é pedido na tela de registrar
                  ponto, e só quando a sua filial usa GPS para comprovar o local da batida.
                </li>
                <li>
                  <strong className="text-slate-800">Rede da empresa:</strong> quando a filial usa a rede como
                  comprovação, o endereço de rede da batida é conferido com as redes cadastradas.
                </li>
                <li>
                  <strong className="text-slate-800">Biometria:</strong> só é usada no totem com o seu
                  consentimento. Ao revogar, o modelo biométrico é apagado do banco.
                </li>
              </ul>
            </Card>
          ) : null}

          {tab === 'SEGURANCA' ? (
            <Card className="p-4 lg:p-6">
              <h2 className="flex items-center gap-3 text-lg font-bold text-slate-900">
                <IconLock className="text-blue-600" /> Acesso à conta
              </h2>
              <div className="mt-5 space-y-4">
                <ReadOnlyField id="seg-email" label="E-mail de acesso" value={email} />
                <ReadOnlyField id="seg-org" label="Organização ativa" value={organizationName} />
                <ReadOnlyField
                  id="seg-ultimo"
                  label="Último acesso"
                  value={
                    lastSignIn
                      ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(
                          new Date(lastSignIn),
                        )
                      : '—'
                  }
                />
                <p className="text-sm text-slate-500">Para sair, use o menu com o seu nome no topo da página ou, no celular, o botão Mais.</p>
              </div>
            </Card>
          ) : null}
        </div>

        <div className="space-y-4 lg:space-y-6">
          {lgpd ? (
            <>
              {/* No celular, o consentimento fica dentro da seção Privacidade. */}
              <div className={tab === 'PRIVACIDADE' ? '' : 'max-lg:hidden'}>
                <BiometricConsentCard
                  employeeId={lgpd.employeeId}
                  consentStatus={lgpd.consentStatus}
                  grantedAt={lgpd.grantedAt}
                  revokedAt={lgpd.revokedAt}
                  termVersion={lgpd.termVersion}
                  termText={lgpd.termText}
                />
              </div>
              <KioskPinCard />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
