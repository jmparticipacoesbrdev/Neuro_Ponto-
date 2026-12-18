import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, readBodyWithLimit } from '@/lib/read-body';

// A04-02: o limite vale durante a leitura, mesmo sem Content-Length declarado.
function chunkedRequest(chunks: number, chunkSize: number) {
  let sent = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunks) return controller.close();
      sent += 1;
      controller.enqueue(new Uint8Array(chunkSize).fill(0x61));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request('http://localhost/api/csp-report', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
  return { request, sent: () => sent, cancelled: () => cancelled };
}

describe('readBodyWithLimit', () => {
  it('lê corpos dentro do limite', async () => {
    const { request } = chunkedRequest(4, 1024);
    expect(await readBodyWithLimit(request, 64 * 1024)).toHaveLength(4096);
  });

  it('interrompe ao passar do limite sem ler o restante e cancela o stream', async () => {
    const big = chunkedRequest(1000, 16 * 1024); // 16 MiB anunciados em partes, sem Content-Length
    await expect(readBodyWithLimit(big.request, 64 * 1024)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(big.sent()).toBeLessThanOrEqual(6);
    expect(big.cancelled()).toBe(true);
  });

  it('corpo ausente vira texto vazio; UTF-8 é decodificado', async () => {
    expect(await readBodyWithLimit(new Request('http://localhost/', { method: 'POST' }), 10)).toBe('');
    const utf8 = new Request('http://localhost/', { method: 'POST', body: 'ação' });
    expect(await readBodyWithLimit(utf8, 64)).toBe('ação');
  });
});
