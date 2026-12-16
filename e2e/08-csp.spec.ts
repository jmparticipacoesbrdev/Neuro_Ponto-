import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, USERS } from './support/users';

// CSP com nonce por requisição (src/middleware.ts + src/lib/csp.ts).
// Toda a suíte E2E já roda sob esta política; aqui verificamos o contrato em si.

function nonceFrom(csp: string | undefined): string {
  const match = csp?.match(/'nonce-([A-Za-z0-9+/=]+)'/);
  expect(match, `CSP sem nonce: ${csp}`).not.toBeNull();
  return match![1]!;
}

async function trackCspViolations(page: Page): Promise<() => Promise<string[]>> {
  const consoleViolations: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) {
      consoleViolations.push(msg.text());
    }
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return async () => {
    const fromPage = await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    );
    return [...fromPage, ...consoleViolations];
  };
}

test('cabeçalho CSP traz nonce novo a cada requisição e restringe scripts', async ({ request }) => {
  const a = await request.get('/login');
  const b = await request.get('/login');
  const cspA = a.headers()['content-security-policy'];
  expect(cspA).toContain("'strict-dynamic'");
  expect(cspA).not.toContain("'unsafe-inline' 'strict-dynamic'");
  expect(cspA).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'(;|$)/);
  expect(cspA).toContain("frame-ancestors 'none'");
  expect(cspA).toContain("object-src 'none'");
  expect(nonceFrom(cspA)).not.toBe(nonceFrom(b.headers()['content-security-policy']));
});

test('todos os <script> do HTML usam o nonce da própria resposta (inclusive /totem)', async ({ request }) => {
  for (const path of ['/login', '/totem']) {
    const res = await request.get(path);
    const nonce = nonceFrom(res.headers()['content-security-policy']);
    const html = await res.text();
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) {
      expect(tag, `${path}: ${tag}`).toContain(`nonce="${nonce}"`);
    }
  }
});

test('login e navegação do RH funcionam sem nenhuma violação de CSP', async ({ page }) => {
  const violations = await trackCspViolations(page);

  await page.goto('/login');
  await page.getByLabel('E-mail').fill(USERS.hr.email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/painel$/);
  await page.getByRole('button', { name: 'Atualizar' }).click();

  for (const path of ['/painel/totens', '/painel/avisos', '/painel/fechamento']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }
  expect(await violations()).toEqual([]);
});

test.describe('colaborador', () => {
  test.use({ storageState: USERS.joao.storage });

  test('/ponto e /totem hidratam sem violação e script injetado sem nonce é bloqueado', async ({ page }) => {
    const violations = await trackCspViolations(page);

    await page.goto('/ponto');
    await expect(page.getByRole('button', { name: 'Registrar Ponto Agora' })).toBeEnabled();
    await page.goto('/totem');
    await expect(page.getByLabel('Chave do Dispositivo (X-Totem-Device-Key)')).toBeVisible();
    expect(await violations()).toEqual([]);

    // Simula um XSS real: HTML injetado com handler inline (sem nonce) não pode executar.
    // (Não usamos page.evaluate para criar <script>: o DevTools ignora a CSP e, com
    // 'strict-dynamic', scripts criados por código confiável são propositalmente permitidos.)
    const executed = await page.evaluate(async () => {
      const w = window as unknown as { __xss?: boolean };
      const holder = document.createElement('div');
      holder.innerHTML = '<img src="data:image/gif;base64,R0lGODlh" onerror="window.__xss = true">';
      document.body.appendChild(holder);
      await new Promise((r) => setTimeout(r, 200));
      return w.__xss === true;
    });
    expect(executed).toBe(false);
    expect((await violations()).some((v) => v.startsWith('script-src'))).toBe(true);
  });
});
