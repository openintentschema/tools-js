import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { cell } from '../src/coverage-cli.ts';
import { main, VERSION } from '../src/main.ts';
import { lineOf } from '../src/sarif.ts';
import { loneSurrogate } from '../src/schema.ts';
import type { Io } from '../src/validate-cli.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');

function run(argv: string[], stdin = ''): { code: number; out: string; err: string } {
  let out = '';
  let err = '';
  const io: Io = {
    out: (t) => {
      out += t;
    },
    err: (t) => {
      err += t;
    },
    stdin: () => stdin,
    version: VERSION,
  };
  return { code: main(argv, io), out, err };
}

const fixture = (path: string) => join(FIXTURES, path);

test('a conforming file', () => {
  const { code, out } = run(['validate', fixture('valid/level-1-bundle.json')]);
  assert.equal(code, 0);
  assert.equal(out, `${fixture('valid/level-1-bundle.json')}: conforms\n`);
});

test('a violation exits with 1 and names rule and path', () => {
  const { code, out } = run(['validate', fixture('invalid/R5/same-producer.json')]);
  assert.equal(code, 1);
  assert.match(out, /: violation \[R5\] \$\.records\[\d+\]\.derivedFrom: test and subject/);
});

test('json output', () => {
  const { out } = run(['validate', '--format', 'json', fixture('valid/bundle.json')]);
  const [first] = JSON.parse(out);
  assert.equal(first.conforms, true);
  assert.ok(first.reports.length > 0);
  assert.ok(
    first.reports.every(
      (r: { rule: string; level: string }) => r.rule === 'R12' && r.level === 'warning',
    ),
  );
});

test('signed passports with trusted keys', () => {
  const keys = ['--trusted-key', fixture('keys')];
  assert.equal(run(['validate', ...keys, fixture('valid/signed-passport.json')]).code, 0);
});

// Absent while the Sigstore bundle of a new draft is not recorded yet (fixtures/README.md).
const KEYLESS = existsSync(fixture('valid/keyless-passport.json'));

test('keyless passports with trusted roots', { skip: !KEYLESS }, () => {
  const roots = ['--trusted-root', fixture('keys/sigstore-public-good.trusted_root.json')];
  const keyless = run(['validate', ...roots, fixture('valid/keyless-passport.json')]);
  assert.ok(keyless.out.endsWith(`${fixture('valid/keyless-passport.json')}: conforms\n`));
  const tampered = run(['validate', ...roots, fixture('invalid/signature/keyless-tampered.json')]);
  assert.equal(tampered.code, 1);
  assert.match(tampered.out, /violation \[signature\] \$\.verificationMaterial/);
});

test('a key id given with the key', () => {
  const key = `custom-id=${fixture('keys/passport-issuer.pub')}`;
  const result = run(['validate', '--trusted-key', key, fixture('valid/signed-passport.json')]);
  assert.match(result.out, /key [0-9a-f]{64} is not trusted/);
});

test('profiles by name', () => {
  const passport = fixture('valid/passport.json');
  assert.equal(run(['validate', passport]).code, 0);
  const regulated = run(['validate', '--profile', 'regulated/v0.3', passport]);
  assert.equal(regulated.code, 1);
  assert.match(regulated.out, /\[regulated\/P3\]/);
  const unknown = run(['validate', '--profile', 'banking/v9', passport]);
  assert.equal(unknown.code, 2);
  assert.match(
    unknown.err,
    /unknown profile 'banking\/v9'; known: regulated\/v0\.3, autonomy\/v0\.2/,
  );
  assert.equal(run(['validate', '--profile', 'regulated/v0.2', passport]).code, 2);
});

test('the autonomy profile asks every agent when the verifier names it', () => {
  const bundle = fixture('valid/bundle.json'); // its agents list no profile
  assert.equal(run(['validate', bundle]).code, 0);
  const asked = run(['validate', '--profile', 'autonomy/v0.2', bundle]);
  assert.equal(asked.code, 1);
  assert.match(asked.out, /violation \[autonomy\/A1\] \$\.records\[\d+\]: an agent carries/);
  const levelled = fixture('valid/autonomy-actor.json');
  assert.equal(run(['validate', '--profile', 'autonomy/v0.2', levelled]).code, 0);
});

