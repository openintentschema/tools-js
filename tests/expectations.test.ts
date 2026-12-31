// What a caller of `ois validate` expects beside conformance: who signed, and for which files.

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parseSigner, SigningError, unmet, validate } from '../src/index.ts';
import { main, VERSION } from '../src/main.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const KEYS = join(FIXTURES, 'keys');
const SIGNED = join(FIXTURES, 'valid', 'signed-passport.json');
const KEYLESS = join(FIXTURES, 'valid', 'keyless-passport.json');
const UNSIGNED = join(FIXTURES, 'valid', 'passport.json');
const ROOT = join(KEYS, 'sigstore-public-good.trusted_root.json');
const TRUST = ['--trusted-key', KEYS, '--trusted-root', ROOT];
const GITHUB = 'https://token.actions.githubusercontent.com';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const KEY: string = read(SIGNED).signatures[0].keyid;

function run(...argv: string[]): { code: number; lines: string[]; out: string; err: string } {
  let out = '';
  let err = '';
  const io = {
    out: (t: string) => {
      out += t;
    },
    err: (t: string) => {
      err += t;
    },
    stdin: () => '',
    version: VERSION,
  };
  const code = main(['validate', ...argv], io);
  return { code, lines: out.trimEnd().split('\n'), out, err };
}

const entries = (...argv: string[]) => JSON.parse(run(...argv, '--format', 'json').out);
const workflow = (): string => entries(KEYLESS, ...TRUST)[0].signers[0].subject;

test('a verified signer is shown before the result', () => {
  const { code, lines } = run(KEYLESS, ...TRUST);
  assert.equal(code, 0);
  assert.equal(lines.length, 2);
  assert.ok(lines[0]?.startsWith(`${KEYLESS}: signed by https://github.com/`));
  assert.ok(lines[0]?.endsWith(` (${GITHUB})`));
  assert.equal(lines[1], `${KEYLESS}: conforms`);
});

test('each key that signed is shown', () => {
  const keys = read(SIGNED)
    .signatures.map(({ keyid }: { keyid: string }) => keyid)
    .sort();
  assert.deepEqual(
    run(SIGNED, ...TRUST).lines.slice(0, 2),
    keys.map((key: string) => `${SIGNED}: signed with key ${key}`),
  );
});

test('json names only verified signers', () => {
  const [signed, unsigned] = entries(SIGNED, UNSIGNED, ...TRUST);
  assert.deepEqual(signed.signers.map(Object.keys), [['keyId'], ['keyId']]);
  assert.deepEqual(Object.keys(signed), ['file', 'conforms', 'signers', 'unmet', 'reports']);
  assert.deepEqual(unsigned.signers, []);
  assert.deepEqual(entries(SIGNED)[0].signers, []); // without a trusted key
});

test('a signer is an identity or a key id', () => {
  assert.deepEqual(parseSigner('https://issuer.example=https://x.example/a=b'), {
    issuer: 'https://issuer.example',
    subject: 'https://x.example/a=b',
  });
  assert.deepEqual(parseSigner('736bcd5b'), { keyId: '736bcd5b' });
  assert.deepEqual(parseSigner('key=with=equals'), { keyId: 'key=with=equals' });
});

test('a signer that says too little is refused', () => {
  for (const text of ['', 'https://issuer.example', 'https://issuer.example=']) {
    assert.throws(() => parseSigner(text), SigningError);
    const { code, err } = run(KEYLESS, '--signer', text);
    assert.equal(code, 2);
    assert.match(err, /ISSUER=SUBJECT/);
  }
});

test('the expected signer signed', () => {
  const { code, lines } = run(KEYLESS, ...TRUST, '--signer', `${GITHUB}=${workflow()}`);
  assert.equal(code, 0);
  assert.equal(lines.at(-1), `${KEYLESS}: conforms`);
});

test('another signer is an unmet expectation', () => {
  const given = [KEYLESS, ...TRUST, '--signer', `${GITHUB}=https://x.example`];
  const message = `expected signer https://x.example (${GITHUB}) did not sign it`;
  const { code, lines } = run(...given);
  assert.equal(code, 1);
  assert.deepEqual(lines.slice(1), [`${KEYLESS}: conforms`, `${KEYLESS}: ${message}`]);
  const [entry] = entries(...given);
  assert.deepEqual([entry.conforms, entry.unmet, entry.reports], [true, [message], []]);
});

test('the same workflow at another issuer is another signer', () => {
  const signer = `https://issuer.example=${workflow()}`;
  assert.equal(run(KEYLESS, ...TRUST, '--signer', signer).code, 1);
});

test('every expected signer has to sign', () => {
  const other = '0'.repeat(64);
  const { code, lines } = run(SIGNED, ...TRUST, '--signer', KEY, '--signer', other);
  assert.equal(code, 1);
  assert.deepEqual(
    lines.filter((line) => line.includes('expected')),
    [`${SIGNED}: expected signer key ${other} did not sign it`],
  );
});

