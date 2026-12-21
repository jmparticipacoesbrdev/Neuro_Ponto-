'use client';

import { inputClass } from '@/components/ui';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-fetch';

type Method = 'GPS' | 'NETWORK' | 'QR';

const METHODS: Array<{ key: Method; label: string; hint: string }> = [
  { key: 'GPS', label: 'GPS', hint: 'Localização do aparelho dentro do raio da filial.' },
  { key: 'NETWORK', label: 'Rede da empresa', hint: 'Batida feita pela internet (Wi-Fi/cabo) do escritório.' },
  { key: 'QR', label: 'QR Code do totem', hint: 'Funcionário escaneia o QR rotativo exibido no totem.' },
];

const METHOD_LABEL: Record<Method, string> = { GPS: 'GPS', NETWORK: 'Rede', QR: 'QR' };

interface BranchView {
  id: string;
  name: string;
  geofenceMode: 'STRICT' | 'AUDIT' | 'NONE';
  latitude: number | null;
  verificationMethods: Method[];
  networks: Array<{ id: string; cidr: string; label: string | null }>;
  active: boolean;
}

interface EmployeeView {
  id: string;
  fullName: string;
  branchId: string;
  verificationMethodsOverride: Method[] | null;
  active: boolean;
}

interface VerificacaoClientProps {
  branches: BranchView[];
  employees: EmployeeView[];
  currentIp: string | null;
}

function toggle(list: Method[], method: Method): Method[] {
  const next = list.includes(method) ? list.filter((m) => m !== method) : [...list, method];
  return METHODS.map((m) => m.key).filter((m) => next.includes(m));
}

