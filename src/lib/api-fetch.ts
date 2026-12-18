import { ACTIVE_ORG_HEADER } from './active-org';

// A02-04: toda chamada do navegador a /api passa por aqui. Nas gravações, envia a organização
// confirmada quando a página foi exibida; se outra aba trocou a organização, o servidor recusa
// com 409 ORG_CHANGED em vez de gravar na organização errada.
let confirmedOrgId: string | null = null;

/** Chamado pelo layout protegido a cada render, com a organização ativa confirmada. */
export function setConfirmedOrg(organizationId: string | null) {
  confirmedOrgId = organizationId;
}

const READ_METHODS = new Set(['GET', 'HEAD']);

export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (confirmedOrgId && !READ_METHODS.has(method) && input !== '/api/active-org') {
    headers.set(ACTIVE_ORG_HEADER, confirmedOrgId);
  }
  return fetch(input, { ...init, headers });
}
