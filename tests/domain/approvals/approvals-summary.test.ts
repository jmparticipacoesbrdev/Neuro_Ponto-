import { describe, expect, it } from 'vitest';
import {
  buildExportHistory,
  buildPendingQueue,
  filterPendingQueue,
  summarizeApprovalsCounts,
  type ExportHistoryEntry,
  type PendingApprovalItem,
} from '@/domain/approvals/approvals-summary';

describe('Domínio Aprovações Unificadas & Histórico de Exportações', () => {
  const sampleAdjustments: PendingApprovalItem[] = [
    {
      kind: 'ADJUSTMENT',
      id: 'adj-1',
      employeeId: 'emp-1',
      employeeName: 'João Silva',
      employeeCpf: '12345678909',
      branchId: 'branch-a',
      branchName: 'Matriz SP',
      createdAt: '2026-12-16T10:00:00.000Z',
      summary: 'Inclusão de batida em 2026-12-15',
      reason: 'Esqueci de bater na saída',
      status: 'PENDING',
    },
    {
      kind: 'ADJUSTMENT',
      id: 'adj-2',
      employeeId: 'emp-2',
      employeeName: 'Maria Souza',
      employeeCpf: '98765432100',
      branchId: 'branch-b',
      branchName: 'Filial RJ',
      createdAt: '2026-12-14T08:00:00.000Z',
      summary: 'Abono em 2026-12-13',
      reason: 'Atestado médico',
      status: 'PENDING',
    },
  ];

  const sampleVacations: PendingApprovalItem[] = [
    {
      kind: 'VACATION',
      id: 'vac-1',
      employeeId: 'emp-1',
      employeeName: 'João Silva',
      employeeCpf: '12345678909',
      branchId: 'branch-a',
      branchName: 'Matriz SP',
      createdAt: '2026-12-15T12:00:00.000Z',
      summary: 'Férias 2027-01-10 a 2027-01-24 (15 dias)',
      reason: 'Descanso anual',
      status: 'PENDING',
    },
  ];

  it('ordena a fila unificada por antiguidade (mais antigo primeiro) e calcula contadores', () => {
    const queue = buildPendingQueue(sampleAdjustments, sampleVacations);
    expect(queue.map((i) => i.id)).toEqual(['adj-2', 'vac-1', 'adj-1']);

    const counts = summarizeApprovalsCounts({
      pendingAdjustments: 2,
      pendingVacations: 1,
      unsignedTimesheets: 4,
    });
    expect(counts).toEqual({
      pendingAdjustments: 2,
      pendingVacations: 1,
      unsignedTimesheets: 4,
      totalPendingReviews: 3,
      totalActionable: 7,
    });
  });

  it('filtra fila pendente por filial, tipo e busca por nome/CPF', () => {
    const queue = buildPendingQueue(sampleAdjustments, sampleVacations);

    expect(
      filterPendingQueue(queue, { branchId: 'branch-a', kind: 'ALL', query: '' }).map((i) => i.id),
    ).toEqual(['vac-1', 'adj-1']);

    expect(
      filterPendingQueue(queue, { branchId: 'ALL', kind: 'VACATION', query: '' }).map((i) => i.id),
    ).toEqual(['vac-1']);

    expect(
      filterPendingQueue(queue, { branchId: 'ALL', kind: 'ALL', query: '987654' }).map((i) => i.id),
    ).toEqual(['adj-2']);

    expect(
      filterPendingQueue(queue, { branchId: 'ALL', kind: 'ALL', query: 'joao' }).map((i) => i.id),
    ).toEqual(['vac-1', 'adj-1']);
  });

  it('consolida e ordena histórico unificado de exportações (Folha + Fiscal) do mais recente ao mais antigo', () => {
    const payroll: ExportHistoryEntry[] = [
      {
        id: 'exp-p1',
        category: 'PAYROLL',
        format: 'CSV',
        referenceLabel: '2026-11',
        companyName: 'Empresa Alpha',
        actorLabel: 'rh@neuroponto.local',
        exportedAt: '2026-12-16T14:00:00.000Z',
        fileHash: 'a'.repeat(64),
        recordCount: 12,
      },
    ];
    const fiscal: ExportHistoryEntry[] = [
      {
        id: 'exp-f1',
        category: 'FISCAL',
        format: 'AFD',
        referenceLabel: '2026-11-01 a 2026-11-30',
        companyName: 'Empresa Alpha',
        actorLabel: 'rh@neuroponto.local',
        exportedAt: '2026-12-17T09:00:00.000Z',
        fileHash: 'b'.repeat(64),
        recordCount: 240,
      },
    ];

    const history = buildExportHistory(payroll, fiscal);
    expect(history.map((h) => h.id)).toEqual(['exp-f1', 'exp-p1']);
  });
});