test('sarif describes the newer rules and links each profile', () => {
  const rules = (path: string, ...options: string[]) =>
    JSON.parse(run(['validate', '--format', 'sarif', ...options, fixture(path)]).out).runs[0].tool
      .driver.rules as { id: string; shortDescription: { text: string }; helpUri: string }[];
  assert.deepEqual(rules('invalid/autonomy/A1/agent-without-level.json'), [
    {
      id: 'autonomy/A1',
      shortDescription: { text: 'Autonomy profile: agents carry their level' },
      helpUri: 'https://openintentschema.io/profiles/autonomy/v0.2/',
    },
  ]);
  const p2 = rules('invalid/regulated/P2/agent-approves-release.json');
  assert.equal(
    p2.find((r) => r.id === 'regulated/P2')?.helpUri,
    'https://openintentschema.io/profiles/regulated/v0.3/',
  );
  const names = (path: string) => rules(path).map((r) => r.shortDescription.text);
  assert.ok(names('invalid/R18/gate-not-granted.json').includes('Delegation'));
  assert.ok(names('invalid/R19/agent-artifact-without-models.json').includes('Models'));
  assert.ok(names('invalid/R20/restates-another-key.json').includes('Restatement'));
  assert.deepEqual(rules('invalid/R21/declared-coverage-too-high.json').at(-1), {
    id: 'R21',
    shortDescription: { text: 'Declared coverage' },
    helpUri:
      'https://openintentschema.io/specification/appendix-d-reference-method-for-intent-coverage/',
  });
});

test('stdin and invalid JSON', () => {
  const { code, out } = run(['validate', '-'], '{"ois": ');
  assert.equal(code, 1);
  assert.match(out, /^-: violation \[json\] \$: not valid JSON/);
});

test('usage errors exit with 2', () => {
  assert.equal(run([]).code, 2);
  assert.equal(run(['nonsense']).code, 2);
  assert.equal(run(['validate']).code, 2);
  assert.equal(run(['validate', '--format', 'xml', 'a.json']).code, 2);
  assert.equal(run(['validate', '--colour', 'a.json']).code, 2);
  assert.equal(run(['validate', 'missing.json']).code, 2);
  assert.equal(run(['validate', '--trusted-key', 'missing.pub', 'a.json']).code, 2);
  assert.equal(
    run(['validate', '--trusted-root', fixture('keys/agent-runtime.pub'), 'a.json']).code,
    2,
  );
});

test('help and version', () => {
  assert.match(run(['--help']).out, /validate {2}check records/);
  assert.match(run(['validate', '--help']).out, /^usage: ois validate/);
  assert.equal(run(['--version']).out, `${VERSION}\n`);
});

test('sarif points at lines', () => {
  const path = fixture('invalid/R5/same-producer.json');
  const log = JSON.parse(run(['validate', '--format', 'sarif', path]).out);
  assert.equal(log.version, '2.1.0');
  const [runResult] = log.runs;
  const finding = runResult.results.find((r: { ruleId: string }) => r.ruleId === 'R5');
  const location = finding.locations[0];
  const text = readFileSync(path, 'utf8');
  assert.equal(
    location.physicalLocation.region.startLine,
    lineOf(text, location.logicalLocations[0].fullyQualifiedName),
  );
  assert.equal(runResult.tool.driver.rules[finding.ruleIndex].id, 'R5');
});

test('line of a report path', () => {
  const text =
    '{\n  "records": [\n    {"id": "a"},\n    {\n      "derivedFrom": "intent"\n    }\n  ]\n}\n';
  assert.equal(lineOf(text, '$'), 1);
  assert.equal(lineOf(text, '$.records[0]'), 3);
  assert.equal(lineOf(text, '$.records[1].derivedFrom'), 5);
  assert.equal(lineOf(text, '$.records[1].missing'), 4);
  assert.equal(lineOf(text, '$.records[9]'), 2);
});