export function VerificacaoClient({ branches, employees, currentIp }: VerificacaoClientProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [draftMethods, setDraftMethods] = useState<Record<string, Method[]>>(() =>
    Object.fromEntries(branches.map((b) => [b.id, b.verificationMethods])),
  );
  const [netInput, setNetInput] = useState<Record<string, { cidr: string; label: string }>>({});
  const [overrideDraft, setOverrideDraft] = useState<Record<string, Method[] | null>>(() =>
    Object.fromEntries(employees.map((e) => [e.id, e.verificationMethodsOverride])),
  );

  async function send(url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, okText: string) {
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
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro na operação.' });
        return false;
      }
      setFeedback({ kind: 'ok', text: okText });
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function saveBranchMethods(branch: BranchView) {
    const methods = draftMethods[branch.id] ?? [];
    if (branch.geofenceMode !== 'NONE' && methods.length === 0) {
      setFeedback({ kind: 'err', text: 'Escolha ao menos um método, ou mude a filial para "Sem cerca (NONE)".' });
      return;
    }
    await send(
      '/api/admin/branches',
      'PATCH',
      { id: branch.id, punchVerificationMethods: methods },
      `Métodos da filial ${branch.name} atualizados.`,
    );
  }

  async function addNetwork(e: FormEvent, branch: BranchView) {
    e.preventDefault();
    const input = netInput[branch.id] ?? { cidr: '', label: '' };
    const ok = await send(
      '/api/admin/branch-networks',
      'POST',
      { branchId: branch.id, cidr: input.cidr, label: input.label || null },
      `Rede adicionada à filial ${branch.name}.`,
    );
    if (ok) setNetInput((prev) => ({ ...prev, [branch.id]: { cidr: '', label: '' } }));
  }

  async function saveOverride(employee: EmployeeView) {
    const value = overrideDraft[employee.id] ?? null;
    if (value !== null && value.length === 0) {
      setFeedback({ kind: 'err', text: 'Escolha ao menos um método na exceção, ou volte para "Herdar da filial".' });
      return;
    }
    await send(
      '/api/admin/employees',
      'PATCH',
      { id: employee.id, punchVerificationMethodsOverride: value },
      `Exceção de ${employee.fullName} atualizada.`,
    );
  }

  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const activeBranches = branches.filter((b) => b.active);
  const activeEmployees = employees.filter((e) => e.active);

  return (
    <section
      aria-labelledby="verificacao-titulo"
      className="space-y-5 ui-surface p-5"
    >
      <div>
        <h2 id="verificacao-titulo" className="text-base font-semibold text-slate-900">
          Comprovação de local da batida
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Escolha como o funcionário comprova que está na filial ao bater o ponto pelo celular ou computador.
          Basta um dos métodos marcados conferir. Se nenhum conferir, o modo da cerca decide: STRICT recusa a
          batida e AUDIT registra com alerta.
        </p>
        {currentIp ? (
          <p className="mt-2 text-xs text-slate-500">
            Seu IP público agora: <span className="font-mono text-slate-800">{currentIp}</span>. Se você está
            no escritório, este é o IP da rede da filial.
          </p>
        ) : null}
      </div>

      {feedback && (
        <div
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {activeBranches.map((branch) => {
          const methods = draftMethods[branch.id] ?? [];
          const dirty = methods.join() !== branch.verificationMethods.join();
          const input = netInput[branch.id] ?? { cidr: '', label: '' };
          return (
            <div key={branch.id} className="rounded-xl border border-slate-200 p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{branch.name}</h3>
                <span className="font-mono text-xs text-slate-500">{branch.geofenceMode}</span>
              </div>

              {branch.geofenceMode === 'NONE' ? (
                <p className="mt-2 text-xs text-slate-500">
                  Filial sem cerca (NONE): a comprovação de local está dispensada.
                </p>
              ) : (
                <fieldset className="mt-3 space-y-2">
                  <legend className="sr-only">Métodos aceitos na filial {branch.name}</legend>
                  {METHODS.map((m) => {
                    const gpsWithoutCoords = m.key === 'GPS' && branch.latitude === null;
                    return (
                      <label key={m.key} className="flex items-start gap-2 text-sm text-slate-800">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={methods.includes(m.key)}
                          disabled={busy || (gpsWithoutCoords && !methods.includes('GPS'))}
                          onChange={() =>
                            setDraftMethods((prev) => ({ ...prev, [branch.id]: toggle(methods, m.key) }))
                          }
                        />
                        <span>
                          <span className="font-medium">{m.label}</span>
                          <span className="block text-xs text-slate-500">
                            {gpsWithoutCoords ? 'Cadastre as coordenadas da filial para usar o GPS.' : m.hint}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                  <button
                    type="button"
                    disabled={busy || !dirty}
                    onClick={() => void saveBranchMethods(branch)}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    Salvar métodos
                  </button>
                </fieldset>
              )}

              {(methods.includes('NETWORK') || branch.networks.length > 0) && (
                <div className="mt-4 border-t border-slate-100 pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Redes da empresa</p>
                  {methods.includes('NETWORK') && branch.networks.length === 0 ? (
                    <p className="mt-1 text-xs text-amber-700">
                      Nenhuma rede cadastrada: o método “Rede da empresa” ainda não comprova nenhuma batida.
                    </p>
                  ) : null}
                  <ul className="mt-2 space-y-1">
                    {branch.networks.map((n) => (
                      <li key={n.id} className="flex items-center justify-between gap-2 text-sm">
                        <span>
                          <span className="font-mono text-slate-800">{n.cidr}</span>
                          {n.label ? <span className="ml-2 text-xs text-slate-500">{n.label}</span> : null}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void send('/api/admin/branch-networks', 'DELETE', { id: n.id }, 'Rede removida.')
                          }
                          className="rounded-md border border-slate-300 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100"
                        >
                          Remover
                        </button>
                      </li>
                    ))}
                  </ul>
                  <form onSubmit={(e) => void addNetwork(e, branch)} className="mt-2 flex flex-wrap gap-2">
                    <input
                      aria-label={`IP ou faixa da rede da filial ${branch.name}`}
                      required
                      placeholder="IP ou faixa (ex.: 200.10.20.0/24)"
                      value={input.cidr}
                      onChange={(e) =>
                        setNetInput((prev) => ({ ...prev, [branch.id]: { ...input, cidr: e.target.value } }))
                      }
                      className={`${inputClass} sm:w-auto min-w-0 flex-1 font-mono`}
                    />
                    <input
                      aria-label={`Descrição da rede da filial ${branch.name}`}
                      placeholder="Descrição (opcional)"
                      value={input.label}
                      onChange={(e) =>
                        setNetInput((prev) => ({ ...prev, [branch.id]: { ...input, label: e.target.value } }))
                      }
                      className={`${inputClass} sm:w-auto w-40`}
                    />
                    {currentIp ? (
                      <button
                        type="button"
                        onClick={() =>
                          setNetInput((prev) => ({ ...prev, [branch.id]: { ...input, cidr: currentIp } }))
                        }
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100"
                      >
                        Usar meu IP
                      </button>
                    ) : null}
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-900"
                    >
                      Adicionar
                    </button>
                  </form>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div>
        <h3 className="text-sm font-semibold text-slate-900">Exceções por funcionário</h3>
        <p className="mt-1 text-xs text-slate-600">
          Para quem trabalha em outro local (externo, home office), defina métodos próprios. Os demais seguem a filial.
        </p>
        <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200" role="region" aria-label="Verificações de cadastro" tabIndex={0}>
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Funcionário</th>
                <th className="px-3 py-2">Filial</th>
                <th className="px-3 py-2">Métodos</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeEmployees.map((emp) => {
                const draft = overrideDraft[emp.id] ?? null;
                const dirty = JSON.stringify(draft) !== JSON.stringify(emp.verificationMethodsOverride);
                return (
                  <tr key={emp.id}>
                    <td className="px-3 py-2 font-medium text-slate-900">{emp.fullName}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{branchName.get(emp.branchId) ?? '—'}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-800">
                        <label className="flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={draft === null}
                            onChange={(e) =>
                              setOverrideDraft((prev) => ({
                                ...prev,
                                [emp.id]: e.target.checked
                                  ? null
                                  : (branches.find((b) => b.id === emp.branchId)?.verificationMethods ?? ['GPS']),
                              }))
                            }
                          />
                          Herdar da filial
                        </label>
                        {draft !== null &&
                          METHODS.map((m) => (
                            <label key={m.key} className="flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={draft.includes(m.key)}
                                onChange={() =>
                                  setOverrideDraft((prev) => ({ ...prev, [emp.id]: toggle(draft, m.key) }))
                                }
                              />
                              {METHOD_LABEL[m.key]}
                            </label>
                          ))}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        disabled={busy || !dirty}
                        onClick={() => void saveOverride(emp)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        Salvar
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
