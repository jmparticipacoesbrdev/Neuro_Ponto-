import { existsSync, readFileSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { parse } from 'dotenv';

const PORT = 3100;

// O servidor standalone (o mesmo da imagem Docker) não lê .env*: as variáveis de
// runtime vêm do .env.local, exceto a service_role ("zero service_role no runtime").
const localEnv = existsSync('.env.local') ? parse(readFileSync('.env.local', 'utf8')) : {};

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
    // Sem transições: o axe mede cores já no estado final (globals.css respeita a preferência).
    reducedMotion: 'reduce',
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
    command: 'npm run build && node scripts/prepare-standalone.mjs && node .next/standalone/server.js',
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: 'ignore',
    stderr: 'pipe',
    // Regra "zero service_role no runtime": em produção o servidor não sobe com a chave
    // (o verificador do E2E a lê à parte, direto do .env.local).
    env: {
      ...localEnv,
      SUPABASE_SERVICE_ROLE_KEY: '',
      // A04-03: origem pública aceita nas gravações (obrigatória em produção).
      APP_ORIGINS: `http://127.0.0.1:${PORT}`,
      // Os testes de rate limit simulam IPs pelo X-Forwarded-For (1 proxy confiável), mesmo
      // que o .env.local de desenvolvimento use outro valor.
      TRUSTED_PROXY_COUNT: '1',
      NODE_ENV: 'production',
      PORT: String(PORT),
      HOSTNAME: '127.0.0.1',
    },
  },
});
