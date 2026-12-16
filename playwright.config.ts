import { defineConfig, devices } from '@playwright/test';

const PORT = 3100;

// Pre-requisito: `node scripts/e2e-prepare.mjs` (feito por `npm run test:e2e`).
// Execucao serial: as tabelas sao append-only e ha debounce de 60s por colaborador,
// entao os fluxos compartilham o estado do seed em ordem deterministica.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'chromium',
      testMatch: /.*\.spec\.ts/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `npm run build && npx next start -p ${PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: 'ignore',
    stderr: 'pipe',
    // Regra "zero service_role no runtime": em produção o servidor não sobe com a chave.
    // Valor vazio impede o Next de carregá-la do .env.local (o verificador do E2E a lê à parte).
    env: { SUPABASE_SERVICE_ROLE_KEY: '' },
  },
});
