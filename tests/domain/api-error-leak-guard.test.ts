import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// A04-01: trava de regressão. Nenhuma rota de API pode colocar a mensagem crua de um erro
// no corpo da resposta. A exceção são erros tipados com texto público controlado, e só
// dentro do ramo `instanceof` que os identifica.
const API_DIR = join(process.cwd(), 'src/app/api');
const TYPED_PUBLIC_ERRORS = ['TotemServiceError', 'PayrollDataError'];
const LEAK = /message:[^\n]*\b(?:error|err|e)\.message\b/;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routeFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('rotas de API não repassam mensagens de erro', () => {
  it('nenhum `message: error.message` fora de erros tipados com texto público', () => {
    const leaks: string[] = [];
    for (const file of routeFiles(API_DIR)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!LEAK.test(line)) return;
        const guard = lines.slice(Math.max(0, i - 3), i).join('\n');
        const typed = TYPED_PUBLIC_ERRORS.some((cls) => guard.includes(`instanceof ${cls}`));
        if (!typed) leaks.push(`${relative(process.cwd(), file)}:${i + 1}`);
      });
    }
    expect(leaks).toEqual([]);
  });

  it('a trava reconhece o padrão proibido', () => {
    expect(LEAK.test("return NextResponse.json({ message: error.message }, { status: 422 });")).toBe(true);
    expect(LEAK.test("{ code, message: mapped?.message ?? error.message },")).toBe(true);
    expect(LEAK.test("return apiErrorResponse(error, '/api/x');")).toBe(false);
  });
});