test('a document cannot write a line of its own into the coverage', () => {
  const text = readFileSync(join(FIXTURES, 'valid', 'passport.json'), 'utf8');
  const statement = JSON.parse(text);
  const [evidence] = statement.predicate.records.filter(
    (record: { type: string }) => record.type === 'evidence',
  );
  evidence.id = 'https://x.example/e\n| forged\nintentCoverage 1.0';
  const path = join(mkdtempSync(join(tmpdir(), 'ois-')), 'forged.json');
  writeFileSync(path, JSON.stringify(statement));
  const plain = run(['coverage', path]);
  assert.match(plain.out, /e\\u000a\| forged\\u000aintentCoverage 1\.0/);
  assert.doesNotMatch(plain.out, /^(\| forged|intentCoverage 1\.0)/m);
  assert.doesNotMatch(run(['coverage', path, '--format', 'markdown']).out, /^\| forged/m);
});

test('an error message is one line', () => {
  const bundle = JSON.parse(readFileSync(join(FIXTURES, 'valid', 'bundle.json'), 'utf8'));
  const actor = bundle.records.find((record: { type: string }) => record.type === 'actor');
  const forged = { ...actor, id: 'https://x.example/a\nintentCoverage 1.0\n' };
  bundle.records.push(forged, { ...forged, name: 'other' });
  const folder = mkdtempSync(join(tmpdir(), 'ois-'));
  writeFileSync(join(folder, 'forged.json'), JSON.stringify(bundle));
  writeFileSync(join(folder, 'broken.json'), '{"a":\nintentCoverage 1.0\n}');
  for (const name of ['forged.json', 'broken.json']) {
    const { code, err } = run(['coverage', join(folder, name), '--build', 'x']);
    assert.equal(code, 2);
    assert.match(err, /^ois coverage: .*\\u000aintentCove.*\n$/);
  }
  const missing = run(['validate', join(folder, 'a\nb.json')]);
  assert.match(missing.err, /^ois validate: .*a\\u000ab\.json.*\n$/);
  const root = run(['validate', join(folder, 'forged.json'), '--trusted-root', `${folder}/a\nb`]);
  assert.match(root.err, /^ois validate: .*a\\u000ab.*\n$/);
});

test('a cell holds no HTML, no column and no character that changes the display', () => {
  assert.equal(cell(' a | b\n\n<h3>c</h3> '), 'a \\| b &lt;h3>c&lt;/h3>');
  assert.equal(cell('a\u001b[2K\u2028\u202e\ud800é😀'), 'a\\u001b[2K\\u2028\\u202e\\ud800é😀');
});

test('half a surrogate pair is refused', () => {
  const passport = JSON.parse(readFileSync(join(FIXTURES, 'valid', 'passport.json'), 'utf8'));
  const { records } = passport.predicate;
  const index = records.findIndex((record: { type: string }) => record.type === 'intent');
  records[index].criteria[0].statement = 'lone \ud800';
  const path = join(mkdtempSync(join(tmpdir(), 'ois-')), 'lone.json');
  writeFileSync(path, JSON.stringify(passport));
  const at = `$.predicate.records[${index}].criteria[0].statement`;
  const why = 'not valid Unicode: half a surrogate pair';
  assert.deepEqual(run(['validate', path]), {
    code: 1,
    out: `${path}: violation [schema] ${at}: ${why}\n`,
    err: '',
  });
  const covered = run(['coverage', path]);
  assert.deepEqual([covered.code, covered.out], [2, '']);
  assert.ok(covered.err.includes(`${at}: ${why}`));

  const payload = Buffer.from('{"_type": "https://in-toto.io/Statement/v1", "\\udfff": 1}');
  const envelope = { payloadType: 'x', payload: payload.toString('base64'), signatures: [] };
  writeFileSync(path, JSON.stringify(envelope));
  assert.ok(run(['validate', path]).out.includes(`payload is not base64 JSON: $: ${why}`));
  assert.equal(loneSurrogate(['x', { a: '😀' }]), undefined);
});
