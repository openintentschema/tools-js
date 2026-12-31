// Compare this implementation with the Python ois-tools on every conformance fixture.
//
//   node scripts/compare.ts <command that runs the Python ois>...
//   node scripts/compare.ts uvx --from 'ois-tools[sigstore]==<version>' ois
//
// validate: per file the same (rule, level, path) reports, and the same message for the
// integrity and profile rules; schema and Sigstore library messages are worded differently. The same
// signers, and the same answers to an expected signer and file.
// coverage: the same output, error output and exit code; for passports also with trust, as
// Markdown, and per intent with a minimum.

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative } from 'node:path';

import type { Identity } from '../src/index.ts';
import { main, VERSION } from '../src/main.ts';

const ROOT = join(import.meta.dirname, '..');
const FIXTURES = join('tests', 'fixtures');
const MINIMUM = ['--min', 'intentCoverage=1', '--min', 'intentCoverageAttested=0.5'];
const TRUST = [
  '--trusted-key',
  join(FIXTURES, 'keys'),
  '--trusted-root',
  join(FIXTURES, 'keys', 'sigstore-public-good.trusted_root.json'),
];
const WORDED_ELSEWHERE = new Set(['schema', 'signature', 'json']);

interface Run {
  code: number;
  out: string;
  err: string;
}
interface Reported {
  file: string;
  conforms: boolean;
  signers: Identity[];
  unmet: string[];
  reports: { rule: string; level: string; path: string; message: string }[];
}

const python = process.argv.slice(2);
if (!python.length) {
  console.error('usage: node scripts/compare.ts <command that runs the Python ois>...');
  process.exit(2);
}

function py(args: string[]): Promise<Run> {
  const [command = '', ...rest] = python;
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...rest, ...args], { cwd: ROOT });
    const run = { code: -1, out: '', err: '' };
    child.stdout.on('data', (chunk) => {
      run.out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      run.err += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ ...run, code: code ?? -1 }));
  });
}

/** The Python runs, as many at a time as there are cores, in the order given. */
async function pyAll(calls: string[][]): Promise<Run[]> {
  const results: Run[] = new Array(calls.length);
  let next = 0;
  const worker = async () => {
    while (next < calls.length) {
      const index = next++;
      results[index] = await py(calls[index] ?? []);
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, worker));
  return results;
}

function js(args: string[]): Run {
  const run = { code: 0, out: '', err: '' };
  const io = {
    out: (text: string) => {
      run.out += text;
    },
    err: (text: string) => {
      run.err += text;
    },
    stdin: () => '',
    version: VERSION,
  };
  run.code = main(args, io);
  return run;
}

const files = ['valid', 'invalid']
  .flatMap((folder) =>
    readdirSync(join(ROOT, FIXTURES, folder), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.json'))
      .map((name) => join(FIXTURES, folder, name)),
  )
  .sort();
const problems: string[] = [];

/** What Python and this implementation say about these files, with these options. */
async function validate(options: string[], about = files, code?: number): Promise<Reported[]> {
  const args = ['validate', '--format', 'json', ...TRUST, ...options, ...about];
  const [a, b] = [await py(args), js(args)];
  if (code !== undefined && b.code !== code)
    problems.push(`${options.join(' ')}: exit ${b.code}, expected ${code}`);
  if (a.code !== b.code) problems.push(`${options.join(' ')}: exit ${a.code} and ${b.code}`);
  const [python, own] = [JSON.parse(a.out) as Reported[], JSON.parse(b.out) as Reported[]];
  for (const [index, file] of about.entries()) {
    const key = (r: Reported['reports'][number]) =>
      JSON.stringify([r.rule, r.level, r.path, WORDED_ELSEWHERE.has(r.rule) ? '' : r.message]);
    const [x, y] = [python[index], own[index]].map((entry) => [
      ...[...new Set(entry?.reports.map(key))].sort(),
      JSON.stringify([entry?.signers, entry?.unmet]),
    ]);
    if (JSON.stringify(x) !== JSON.stringify(y)) {
      const both = `Python ${x?.join('\n         ')}\n  JS     ${y?.join('\n         ')}`;
      problems.push(`validate ${options.join(' ')} ${file}:\n  ${both}`);
    }
  }
  return own;
}

const entries = await validate([]);
const signers = entries.flatMap((entry) => entry.signers);
const expected = signers.flatMap((s) => ('issuer' in s ? [`${s.issuer}=${s.subject}`] : [s.keyId]));
const [certified, key] = [
  expected.find((s) => s.includes('=')),
  expected.find((s) => !s.includes('=')),
];
if (!certified || !key)
  throw new Error('no fixture with a verified certificate, or none with a key');
await Promise.all([
  validate(['--signer', certified]),
  validate(['--signer', key, '--signer', 'https://issuer.example=someone']),
  validate(['--signer', certified, '--artifact', 'package.json']),
  validate(
    [],
    files.filter((file) => file.includes('/valid/')),
    0,
  ),
  validate(['--signer', certified], bySigner(certified), 0),
  validate(['--signer', key], bySigner(key), 0),
]);

/** The conforming files this signer signed: here the expectation is met. */
function bySigner(signer: string): string[] {
  const found = entries.filter(
    ({ conforms, signers }) =>
      conforms &&
      signers.some((s) => signer === ('issuer' in s ? `${s.issuer}=${s.subject}` : s.keyId)),
  );
  return found.map(({ file }) => file);
}

const passport = (file: string) =>
  /"(_type|payloadType|mediaType)"/.test(readFileSync(join(ROOT, file), 'utf8'));
const calls = files.flatMap((file) =>
  (passport(file)
    ? [
        [],
        TRUST,
        ['--format', 'markdown'],
        [...TRUST, '--format', 'markdown'],
        [...MINIMUM, '--per-intent'],
        [...MINIMUM, '--per-intent', '--format', 'markdown'],
      ]
    : [[]]
  ).map((extra) => ['coverage', file, ...extra]),
);
for (const [index, a] of (await pyAll(calls)).entries()) {
  const args = calls[index] ?? [];
  const b = js(args);
  if (a.code !== b.code || a.out !== b.out || a.err !== b.err) {
    problems.push(
      `${args.join(' ')}: Python exit ${a.code}, JS exit ${b.code}\n${a.out}${a.err}---\n${b.out}${b.err}`,
    );
  }
}

for (const problem of problems) console.error(problem);
console.log(
  `${files.length} fixtures, validate and coverage: ${problems.length ? `${problems.length} differences` : 'same results'} (${relative(ROOT, join(ROOT, FIXTURES))})`,
);
process.exit(problems.length ? 1 : 0);
