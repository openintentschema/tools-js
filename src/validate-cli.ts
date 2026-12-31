// Command line interface: ois validate FILE...

import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { TrustMaterial } from '@sigstore/verify';

import { parseSigner, signature, unmet } from './expectations.ts';
import { loadTrustedRoots } from './keyless.ts';
import { ProfileError, resolveProfile } from './profiles.ts';
import { type Identity, oneLine, type Result, result } from './report.ts';
import { toSarif } from './sarif.ts';
import { loadTrustedKeys, SigningError, type TrustedKey } from './signing.ts';
import { validate } from './validator.ts';

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  stdin: () => string;
  version: string;
}

const EXIT_CONFORMS = 0;
const EXIT_VIOLATION = 1;
const EXIT_USAGE = 2;
const FORMATS = ['text', 'json', 'sarif'];
const USAGE = `usage: ois validate [-h] [--format {text,json,sarif}] [--trusted-key KEY]
                    [--trusted-root FILE] [--profile PROFILE]
                    [--signer SIGNER] [--artifact FILE]
                    FILE [FILE ...]

Validate OIS records, bundles and Quality Passports.

positional arguments:
  FILE                  JSON file, or - for stdin

options:
  -h, --help            show this help message and exit
  --format {text,json,sarif}
  --trusted-key KEY     public key (PEM) to verify signatures; a directory of
                        *.pub files, or KEYID=FILE
  --trusted-root FILE   Sigstore trusted root (JSON, or JSON lines from gh
                        attestation trusted-root)
  --profile PROFILE     also check this profile, by URI or name
                        (regulated/v0.3, autonomy/v0.2); records may list it
                        too
  --signer SIGNER       who has to have signed: ISSUER=SUBJECT of a
                        certificate, or a key id; each one given has to
  --artifact FILE       a file the passport has to name by its digest; needs
                        --signer, because anyone can write a passport about a
                        file
`;

export function main(argv: string[], io: Io): number {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    io.err(`${USAGE.split('\n\n')[0]}\nois validate: error: ${(error as Error).message}\n`);
    return EXIT_USAGE;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(USAGE);
    return EXIT_CONFORMS;
  }
  const format = values.format ?? 'text';
  if (!FORMATS.includes(format) || !positionals.length) {
    const problem = positionals.length
      ? `argument --format: invalid choice: '${format}' (choose from ${FORMATS.join(', ')})`
      : 'the following arguments are required: FILE';
    io.err(`${USAGE.split('\n\n')[0]}\nois validate: error: ${problem}\n`);
    return EXIT_USAGE;
  }

  if (values.artifact && !values.signer) {
    io.err(`${USAGE.split('\n\n')[0]}\nois validate: error: --artifact needs --signer\n`);
    return EXIT_USAGE;
  }

  let signers: Identity[];
  let artifacts: Map<string, string>;
  let profiles: string[];
  let trustedKeys: TrustedKey[];
  let trustedRoots: TrustMaterial[];
  try {
    signers = (values.signer ?? []).map(parseSigner);
    artifacts = new Map((values.artifact ?? []).map((path) => [shown(path), sha256(path)]));
    profiles = (values.profile ?? []).map(resolveProfile);
    trustedKeys = loadTrustedKeys(values['trusted-key'] ?? []);
    trustedRoots = loadTrustedRoots(values['trusted-root'] ?? []);
  } catch (error) {
    if (!(error instanceof SigningError || error instanceof ProfileError || isFileError(error))) {
      throw error;
    }
    io.err(`${oneLine(`ois validate: ${(error as Error).message}`)}\n`);
    return EXIT_USAGE;
  }

  const results = new Map<string, [string, Result]>();
  for (const name of positionals) {
    let text: string;
    try {
      text = name === '-' ? io.stdin() : readFileSync(name, 'utf8');
    } catch (error) {
      io.err(`${oneLine(`ois validate: ${name}: ${(error as Error).message}`)}\n`);
      return EXIT_USAGE;
    }
    results.set(name, [text, check(text, trustedKeys, trustedRoots, profiles)]);
  }

  const unexpected = new Map(
    [...results].map(([name, [, r]]) => [name, unmet(r, signers, artifacts)]),
  );

  if (format === 'sarif') {
    io.out(`${JSON.stringify(toSarif(results, io.version), null, 2)}\n`);
    for (const [name, messages] of unexpected) {
      for (const message of messages) io.err(`${oneLine(`ois validate: ${name}: ${message}`)}\n`);
    }
  } else if (format === 'json') {
    const out = [...results].map(([file, [, r]]) => ({
      file,
      conforms: r.conforms,
      signers: r.signers,
      unmet: unexpected.get(file),
      reports: r.reports,
    }));
    io.out(`${JSON.stringify(out, null, 2)}\n`);
  } else {
    for (const [name, [, r]] of results) {
      const lines = [
        ...r.signers.map(signature),
        ...(r.reports.length ? [] : ['conforms']),
        ...r.reports.map((x) => `${x.level} [${x.rule}] ${x.path}: ${x.message}`),
        ...(unexpected.get(name) ?? []),
      ];
      for (const line of lines) io.out(`${oneLine(`${name}: ${line}`)}\n`);
    }
  }
  const conform = [...results.values()].every(([, r]) => r.conforms);
  const met = [...unexpected.values()].every((messages) => !messages.length);
  return conform && met ? EXIT_CONFORMS : EXIT_VIOLATION;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      format: { type: 'string' },
      'trusted-key': { type: 'string', multiple: true },
      'trusted-root': { type: 'string', multiple: true },
      profile: { type: 'string', multiple: true },
      signer: { type: 'string', multiple: true },
      artifact: { type: 'string', multiple: true },
    },
  });
}

function check(
  text: string,
  trustedKeys: TrustedKey[],
  trustedRoots: TrustMaterial[],
  profiles: string[],
): Result {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    const message = `not valid JSON: ${(error as Error).message}`;
    return result([{ level: 'violation', rule: 'json', message, path: '$' }]);
  }
  return validate(document, { trustedKeys, trustedRoots, profiles });
}

/** The path as Python's `Path` writes it, so that both tools name a file alike. */
function shown(path: string): string {
  const parts = path.split('/').filter((part) => part && part !== '.');
  return (path.startsWith('/') ? '/' : '') + parts.join('/') || '.';
}

/** In parts, because a file read at once may have 2 GiB at most. */
function sha256(path: string): string {
  const hash = createHash('sha256');
  const file = openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    for (let read = readSync(file, buffer); read; read = readSync(file, buffer)) {
      hash.update(buffer.subarray(0, read));
    }
  } catch (error) {
    if (isFileError(error)) (error as Error).message += `, '${path}'`;
    throw error;
  } finally {
    closeSync(file);
  }
  return hash.digest('hex');
}

function isFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}
