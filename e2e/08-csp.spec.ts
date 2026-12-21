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
    await expect(page.getByRole('button', { name: 'Registrar ponto', exact: true })).toBeEnabled();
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

test.describe('coletor de violações (report-to / report-uri)', () => {
  test('respostas anunciam o endpoint de relatório', async ({ request }) => {
    const res = await request.get('/login');
    const csp = res.headers()['content-security-policy'];
    expect(csp).toContain('report-to csp-endpoint');
    expect(csp).toContain('report-uri /api/csp-report');
    expect(res.headers()['reporting-endpoints']).toBe(
      'csp-endpoint="http://127.0.0.1:3100/api/csp-report"',
    );
  });

  test.describe('no navegador', () => {
    test.use({ storageState: USERS.joao.storage });

    test('Chrome gera o relatório csp-violation do XSS bloqueado para o endpoint do coletor', async ({ page }) => {
      type Report = { type: string; destination: string; status: string; body: Record<string, unknown> };
      const cdp = await page.context().newCDPSession(page);
      const reports: Report[] = [];
      cdp.on('Network.reportingApiReportAdded', (e: { report: Report }) => reports.push(e.report));
      await cdp.send('Network.enable');
      await cdp.send('Network.enableReportingApi', { enable: true });

      await page.goto('/ponto');
      await expect(page.getByRole('button', { name: 'Registrar ponto', exact: true })).toBeEnabled();
      await page.evaluate(() => {
        const holder = document.createElement('div');
        holder.innerHTML = '<img src="data:image/gif;base64,R0lGODlh" onerror="window.__xss = true">';
        document.body.appendChild(holder);
      });

      // O Chrome aceita Reporting-Endpoints + report-to e enfileira o relatório para o coletor.
      // (A entrega é feita em lote pelo serviço de rede, sem prazo garantido; o contrato
      // HTTP do /api/csp-report é verificado nos testes acima.)
      await expect
        .poll(() => reports.find((r) => r.type === 'csp-violation')?.destination, { timeout: 15_000 })
        .toBe('csp-endpoint');
      const report = reports.find((r) => r.type === 'csp-violation')!;
      expect(report.body.effectiveDirective).toBe('script-src-attr');
    });
  });

  test('aceita os formatos legado e Reporting API sem sessão', async ({ request }) => {
    const legacy = await request.post('/api/csp-report', {
      headers: { 'Content-Type': 'application/csp-report' },
      data: JSON.stringify({
        'csp-report': {
          'document-uri': 'http://127.0.0.1:3100/ativar?token=segredo',
          'blocked-uri': 'inline',
          'violated-directive': 'script-src-attr',
          disposition: 'enforce',
        },
      }),
    });
    expect(legacy.status()).toBe(204);

    const modern = await request.post('/api/csp-report', {
      headers: { 'Content-Type': 'application/reports+json' },
      data: JSON.stringify([
        {
          type: 'csp-violation',
          age: 0,
          url: 'http://127.0.0.1:3100/ponto',
          body: {
            documentURL: 'http://127.0.0.1:3100/ponto',
            blockedURL: 'https://evil.example/x.js',
            effectiveDirective: 'script-src-elem',
            disposition: 'enforce',
          },
        },
      ]),
    });
    expect(modern.status()).toBe(204);
  });

  test('recusa content-type errado, corpo inválido e corpo grande demais', async ({ request }) => {
    const wrongType = await request.post('/api/csp-report', {
      headers: { 'Content-Type': 'text/plain' },
      data: '{}',
    });
    expect(wrongType.status()).toBe(415);

    const garbage = await request.post('/api/csp-report', {
      headers: { 'Content-Type': 'application/csp-report' },
      data: '{"csp-report": "não é objeto"}',
    });
    expect(garbage.status()).toBe(400);

    const notJson = await request.post('/api/csp-report', {
      headers: { 'Content-Type': 'application/reports+json' },
      data: 'isso não é json',
    });
    expect(notJson.status()).toBe(400);

    const huge = await request.post('/api/csp-report', {
      headers: { 'Content-Type': 'application/reports+json' },
      data: JSON.stringify([{ type: 'csp-violation', body: { pad: 'x'.repeat(70 * 1024) } }]),
    });
    expect(huge.status()).toBe(413);
  });
});

test('coletor aplica rate limit por IP (30/min) com Retry-After, sem afetar outro IP', async ({ request }) => {
  const send = (ip: string) =>
    request.post('/api/csp-report', {
      headers: { 'Content-Type': 'application/csp-report', 'X-Forwarded-For': ip },
      data: JSON.stringify({
        'csp-report': { 'document-uri': 'http://127.0.0.1:3100/ponto', 'blocked-uri': 'inline', 'violated-directive': 'script-src-attr' },
      }),
    });

  const flooder = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
  for (let i = 0; i < 30; i++) {
    expect((await send(flooder)).status()).toBe(204);
  }
  const limited = await send(flooder);
  expect(limited.status()).toBe(429);
  expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);

  expect((await send('198.51.100.20')).status()).toBe(204);
});