test('without a verified signature nobody signed', () => {
  for (const path of [UNSIGNED, SIGNED]) {
    const { code, lines } = run(path, '--signer', KEY);
    assert.equal(code, 1);
    assert.equal(lines.at(-1), `${path}: expected signer key ${KEY}: no verified signature`);
  }
});

test('a broken signature beside a good one counts for nobody', () => {
  const envelope = read(SIGNED);
  envelope.signatures[1].sig = Buffer.alloc(64, 'x').toString('base64');
  const path = join(mkdtempSync(join(tmpdir(), 'ois-')), 'broken.json');
  writeFileSync(path, JSON.stringify(envelope));
  const { code, lines } = run(path, ...TRUST, '--signer', KEY);
  assert.equal(code, 1);
  assert.match(lines.at(-1) ?? '', /no verified signature$/);
});

test('sarif leaves unmet expectations to stderr', () => {
  const { code, out, err } = run(KEYLESS, ...TRUST, '--signer', 'someone', '--format', 'sarif');
  assert.equal(code, 1);
  assert.deepEqual(JSON.parse(out).runs[0].results, []);
  assert.equal(err, `ois validate: ${KEYLESS}: expected signer key someone did not sign it\n`);
});

/** Documents signed with one key, and the options to trust and expect it. */
function release() {
  const folder = mkdtempSync(join(tmpdir(), 'ois-'));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyid = sha256(publicKey.export({ type: 'spki', format: 'der' }));
  const pem = join(folder, 'release.pub');
  writeFileSync(pem, publicKey.export({ type: 'spki', format: 'pem' }));
  const file = (name: string, content: string) => {
    writeFileSync(join(folder, name), content);
    return join(folder, name);
  };
  const signed = (name: string, document: object, payloadType: string) => {
    const body = Buffer.from(JSON.stringify(document));
    const head = `DSSEv1 ${payloadType.length} ${payloadType} ${body.length} `;
    const sig = sign(null, Buffer.concat([Buffer.from(head), body]), privateKey);
    const signatures = [{ keyid, sig: sig.toString('base64') }];
    const payload = body.toString('base64');
    return file(name, JSON.stringify({ payloadType, payload, signatures }));
  };
  /** The passport of the fixtures, about this file as well. */
  const naming = (name: string, path: string) => {
    const statement = read(UNSIGNED);
    const digest = { sha256: sha256(readFileSync(path)) };
    statement.subject.push({ name: 'other name', digest });
    return signed(name, statement, 'application/vnd.in-toto+json');
  };
  return { file, signed, naming, trust: ['--trusted-key', pem, '--signer', keyid] };
}

test('the file has to be one the passport names', () => {
  const { file, naming, trust } = release();
  const artifact = file('package.tgz', 'package');
  const path = naming('passport.json', artifact);
  assert.deepEqual(entries(path, ...trust, '--artifact', artifact)[0].unmet, []);
  file('package.tgz', 'another package');
  const { code, lines } = run(path, ...trust, '--artifact', artifact);
  assert.equal(code, 1);
  const digest = sha256('another package');
  const message = `${artifact} (sha256 ${digest}) is not a file this passport names`;
  assert.equal(lines.at(-1), `${path}: ${message}`);
});

test('each passport has to name the file', () => {
  const { file, naming, trust } = release();
  const [a, b] = [file('a.tgz', 'a'), file('b.tgz', 'b')];
  const paths = [naming('a.json', a), naming('b.json', b)];
  const found = entries(...paths, ...trust, '--artifact', a);
  assert.deepEqual(
    found.map(({ unmet }: { unmet: string[] }) => unmet.length),
    [0, 1],
  );
});

test('a bundle names no files', () => {
  const { file, signed, trust } = release();
  const bundle = read(join(FIXTURES, 'valid', 'bundle.json'));
  const path = signed('bundle.json', bundle, 'application/vnd.ois+json');
  const { code, out } = run(path, ...trust, '--artifact', file('a.tgz', 'a'));
  assert.equal(code, 1);
  assert.match(out, /is not a file this passport names/);
});

test('an artifact needs a signer', () => {
  const { code, err } = run(KEYLESS, ...TRUST, '--artifact', ROOT);
  assert.equal(code, 2);
  assert.match(err, /error: --artifact needs --signer/);
});

test('an artifact that cannot be read', () => {
  const { code, err } = run(SIGNED, '--signer', KEY, '--artifact', join(FIXTURES, 'missing.tgz'));
  assert.equal(code, 2);
  assert.match(err, /missing\.tgz/);
});

test('the library answers the same', () => {
  const result = validate(read(UNSIGNED));
  assert.deepEqual(result.signers, []);
  assert.equal(result.subjects.length, read(UNSIGNED).subject.length);
  assert.equal(unmet(result, [{ keyId: KEY }], new Map([['a', '0'.repeat(64)]])).length, 2);
});
