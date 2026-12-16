import 'server-only';
import { X509Certificate, createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { getServerEnv } from '@/infrastructure/config/env';
import { check, field, FiscalError, idType, inpiNumber, sha256 } from '@/domain/fiscal/common';

const run = promisify(execFile);
export type Kind = 'AFD' | 'AEJ';
export function fiscalConfig(kind: Kind) {
  const env = (name: string) => {
    const v = process.env[name]?.trim();
    check(v, 'Configuração fiscal incompleta. Verifique ' + name + '.');
    return v;
  };
  const path = (name: string) => {
    const v = env(name);
    check(isAbsolute(v), 'Configure um caminho absoluto para ' + name + '.');
    return v;
  };
  const prefix = kind === 'AFD' ? 'REP' : 'PTRP';
  const developer = env(prefix + '_DEVELOPER_ID');
  idType(developer);
  const inpi = inpiNumber(env('REP_INPI'));
  const certificateHash = env(prefix + '_CERT_SHA256')
    .replace(/:/g, '')
    .toLowerCase();
  check(/^[0-9a-f]{64}$/.test(certificateHash), 'Impressão digital do certificado inválida.');
  return {
    inpi,
    developer,
    certificateHash,
    inpiDocument: path('REP_INPI_DOCUMENT'),
    developerName: kind === 'AEJ' ? field(env('PTRP_DEVELOPER_NAME'), 150) : '',
    email: kind === 'AEJ' ? field(env('PTRP_DEVELOPER_EMAIL'), 50) : '',
    certificate: path(prefix + '_CERT_PEM'),
    key: path(prefix + '_KEY_PEM'),
    chain: path(prefix + '_CHAIN_PEM'),
    trust: path('ICP_BRASIL_ROOTS_PEM'),
    crls: path('ICP_BRASIL_CRL_PEM'),
    passwordFile: process.env[prefix + '_PASSWORD_FILE'],
    zone: env('FISCAL_TIME_ZONE'),
  };
}

export async function checkRegistrationDocument(path: string, expected: string) {
  const document = await readFile(path).catch(() => null);
  check(
    document && document.length && sha256(document) === expected,
    'Certificado de registro do INPI ausente ou divergente do documento conferido.',
  );
}

export function auditProof(userId: string, manifest: string) {
  let key: string | undefined;
  try {
    key = getServerEnv().closureHmacKey;
  } catch {
    key = undefined;
  }
  check(key, 'Chave de auditoria indisponível.');
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update('fiscal-v1|' + userId + '|' + manifest)
    .digest('hex');
}

export async function signedArchive(
  file: { filename: string; bytes: Buffer },
  config: ReturnType<typeof fiscalConfig>,
) {
  const { certificate, key, chain, trust, crls, passwordFile, certificateHash } = config;
  const { filename, bytes } = file;
  check(/^[A-Z0-9_-]+\.txt$/.test(filename), 'Nome fiscal inválido.');
  const dir = await mkdtemp(join(tmpdir(), 'np-sign-'));
  const options = {
    cwd: dir,
    timeout: 30000,
    env: { NODE_ENV: process.env.NODE_ENV, PATH: '/usr/bin:/bin', LANG: 'C' },
  };
  try {
    const signer = new X509Certificate(await readFile(certificate));
    check(
      sha256(signer.raw) === certificateHash && !signer.ca,
      'Certificado divergente do cadastro.',
    );
    const subjectId = signer.subject.match(/(?:^|\n)CN=.*:(\d{11}|\d{14})(?:\n|$)/)?.[1];
    check(subjectId === config.developer, 'Titular do certificado divergente do desenvolvedor.');
    const ca = ['-CAfile', trust, '-no-CApath', '-no-CAstore', '-purpose', 'any'];
    await run(
      'openssl',
      ['verify', ...ca, '-crl_check_all', '-CRLfile', crls, '-untrusted', chain, certificate],
      options,
    );
    await writeFile(join(dir, filename), bytes, { mode: 0o600 });
    const p7s = filename + '.p7s';
    await run(
      'openssl',
      [
        'cms',
        '-sign',
        '-binary',
        '-cades',
        '-md',
        'sha256',
        '-nosmimecap',
        '-signer',
        certificate,
        '-inkey',
        key,
        '-passin',
        passwordFile ? 'file:' + passwordFile : 'pass:',
        '-certfile',
        chain,
        '-in',
        filename,
        '-outform',
        'DER',
        '-out',
        p7s,
      ],
      options,
    );
    await run(
      'openssl',
      [
        'cms',
        '-verify',
        '-binary',
        '-cades',
        ...ca,
        '-inform',
        'DER',
        '-in',
        p7s,
        '-content',
        filename,
        '-out',
        'verified.bin',
        '-signer',
        'verified.pem',
      ],
      options,
    );
    const verified = new X509Certificate(await readFile(join(dir, 'verified.pem')));
    check(
      sha256(verified.raw) === certificateHash &&
        (await readFile(join(dir, 'verified.bin'))).equals(bytes),
      'Falha na conferência da assinatura.',
    );
    await run('zip', ['-q', '-X', 'signed.zip', filename, p7s], options);
    return {
      archive: await readFile(join(dir, 'signed.zip')),
      signatureHash: sha256(await readFile(join(dir, p7s))),
    };
  } catch (error) {
    if (error instanceof FiscalError) throw error;
    throw new FiscalError(
      'Assinatura indisponível. Confira certificado, cadeia ICP-Brasil, validade, revogação e chave.',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
