import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'dotenv';

// Segunda réplica do mesmo build standalone (A04-04, A07-03), com o ambiente do webServer
// do playwright.config.ts e sem service_role. Quem chama encerra com stop().
export const APP = 'http://127.0.0.1:3100';

export interface Replica {
  url: string;
  stop: () => void;
}

export async function startReplica(port = 3101): Promise<Replica> {
  const localEnv = existsSync('.env.local') ? parse(readFileSync('.env.local', 'utf8')) : {};
  const url = `http://127.0.0.1:${port}`;
  let log = '';
  const child: ChildProcess = spawn(process.execPath, ['.next/standalone/server.js'], {
    env: {
      ...process.env,
      ...localEnv,
      SUPABASE_SERVICE_ROLE_KEY: '',
      NODE_ENV: 'production',
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      // Em produção as réplicas ficam atrás da mesma origem pública; aqui cada uma tem a sua.
      APP_ORIGINS: `${APP},${url}`,
      // Igual ao webServer: 1 proxy confiável, independente do .env.local de desenvolvimento.
      TRUSTED_PROXY_COUNT: '1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr?.on('data', (chunk: Buffer) => { log += chunk.toString('utf8'); });
  const stop = () => { if (child.exitCode === null) child.kill('SIGTERM'); };
  const deadline = Date.now() + 30_000;
  for (;;) {
    const ok = await fetch(`${url}/api/health?probe=live`).then((r) => r.ok, () => false);
    if (ok) return { url, stop };
    if (Date.now() > deadline || child.exitCode !== null) {
      stop();
      throw new Error(`réplica ${port} não subiu: ${log.slice(-500)}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}
