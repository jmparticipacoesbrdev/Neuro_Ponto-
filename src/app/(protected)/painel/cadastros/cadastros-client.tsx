'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatCnpj, formatCpf } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';
import { VerificacaoClient } from './verificacao-client';

interface DirectoryView {
  companies: Array<{
    id: string;
    legalName: string;
    tradeName: string;
    cnpj: string;
    active: boolean;
  }>;
  branches: Array<{
    id: string;
    companyId: string;
    name: string;
    timezone: string;
    latitude: number | null;
    longitude: number | null;
    geofenceRadiusMeters: number | null;
    geofenceMode: 'STRICT' | 'AUDIT' | 'NONE';
    verificationMethods: Array<'GPS' | 'NETWORK' | 'QR'>;
    networks: Array<{ id: string; cidr: string; label: string | null }>;
    active: boolean;
  }>;
  schedules: Array<{
    id: string;
    name: string;
    scheduleType: '5x2' | '6x1' | '12x36' | 'flexible';
    dailyExpectedMinutes: number;
    breakMinutes: number;
    entryTime: string | null;
    exitTime: string | null;
    active: boolean;
  }>;
  employees: Array<{
    id: string;
    companyId: string;
    branchId: string;
    workScheduleId: string;
    userId: string | null;
    fullName: string;
    cpf: string;
    admissionDate: string;
    terminatedAt: string | null;
    geofenceModeOverride: 'STRICT' | 'AUDIT' | 'NONE' | null;
    verificationMethodsOverride: Array<'GPS' | 'NETWORK' | 'QR'> | null;
    active: boolean;
  }>;
}

type TabKey = 'employees' | 'companies' | 'branches' | 'schedules';

