import type { SupabaseClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { X509Certificate } from 'node:crypto';
import { expect, vi } from 'vitest';
import { sha256 } from '@/domain/fiscal/common';

// Isolated PKI for cryptographic regression only. Never use these credentials outside Vitest.
export async function withFiscalFixture(
  test: (verify: (archive: Buffer, txt: string) => string) => Promise<void>,
) {
  const cwd = mkdtempSync(join(tmpdir(), 'np-fixture-'));
  const path = (name: string) => join(cwd, name);
  const ssl = (...args: string[]) => execFileSync('openssl', args, { cwd, stdio: 'pipe' });
  try {
    writeFileSync(path('index'), '');
    writeFileSync(path('serial'), '0100\n');
    writeFileSync(
      path('config'),
      `[ca]
default_ca = local
[local]
database=index
new_certs_dir=.
certificate=ca.pem
private_key=ca.key
serial=serial
default_md=sha256
default_crl_days=1
default_days=1
policy=policy
x509_extensions=leaf
[policy]
commonName=supplied
[leaf]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
`,
    );
    ssl(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=Local test CA',
      '-keyout',
      'ca.key',
      '-out',
      'ca.pem',
      '-addext',
      'basicConstraints=critical,CA:true',
    );
    ssl(
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=Local test:11144477735',
      '-keyout',
      'leaf.key',
      '-out',
      'leaf.csr',
    );
    ssl('ca', '-batch', '-config', 'config', '-notext', '-in', 'leaf.csr', '-out', 'leaf.pem');
    ssl('ca', '-config', 'config', '-gencrl', '-out', 'crl.pem');
    const fingerprint = new X509Certificate(readFileSync(path('leaf.pem'))).fingerprint256;
    for (const prefix of ['REP', 'PTRP']) {
      vi.stubEnv(prefix + '_DEVELOPER_ID', '11144477735');
      vi.stubEnv(prefix + '_CERT_PEM', path('leaf.pem'));
      vi.stubEnv(prefix + '_CERT_SHA256', fingerprint);
      vi.stubEnv(prefix + '_KEY_PEM', path('leaf.key'));
      vi.stubEnv(prefix + '_CHAIN_PEM', path('ca.pem'));
      vi.stubEnv(prefix + '_PASSWORD_FILE', undefined);
    }
    writeFileSync(path('document'), 'local-test-only');
    vi.stubEnv('REP_INPI_DOCUMENT', path('document'));
    vi.stubEnv('REP_INPI', 'BR 51 2022 123456-7');
    vi.stubEnv('PTRP_DEVELOPER_NAME', 'Teste Local');
    vi.stubEnv('PTRP_DEVELOPER_EMAIL', 'local@example.test');
    vi.stubEnv('FISCAL_TIME_ZONE', 'America/Campo_Grande');
    vi.stubEnv('ICP_BRASIL_ROOTS_PEM', path('ca.pem'));
    vi.stubEnv('ICP_BRASIL_CRL_PEM', path('crl.pem'));
    await test((archive, txt) => {
      writeFileSync(path('result.zip'), archive);
      execFileSync('unzip', ['-oq', 'result.zip'], { cwd });
      const verify = () =>
        ssl(
          'cms',
          '-verify',
          '-cades',
          '-binary',
          '-inform',
          'DER',
          '-in',
          txt + '.p7s',
          '-content',
          txt,
          '-CAfile',
          'ca.pem',
          '-purpose',
          'any',
        );
      const bytes = readFileSync(path(txt));
      expect(sha256(verify())).toBe(sha256(bytes));
      writeFileSync(path(txt), Buffer.concat([bytes, Buffer.from('x')]));
      expect(verify).toThrow();
      return bytes.toString('latin1');
    });
    ssl('ca', '-config', 'config', '-revoke', 'leaf.pem');
    ssl('ca', '-config', 'config', '-gencrl', '-out', 'crl.pem');
    const { signedArchive, fiscalConfig } = await import('@/infrastructure/fiscal/sign');
    await expect(
      signedArchive({ filename: 'REVOKED.txt', bytes: Buffer.from('x') }, fiscalConfig('AFD')),
    ).rejects.toThrow(/Assinatura indisponível/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
}

export async function enrollFixture(
  db: SupabaseClient,
  organizationId: string,
  companyId: string,
  userId: string,
) {
  const result = await db.from('rep_registrations').insert({
    organization_id: organizationId,
    company_id: companyId,
    inpi: '5120221234567',
    inpi_document_sha256: sha256(Buffer.from('local-test-only')),
    developer_id: '11144477735',
    ptrp_developer_id: '11144477735',
    service_location: 'Unidade teste',
    zone: 'America/Sao_Paulo',
    verified_from: '2026-01-01',
    registered_by: userId,
  });
  expect(result.error).toBeNull();
}
