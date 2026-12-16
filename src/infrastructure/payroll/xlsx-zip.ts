import 'server-only';
import { strToU8, zipSync, type Zippable } from 'fflate';

/** Compacta as partes OOXML geradas pelo domínio em um pacote .xlsx (ZIP/DEFLATE). */
export function zipXlsxParts(parts: Record<string, string>): Uint8Array {
  const files: Zippable = {};
  // [Content_Types].xml primeiro: alguns leitores esperam essa ordem.
  const names = Object.keys(parts).sort((a, b) =>
    a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : a.localeCompare(b),
  );
  for (const name of names) {
    files[name] = [strToU8(parts[name]!), { level: 6 }];
  }
  return zipSync(files, { mtime: new Date('2026-01-01T00:00:00Z') });
}