export function CadastrosClient({
  directory,
  currentIp,
}: {
  directory: DirectoryView;
  currentIp: string | null;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<TabKey>('employees');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [inviteModal, setInviteModal] = useState<{
    employeeName: string;
    link: string;
    expiresAt: string;
  } | null>(null);

  // Forms state
  const [compLegal, setCompLegal] = useState('');
  const [compTrade, setCompTrade] = useState('');
  const [compCnpj, setCompCnpj] = useState('');

  const [brCompanyId, setBrCompanyId] = useState(directory.companies[0]?.id ?? '');
  const [brName, setBrName] = useState('');
  const [brTz, setBrTz] = useState('America/Sao_Paulo');
  const [brMode, setBrMode] = useState<'STRICT' | 'AUDIT' | 'NONE'>('AUDIT');
  const [brChannels, setBrChannels] = useState<'ALL' | 'TOTEM_ONLY' | 'WEB_TOTEM'>('ALL');
  const [brLat, setBrLat] = useState('');
  const [brLng, setBrLng] = useState('');
  const [brRadius, setBrRadius] = useState('150');
  const [brMethods, setBrMethods] = useState<Array<'GPS' | 'NETWORK' | 'QR'>>(['GPS', 'QR']);
  // Coordenadas só são exigidas quando o GPS é um dos métodos.
  const brUsesGps = brMode !== 'NONE' && brMethods.includes('GPS');

  const [schName, setSchName] = useState('');
  const [schType, setSchType] = useState<'5x2' | '6x1' | '12x36' | 'flexible'>('5x2');
  const [schExpected, setSchExpected] = useState('480');
  const [schBreak, setSchBreak] = useState('60');
  const [dsr, setDsr] = useState('');
  const [breakStart, setBreakStart] = useState('');
  const [breakEnd, setBreakEnd] = useState('');
  const [schEntry, setSchEntry] = useState('08:00');
  const [schExit, setSchExit] = useState('17:00');
  const [schAnchor, setSchAnchor] = useState('2026-12-01');
  const [schBreakMode12x36, setSchBreakMode12x36] = useState<'TAKEN' | 'INDEMNIFIED'>('TAKEN');

  const [empBranchId, setEmpBranchId] = useState(directory.branches[0]?.id ?? '');
  const [empScheduleId, setEmpScheduleId] = useState(directory.schedules[0]?.id ?? '');
  const [empName, setEmpName] = useState('');
  const [registration, setRegistration] = useState('');
  const [empCpf, setEmpCpf] = useState('');
  const [empAdmission, setEmpAdmission] = useState('2026-12-15');
  const [empQuery, setEmpQuery] = useState('');
  const [empFilter, setEmpFilter] = useState<'ALL' | 'APP' | 'TOTEM' | 'INACTIVE'>('ALL');

  async function callApi(url: string, method: 'POST' | 'PATCH', body: unknown, okText: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro na operacao.' });
        return false;
      }
      setFeedback({ kind: 'ok', text: okText });
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCompany(e: FormEvent) {
    e.preventDefault();
    const ok = await callApi(
      '/api/admin/companies',
      'POST',
      { legalName: compLegal, tradeName: compTrade, cnpj: compCnpj },
      'Empresa cadastrada com sucesso.',
    );
    if (ok) {
      setCompLegal('');
      setCompTrade('');
      setCompCnpj('');
    }
  }

  async function handleCreateBranch(e: FormEvent) {
    e.preventDefault();
    if (brMode !== 'NONE' && brMethods.length === 0) {
      setFeedback({ kind: 'err', text: 'Escolha ao menos um método de comprovação de local.' });
      return;
    }
    const ok = await callApi(
      '/api/admin/branches',
      'POST',
      {
        companyId: brCompanyId,
        name: brName,
        timezone: brTz,
        geofenceMode: brMode,
        latitude: brUsesGps ? Number(brLat) : null,
        longitude: brUsesGps ? Number(brLng) : null,
        geofenceRadiusMeters: brUsesGps ? Number(brRadius) : null,
        punchVerificationMethods: brMode === 'NONE' ? [] : brMethods,
        allowedPunchChannels:
          brChannels === 'TOTEM_ONLY'
            ? ['TOTEM']
            : brChannels === 'WEB_TOTEM'
              ? ['WEB', 'TOTEM']
              : ['WEB', 'MOBILE', 'TOTEM'],
      },
      'Filial cadastrada com sucesso.',
    );
    if (ok) {
      setBrName('');
    }
  }

  async function handleCreateSchedule(e: FormEvent) {
    e.preventDefault();
    const config =
      schType === '12x36'
        ? {
            anchorDate: schAnchor,
            breakMode: schBreakMode12x36,
            nightExtensionEnabled: false,
            minIntrajornadaMinutes: 60,
          }
        : {
            workDays: schType === '6x1' ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5],
            nightExtensionEnabled: true,
            minIntrajornadaMinutes: 60,
          };

    const ok = await callApi(
      '/api/admin/schedules',
      'POST',
      {
        name: schName,
        scheduleType: schType,
        dailyExpectedMinutes:
          schType === '12x36'
            ? schBreakMode12x36 === 'INDEMNIFIED'
              ? 720
              : 660
            : Number(schExpected),
        breakMinutes:
          schType === '12x36' ? (schBreakMode12x36 === 'INDEMNIFIED' ? 0 : 60) : Number(schBreak),
        entryTime: schEntry,
        exitTime: schExit,
        config: {
          ...config,
          ...(dsr !== '' && schType !== '12x36' ? { dsrWeekday: Number(dsr) } : {}),
          ...(breakStart && breakEnd && schType !== 'flexible'
            ? { breakStartTime: breakStart, breakEndTime: breakEnd }
            : {}),
        },
      },
      'Escala criada com sucesso.',
    );
    if (ok) {
      setSchName('');
    }
  }

  async function handleCreateEmployee(e: FormEvent) {
    e.preventDefault();
    const branch = directory.branches.find((b) => b.id === empBranchId);
    if (!branch) {
      setFeedback({ kind: 'err', text: 'Selecione uma filial valida.' });
      return;
    }

    const ok = await callApi(
      '/api/admin/employees',
      'POST',
      {
        companyId: branch.companyId,
        branchId: branch.id,
        workScheduleId: empScheduleId,
        fullName: empName,
        cpf: empCpf,
        esocialRegistration: registration.trim() || null,
        admissionDate: empAdmission,
      },
      'Colaborador pre-cadastrado com sucesso. Gere um link de convite para ativar o login.',
    );
    if (ok) {
      setEmpName('');
      setEmpCpf('');
      setRegistration('');
    }
  }

  async function handleGenerateInvite(employeeId: string, employeeName: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId, expiresHours: 72 }),
      });
      const payload = (await res.json().catch(() => null)) as {
        invitation?: { token: string; expires_at: string };
        message?: string;
      } | null;

      if (!res.ok || !payload?.invitation) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro ao gerar convite.' });
        return;
      }

      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setInviteModal({
        employeeName,
        link: `${origin}/ativar?token=${payload.invitation.token}`,
        expiresAt: payload.invitation.expires_at,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeactivateEmployee(employeeId: string) {
    const today = new Date().toISOString().slice(0, 10);
    await callApi(
      '/api/admin/employees',
      'PATCH',
      { id: employeeId, active: false, terminatedAt: today },
      'Colaborador desligado (historico preservado para auditoria e eventual recontratacao).',
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 text-sm font-medium">
        {(
          [
            { key: 'employees', label: `Colaboradores (${directory.employees.length})` },
            { key: 'companies', label: `Empresas (${directory.companies.length})` },
            { key: 'branches', label: `Filiais (${directory.branches.length})` },
            { key: 'schedules', label: `Escalas (${directory.schedules.length})` },
          ] as Array<{ key: TabKey; label: string }>
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => {
              setTab(item.key);
              setFeedback(null);
            }}
            className={`rounded-lg px-3.5 py-2 ${
              tab === item.key
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {inviteModal && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5 text-sm text-indigo-950">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-semibold">
                Link de ativacao gerado para {inviteModal.employeeName} (exibido uma unica vez)
              </p>
              <p className="mt-1 break-all rounded-lg bg-white p-2.5 font-mono text-xs text-slate-800">
                {inviteModal.link}
              </p>
              <p className="mt-1 text-xs text-indigo-800">
                O colaborador precisara confirmar o proprio CPF ao ativar. Expira em{' '}
                {inviteModal.expiresAt}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setInviteModal(null)}
              className="rounded-md border border-indigo-300 bg-white px-2.5 py-1 text-xs font-medium text-indigo-800"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* TAB: COLABORADORES */}
      {tab === 'employees' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateEmployee}
            className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-3"
          >
            <h2 className="text-base font-semibold text-slate-900 sm:col-span-3">
              Pre-cadastrar Colaborador (user_id NULL ate ativacao por convite)
            </h2>
            <input
              aria-label="Nome completo do colaborador"
              required
              placeholder="Nome completo"
              value={empName}
              onChange={(e) => setEmpName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              aria-label="CPF do colaborador (11 dígitos)"
              required
              placeholder="CPF (11 digitos)"
              value={empCpf}
              onChange={(e) => setEmpCpf(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <input
              aria-label="Matrícula eSocial"
              placeholder="Matrícula eSocial (múltiplos vínculos)"
              maxLength={30}
              value={registration}
              onChange={(e) => setRegistration(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              aria-label="Data de admissão"
              required
              type="date"
              value={empAdmission}
              onChange={(e) => setEmpAdmission(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              aria-label="Filial do colaborador"
              required
              value={empBranchId}
              onChange={(e) => setEmpBranchId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {directory.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  Filial: {b.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Escala de trabalho do colaborador"
              required
              value={empScheduleId}
              onChange={(e) => setEmpScheduleId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {directory.schedules.map((s) => (
                <option key={s.id} value={s.id}>
                  Escala: {s.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              Cadastrar Colaborador
            </button>
          </form>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            {/* Busca e filtros rapidos de equipe (Fase 5D) */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['ALL', `Todos (${directory.employees.length})`],
                    ['APP', `Com App (${directory.employees.filter((e) => e.active && e.userId).length})`],
                    ['TOTEM', `Somente Totem (${directory.employees.filter((e) => e.active && !e.userId).length})`],
                    ['INACTIVE', `Inativos (${directory.employees.filter((e) => !e.active).length})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setEmpFilter(key)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      empFilter === key
                        ? 'bg-indigo-700 text-white'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                aria-label="Buscar colaborador por nome ou CPF"
                type="text"
                value={empQuery}
                onChange={(e) => setEmpQuery(e.target.value)}
                placeholder="Buscar nome ou CPF..."
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Colaborador</th>
                  <th className="px-4 py-3">CPF</th>
                  <th className="px-4 py-3">Admissao</th>
                  <th className="px-4 py-3">Vinculo Auth</th>
                  <th className="px-4 py-3">Acoes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {directory.employees
                  .filter((emp) => {
                    if (empFilter === 'APP' && (!emp.active || !emp.userId)) return false;
                    if (empFilter === 'TOTEM' && (!emp.active || emp.userId)) return false;
                    if (empFilter === 'INACTIVE' && emp.active) return false;
                    if (empQuery.trim().length > 0) {
                      const q = empQuery.trim().toLowerCase();
                      const d = empQuery.replace(/\D/g, '');
                      const byName = emp.fullName.toLowerCase().includes(q);
                      const byCpf = d.length > 0 && emp.cpf.includes(d);
                      if (!byName && !byCpf) return false;
                    }
                    return true;
                  })
                  .map((emp) => (
                  <tr key={emp.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {emp.fullName}
                      {!emp.active && (
                        <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-[11px] text-slate-600">
                          Desligado
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {formatCpf(emp.cpf)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {emp.admissionDate}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {emp.userId ? (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
                          Conta ativa
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                          Sem login (Pre-cadastro)
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        {emp.active && !emp.userId && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleGenerateInvite(emp.id, emp.fullName)}
                            className="rounded-md bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                          >
                            Gerar Link de Convite
                          </button>
                        )}
                        {emp.active && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeactivateEmployee(emp.id)}
                            className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                          >
                            Desligar
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: EMPRESAS */}
      {tab === 'companies' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateCompany}
            className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-4"
          >
            <input
              aria-label="Razão social da empresa"
              required
              placeholder="Razao Social"
              value={compLegal}
              onChange={(e) => setCompLegal(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              aria-label="Nome fantasia da empresa"
              required
              placeholder="Nome Fantasia"
              value={compTrade}
              onChange={(e) => setCompTrade(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              aria-label="CNPJ da empresa (14 dígitos)"
              required
              placeholder="CNPJ (14 digitos)"
              value={compCnpj}
              onChange={(e) => setCompCnpj(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Nova Empresa (CNPJ)
            </button>
          </form>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Razao Social</th>
                  <th className="px-4 py-3">Fantasia</th>
                  <th className="px-4 py-3">CNPJ</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {directory.companies.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{c.legalName}</td>
                    <td className="px-4 py-3 text-slate-700">{c.tradeName}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {formatCnpj(c.cnpj)}
                    </td>
                    <td className="px-4 py-3 text-xs">{c.active ? 'Ativa' : 'Inativa'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: FILIAIS */}
      {tab === 'branches' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateBranch}
            className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-3"
          >
            <select
              aria-label="Empresa da filial"
              required
              value={brCompanyId}
              onChange={(e) => setBrCompanyId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {directory.companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.tradeName} ({formatCnpj(c.cnpj)})
                </option>
              ))}
            </select>
            <input
              aria-label="Nome da filial"
              required
              placeholder="Nome da Filial"
              value={brName}
              onChange={(e) => setBrName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              aria-label="Fuso horário IANA da filial"
              required
              placeholder="Timezone IANA"
              value={brTz}
              onChange={(e) => setBrTz(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <select
              aria-label="Modo da cerca eletrônica"
              value={brMode}
              onChange={(e) => setBrMode(e.target.value as 'STRICT' | 'AUDIT' | 'NONE')}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="STRICT">Cerca STRICT (bloqueia)</option>
              <option value="AUDIT">Cerca AUDIT (audita)</option>
              <option value="NONE">Sem cerca (NONE)</option>
            </select>
            <select
              aria-label="Canais de ponto permitidos"
              value={brChannels}
              onChange={(e) =>
                setBrChannels(e.target.value as 'ALL' | 'TOTEM_ONLY' | 'WEB_TOTEM')
              }
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="ALL">Canais: Web + App + Totem</option>
              <option value="WEB_TOTEM">Canais: Web + Totem</option>
              <option value="TOTEM_ONLY">Canais: Somente Totem</option>
            </select>
            {brMode !== 'NONE' && (
              <fieldset className="sm:col-span-3 flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800">
                <legend className="px-1 text-xs font-medium text-slate-600">
                  Comprovação de local (basta um)
                </legend>
                {(
                  [
                    ['GPS', 'GPS'],
                    ['NETWORK', 'Rede da empresa'],
                    ['QR', 'QR Code do totem'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={brMethods.includes(key)}
                      onChange={() =>
                        setBrMethods((prev) =>
                          prev.includes(key) ? prev.filter((m) => m !== key) : [...prev, key],
                        )
                      }
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
            )}
            {brUsesGps && (
              <>
                <input
                  aria-label="Latitude da filial"
                  required
                  type="number"
                  step="any"
                  placeholder="Latitude (ex: -23.5614)"
                  value={brLat}
                  onChange={(e) => setBrLat(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                <input
                  aria-label="Longitude da filial"
                  required
                  type="number"
                  step="any"
                  placeholder="Longitude (ex: -46.6558)"
                  value={brLng}
                  onChange={(e) => setBrLng(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                <input
                  aria-label="Raio da cerca eletrônica em metros"
                  required
                  type="number"
                  min={10}
                  placeholder="Raio em metros"
                  value={brRadius}
                  onChange={(e) => setBrRadius(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                {/* Preview visual SVG da cerca eletronica (100% local, sem afrouxar CSP) */}
                <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 text-xs text-slate-800">
                  <div className="flex items-center gap-3">
                    <svg
                      width="56"
                      height="56"
                      viewBox="0 0 56 56"
                      aria-hidden="true"
                      className="shrink-0"
                    >
                      <circle cx="28" cy="28" r="24" fill="#e0e7ff" stroke="#4338ca" strokeWidth="1.5" strokeDasharray="3 2" />
                      <circle cx="28" cy="28" r="5" fill="#4338ca" />
                    </svg>
                    <div>
                      <p className="font-semibold text-indigo-950">
                        Preview da Cerca Eletrônica ({brMode})
                      </p>
                      <p className="font-mono text-[11px] text-slate-700">
                        Centro: {brLat || '—'}, {brLng || '—'} · Raio: {brRadius || '—'}m
                      </p>
                    </div>
                  </div>
                  {brLat && brLng ? (
                    <a
                      href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(brLat)}&mlon=${encodeURIComponent(brLng)}#map=17/${encodeURIComponent(brLat)}/${encodeURIComponent(brLng)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 font-semibold text-indigo-800 hover:bg-indigo-100"
                    >
                      Abrir no OpenStreetMap ↗
                    </a>
                  ) : null}
                </div>
              </>
            )}
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Nova Filial
            </button>
          </form>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Filial</th>
                  <th className="px-4 py-3">Fuso</th>
                  <th className="px-4 py-3">Modo Cerca</th>
                  <th className="px-4 py-3">Coordenadas / Raio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {directory.branches.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{b.name}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{b.timezone}</td>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-800">
                      {b.geofenceMode}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {b.latitude !== null
                        ? `${b.latitude}, ${b.longitude} (${b.geofenceRadiusMeters}m)`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <VerificacaoClient
            branches={directory.branches}
            employees={directory.employees}
            currentIp={currentIp}
          />
        </div>
      )}

      {/* TAB: ESCALAS */}
      {tab === 'schedules' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateSchedule}
            className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-3"
          >
            <input
              aria-label="Nome da escala"
              required
              placeholder="Nome da Escala"
              value={schName}
              onChange={(e) => setSchName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              aria-label="Tipo de escala"
              value={schType}
              onChange={(e) => {
                setSchType(e.target.value as '5x2' | '6x1' | '12x36' | 'flexible');
                setDsr('');
                setBreakStart('');
                setBreakEnd('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="5x2">5x2</option>
              <option value="6x1">6x1</option>
              <option value="12x36">12x36</option>
              <option value="flexible">Flexivel</option>
            </select>
            {schType === '12x36' ? (
              <>
                <input
                  aria-label="Data âncora do ciclo 12x36"
                  type="date"
                  value={schAnchor}
                  onChange={(e) => setSchAnchor(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <select
                  aria-label="Modo de intervalo da escala 12x36"
                  value={schBreakMode12x36}
                  onChange={(e) => setSchBreakMode12x36(e.target.value as 'TAKEN' | 'INDEMNIFIED')}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="TAKEN">Intervalo Gozado (660m + 60m)</option>
                  <option value="INDEMNIFIED">Intervalo Indenizado (720m)</option>
                </select>
              </>
            ) : (
              <>
                <input
                  aria-label="Minutos previstos por dia"
                  type="number"
                  placeholder="Minutos previstos/dia (ex: 480)"
                  value={schExpected}
                  onChange={(e) => setSchExpected(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  aria-label="Intervalo em minutos"
                  type="number"
                  placeholder="Intervalo em min (ex: 60)"
                  value={schBreak}
                  onChange={(e) => setSchBreak(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </>
            )}
            {schType === 'flexible' && (
              <p className="text-xs text-slate-600">
                Escala flexível: informe um horário de referência. Ele não altera o cálculo e é
                exigido no Arquivo Eletrônico de Jornada (AEJ).
              </p>
            )}
            <input
              aria-label="Horário de entrada"
              type="time"
              required
              value={schEntry}
              onChange={(e) => setSchEntry(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              aria-label="Horário de saída"
              type="time"
              required
              value={schExit}
              onChange={(e) => setSchExit(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            {schType !== 'flexible' && (
              <>
                <label className="text-xs text-slate-600">
                  Início do intervalo fixo (se houver)
                  <input
                    type="time"
                    value={breakStart}
                    required={!!breakEnd}
                    onChange={(e) => setBreakStart(e.target.value)}
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="text-xs text-slate-600">
                  Fim do intervalo fixo (se houver)
                  <input
                    type="time"
                    value={breakEnd}
                    required={!!breakStart}
                    onChange={(e) => setBreakEnd(e.target.value)}
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
              </>
            )}
            {schType !== '12x36' && (
              <select
                aria-label="Descanso semanal remunerado"
                value={dsr}
                onChange={(e) => setDsr(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">DSR sem dia fixo</option>
                <option value="0">DSR aos domingos</option>
                {schType !== '6x1' && <option value="6">DSR aos sábados</option>}
              </select>
            )}
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Nova Escala
            </button>
          </form>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Escala</th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Horario</th>
                  <th className="px-4 py-3">Previsto / Intervalo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {directory.schedules.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{s.name}</td>
                    <td className="px-4 py-3 font-mono text-xs">{s.scheduleType}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {s.entryTime ? `${s.entryTime} - ${s.exitTime}` : 'Sem horário de referência'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {s.dailyExpectedMinutes}m / {s.breakMinutes}m
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
