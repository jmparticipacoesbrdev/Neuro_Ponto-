// Completa o build standalone (.next/standalone) com os assets estáticos, como o
// Dockerfile faz: o server.js autocontido não copia .next/static nem public/.
import { cpSync, existsSync, rmSync } from 'node:fs';

const target = '.next/standalone';
if (!existsSync(`${target}/server.js`)) {
  throw new Error('Build standalone ausente: rode npm run build (output: standalone).');
}
rmSync(`${target}/.next/static`, { recursive: true, force: true });
cpSync('.next/static', `${target}/.next/static`, { recursive: true });
if (existsSync('public')) cpSync('public', `${target}/public`, { recursive: true });
console.log('[standalone] assets copiados.');
