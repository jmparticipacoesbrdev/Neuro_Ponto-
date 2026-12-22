// Gera a abertura animada e a tela "sem conexão" (com o endereço do servidor) e sincroniza os projetos nativos.
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolveServerUrl } from './server-url.mjs';

const root = new URL('../', import.meta.url);
const { origin } = resolveServerUrl();
const html = readFileSync(new URL('resources/error.html', root), 'utf8').replaceAll('__SERVER_URL__', origin);
mkdirSync(new URL('www/', root), { recursive: true });
// O Capacitor exige um index.html, mesmo abrindo um servidor remoto.
for (const name of ['error.html', 'index.html']) writeFileSync(new URL(`www/${name}`, root), html);
// A fonte vai embutida: um arquivo local não pode carregar outro ao lado.
const font = readFileSync(new URL('resources/fonts/figtree-latin.woff2', root)).toString('base64');
const splash = readFileSync(new URL('resources/splash.html', root), 'utf8').replace('__FONT__', font);
writeFileSync(new URL('www/splash.html', root), splash);

console.log(`Servidor do app: ${origin}`);
// Sincronizar o iOS exige criar links simbólicos, que o Windows bloqueia; o iOS só compila no Mac.
const platform = process.platform === 'darwin' ? '' : ' android';
execSync(`npx cap sync${platform}`, { cwd: root, stdio: 'inherit' });
