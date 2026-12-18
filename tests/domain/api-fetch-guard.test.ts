import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, setConfirmedOrg } from '@/lib/api-fetch';

// A02-04: as telas da área protegida só chamam a API por apiFetch, que declara a organização
// confirmada nas gravações. Um `fetch(` direto escaparia da trava de duas abas.
const PROTECTED_DIR = join(process.cwd(), 'src/app/(protected)');
const RAW_FETCH = /(?<![\w.])fetch\(/;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? tsxFiles(path) : path.endsWith('.tsx') ? [path] : [];
  });
}

describe('área protegida usa apiFetch', () => {
  it('nenhum fetch( direto nos componentes da área protegida', () => {
    const raw: string[] = [];
    for (const file of tsxFiles(PROTECTED_DIR)) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (RAW_FETCH.test(line)) raw.push(`${relative(process.cwd(), file)}:${i + 1}`);
      });
    }
    expect(raw).toEqual([]);
  });
});

describe('apiFetch', () => {
  const calls: { url: string; headers: Headers }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers) });
    return new Response('{}');
  });
  afterEach(() => {
    calls.length = 0;
    setConfirmedOrg(null);
  });

  it('gravações levam a organização confirmada; leituras e troca de organização não', async () => {
    setConfirmedOrg('org-a');
    await apiFetch('/api/notices', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    await apiFetch('/api/panel/live-status');
    await apiFetch('/api/active-org', { method: 'POST' });
    expect(calls.map((c) => [c.url, c.headers.get('x-active-org')])).toEqual([
      ['/api/notices', 'org-a'],
      ['/api/panel/live-status', null],
      ['/api/active-org', null],
    ]);
    expect(calls[0]!.headers.get('content-type')).toBe('application/json');
  });

  it('sem organização confirmada, não envia o cabeçalho', async () => {
    await apiFetch('/api/notices', { method: 'POST' });
    expect(calls[0]!.headers.get('x-active-org')).toBeNull();
  });
});
