// Intent coverage by the reference method of Appendix D, on the worked example of the specification.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  CoverageError,
  coverage,
  METHOD,
  passportCoverage,
  round,
  windowSeconds,
} from '../src/coverage.ts';
import { criterionSha256, intentSha256 } from '../src/digests.ts';
import type { OisRecord } from '../src/document.ts';
import { main, VERSION } from '../src/main.ts';
import { loadTrustedKeys } from '../src/signing.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const NS = 'https://ois.acme.example';
const INTENT = `${NS}/intents/INT-142@1`;
const BUILD = `${NS}/artifacts/ART-305`;
const EVIDENCE = `${NS}/evidence/EV-9021`;
const SCOPE = [`${INTENT}#AC-1`, `${INTENT}#AC-2`];

const load = (path: string): OisRecord => JSON.parse(readFileSync(join(FIXTURES, path), 'utf8'));
const passport = () => load('valid/passport.json');
const records = (): OisRecord[] => structuredClone(passport().predicate.records);
const byId = (items: OisRecord[], id: string) => items.find((r) => r.id === id) as OisRecord;

function values(items: OisRecord[], options: { intents?: string[]; scope?: string[] } = {}) {
  const result = coverage(items, { subject: BUILD, intents: [INTENT], ...options });
  return Object.fromEntries(result.measurements().map((m) => [m.name, m.value]));
}

function reasons(items: OisRecord[], key: string, scope?: string[]) {
  const result = coverage(items, {
    subject: BUILD,
    intents: [INTENT],
    ...(scope ? { scope } : {}),
  });
  const found = result.criteria.find((c) => c.reference.endsWith(`#${key}`));
  return (found?.reasons ?? []).map(([, why]) => why);
}

test('the worked example has coverage one half', () => {
  const result = passportCoverage(passport());
  assert.deepEqual(
    result.criteria.map((c) => c.reference),
    SCOPE,
  );
  assert.deepEqual(
    result.criteria.map((c) => c.counted),
    [[], [EVIDENCE]],
  );
  assert.deepEqual(result.measurements()[0], {
    name: 'intentCoverage',
    value: 0.5,
    method: METHOD,
  });
});

test('the variants of the worked example', () => {
  assert.deepEqual(values(records(), { scope: SCOPE }), {
    intentCoverage: 0.5,
    intentCoverageAttested: 0, // unsigned, so every context is self-declared (R12)
    intentCoverageWeighted: 0.5,
    intentCoverageDiverse: 0.5,
  });
});

test('without scope every criterion of the intent counts', () => {
  const measured = values(records());
  assert.equal(measured.intentCoverage, 0.3333);
  assert.equal(measured.intentCoverageWeighted, 0.375); // AC-1 high 3, AC-2 high 3, NFR-1 medium 2
});

test('a narrower scope, and none', () => {
  assert.equal(values(records(), { scope: [`${INTENT}#AC-2`] }).intentCoverage, 1);
  const other = [`${NS}/intents/INT-999@1#AC-1`];
  const result = coverage(records(), { subject: BUILD, intents: [INTENT], scope: other });
  assert.deepEqual(result.measurements(), []);
});

for (const [fields, reason] of [
  [{ result: 'fail' }, 'result is fail'],
  [{ derivedFrom: 'implementation' }, 'derivedFrom is implementation'],
  [{ subject: `${NS}/artifacts/ART-301` }, 'neither the release subject nor'],
  [{ observedAt: '2026-10-18T16:40:00Z' }, 'not after its subject was created'],
] as const) {
  test(`evidence that does not count: ${reason}`, () => {
    const items = records();
    Object.assign(byId(items, EVIDENCE), fields);
    assert.equal(values(items, { scope: SCOPE }).intentCoverage, 0);
    assert.ok(reasons(items, 'AC-2', SCOPE).some((why) => why.includes(reason)));
  });
}

test('evidence without subject, and revoked evidence', () => {
  const items = records();
  delete byId(items, EVIDENCE).subject;
  assert.deepEqual(reasons(items, 'AC-2'), ['no subject']);
  const revoked = records();
  revoked.push({
    ois: '0.3',
    type: 'decision',
    id: `${NS}/decisions/DEC-90`,
    createdAt: '2026-10-21T08:00:00Z',
    gate: 'evidence-revocation',
    subject: EVIDENCE,
    outcome: 'rejected',
    decidedBy: `${NS}/actors/qe-2c9d`,
    decidedAt: '2026-10-21T08:00:00Z',
    rationale: 'flaky',
  });
  assert.deepEqual(reasons(revoked, 'AC-2'), [`revoked by ${NS}/decisions/DEC-90`]);
  assert.deepEqual(reasons(records(), 'AC-1'), []);
});

for (const [measures, covered] of [
  [[{ name: 'responseTimeP95', value: 420, unit: 'ms' }], true],
  [[{ name: 'responseTimeP95', value: 500, unit: 'ms' }], true],
  [[{ name: 'responseTimeP95', value: 501, unit: 'ms' }], false],
  [[{ name: 'responseTimeP50', value: 100, unit: 'ms' }], false],
  [[{ name: 'responseTimeP95', value: 'fast' }], false],
  [[], false],
] as const) {
  test(`a target must be met: ${JSON.stringify(measures)}`, () => {
    const items = records();
    const nfr = { ...structuredClone(byId(items, EVIDENCE)), id: `${NS}/evidence/EV-9030` };
    Object.assign(nfr, { criterion: `${INTENT}#NFR-1`, measures });
    items.push(nfr);
    const result = coverage(items, { subject: BUILD, intents: [INTENT] });
    const found = result.criteria.find((c) => c.reference.endsWith('#NFR-1'));
    assert.equal(found?.covered, covered);
    if (!covered) assert.match(found?.reasons[0]?.[1] ?? '', /responseTimeP95 lte 500/);
  });
}

const CONDITIONS = { statistic: 'p95', window: 'PT10M', environment: 'production' };

/** Evidence for NFR-1 whose target states the given conditions. */
function conditional(target: OisRecord, measure: OisRecord, environment?: string) {
  const items = records();
  const nfr: OisRecord = {
    ...structuredClone(byId(items, EVIDENCE)),
    id: `${NS}/evidence/EV-9030`,
  };
  const measures = [{ name: 'responseTimeP95', value: 420, unit: 'ms', ...measure }];
  Object.assign(nfr, { criterion: `${INTENT}#NFR-1`, measures });
  if (environment !== undefined) nfr.environment = environment;
  items.push(nfr);
  const intent = items.find((r) => r.type === 'intent') as OisRecord;
  Object.assign(intent.criteria.find((c: OisRecord) => c.key === 'NFR-1').target, target);
  const result = coverage(items, { subject: BUILD, intents: [INTENT] });
  return result.criteria.find((c) => c.reference.endsWith('#NFR-1'));
}

for (const [measure, environment, covered] of [
  [{ statistic: 'p95', window: 'PT10M' }, 'production', true],
  [{ statistic: 'p95', window: 'PT15M' }, 'production', true], // a longer window
  [{ statistic: 'p95', window: 'PT600S' }, 'production', true], // the same length
  [{ statistic: 'p95', window: 'P1D' }, 'production', true],
  [{ statistic: 'p95', window: 'P1W' }, 'production', true],
  [{ statistic: 'p95', window: 'PT9M59S' }, 'production', false],
  [{ statistic: 'p99', window: 'PT10M' }, 'production', false],
  [{ window: 'PT10M' }, 'production', false], // no statistic stated
  [{ statistic: 'p95' }, 'production', false], // no window stated
  [{ statistic: 'p95', window: 'PT10M' }, 'staging', false],
  [{ statistic: 'p95', window: 'PT10M' }, undefined, false], // no environment stated
] as const) {
  test(`the conditions of a target must hold: ${JSON.stringify(measure)} in ${environment}`, () => {
    const nfr = conditional(CONDITIONS, measure, environment);
    assert.equal(nfr?.covered, covered);
    if (!covered) {
      const expected = 'no measure responseTimeP95 p95 lte 500 over PT10M or longer in production';
      assert.equal(nfr?.reasons[0]?.[1], expected);
    }
  });
}

test('a target without conditions accepts any measure of its name', () => {
  assert.equal(conditional({}, { statistic: 'p50', window: 'PT1S' }, 'staging')?.covered, true);
});

test('the length of a window', () => {
  for (const [window, seconds] of [
    ['PT30S', 30],
    ['PT10M', 600],
    ['PT1H30M', 5400],
    ['P1D', 86400],
    ['P1DT12H', 129600],
    ['P2W', 1209600],
    ['P0D', 0],
  ] as const) {
    assert.equal(windowSeconds(window), seconds);
  }
  assert.throws(() => windowSeconds('P1M'), /not a window: P1M; expected weeks, or days and time/);
});

const TEST = `${NS}/artifacts/ART-304`;
const CODE = `${NS}/artifacts/ART-302`;
const MODEL_A = `${NS}/actors/model-a@2026-09`;
const HUMAN = `${NS}/actors/qe-2c9d`;
const diverse = (items: OisRecord[]) => values(items, { scope: SCOPE }).intentCoverageDiverse;

test('artifacts made with the same model are not diverse', () => {
  const items = records();
  byId(items, TEST).models = [MODEL_A];
  assert.equal(diverse(items), 0);
});

test('another version of the same model is not diverse', () => {
  const items = records();
  items.push({ ...structuredClone(byId(items, `${NS}/actors/model-a`)), version: '2026-10' });
  byId(items, TEST).models = [`${NS}/actors/model-a@2026-10`];
  assert.equal(diverse(items), 0);
});

test('one shared model among several is not diverse', () => {
  const items = records();
  byId(items, TEST).models.push(MODEL_A);
  assert.equal(diverse(items), 0);
});

test('a human who lists no model is diverse', () => {
  const items = records();
  byId(items, TEST).producedBy = HUMAN;
  delete byId(items, TEST).models;
  assert.equal(diverse(items), 0.5);
});

test('a human who used the same model is not diverse', () => {
  const items = records();
  Object.assign(byId(items, TEST), { producedBy: HUMAN, models: [MODEL_A] });
  assert.equal(diverse(items), 0);
});

test('a tool that lists no model is not diverse', () => {
  const items = records();
  byId(items, TEST).producedBy = `${NS}/actors/ci-recorder@1.2`;
  delete byId(items, TEST).models;
  assert.equal(diverse(items), 0);
});

test('a release of several builds counts evidence for what the decided build lists', () => {
  const statement = load('valid/passport-several-builds.json');
  const ac2 = () => passportCoverage(statement).criteria.find((c) => c.reference.endsWith('#AC-2'));
  assert.deepEqual(ac2()?.reasons, [
    [EVIDENCE, `subject ${CODE} is neither the release subject nor one of its inputs`],
  ]);
  byId(statement.predicate.records, BUILD).inputs.push(CODE);
  assert.deepEqual(ac2()?.counted, [EVIDENCE]);
});

const OTHER = `${NS}/intents/INT-143@1`;

/** The worked example and a second intent, INT-143, with one criterion and no evidence. */
function twoIntents(): OisRecord[] {
  const items = records();
  const other = structuredClone(items.find((r) => r.type === 'intent') as OisRecord);
  other.id = `${NS}/intents/INT-143`;
  other.criteria = other.criteria.slice(0, 1);
  for (const c of other.criteria) c.digest = { sha256: criterionSha256(c) };
  other.digest = { sha256: intentSha256(other) };
  items.push(other);
  return items;
}

test('several intents are counted together', () => {
  const result = coverage(twoIntents(), { subject: BUILD, intents: [INTENT, OTHER] });
  assert.equal(result.criteria.length, 4);
  assert.equal(result.measurements()[0]?.value, 0.25);
});

test('coverage per intent', () => {
  const result = coverage(twoIntents(), { subject: BUILD, intents: [INTENT, OTHER] });
  const each = [...result.perIntent()].map(([intent, part]) => [
    intent,
    part.measurements()[0]?.value,
  ]);
  assert.deepEqual(each, [
    [INTENT, 0.3333],
    [OTHER, 0],
  ]);
});

test('the release subject is needed', () => {
  const statement = passport();
  statement.predicate.records = statement.predicate.records.filter(
    (r: OisRecord) => r.id !== `${NS}/decisions/DEC-81`,
  );
  assert.throws(() => passportCoverage(statement), CoverageError);
  assert.throws(
    () => coverage(records(), { subject: `${NS}/x`, intents: [INTENT] }),
    /release subject/,
  );
});

test('a signed passport counts its signers for the attested variant', () => {
  const keys = loadTrustedKeys([join(FIXTURES, 'keys')]);
  const signed = passportCoverage(load('valid/signed-passport.json'), keys);
  const unsigned = passportCoverage(load('valid/signed-passport.json'));
  const attested = (c: typeof signed) => c.measurements()[1]?.value;
  assert.ok((attested(signed) ?? 0) > 0);
  assert.equal(attested(unsigned), 0);
});

test('rounding to four decimals, half to even as in the Python tools', () => {
  for (const [part, whole, rounded] of [
    [1, 3, 0.3333],
    [2, 3, 0.6667],
    [1, 32, 0.0312],
    [3, 32, 0.0938],
    [1, 1, 1],
    [0, 7, 0],
  ] as const) {
    assert.equal(round({ part, whole }), rounded);
  }
});

// --- command line -------------------------------------------------------------------------------

function run(argv: string[]) {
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
  return { code: main(['coverage', ...argv], io), out, err };
}

function written(statement: OisRecord): string {
  const directory = mkdtempSync(join(tmpdir(), 'ois-coverage-'));
  const path = join(directory, 'passport.json');
  writeFileSync(path, JSON.stringify(statement));
  return path;
}

test('the command line checks the declared coverage', () => {
  const good = run([join(FIXTURES, 'valid/passport.json')]);
  assert.equal(good.code, 0);
  assert.match(good.out, new RegExp(`${INTENT}#AC-1 {2}not covered`));
  assert.match(good.out, new RegExp(`${INTENT}#AC-2 {2}covered {2}${EVIDENCE}`));
  assert.match(good.out, /intentCoverage 0\.5 \(declared 0\.5\)/);
  const claimed = passport();
  claimed.predicate.assessments[0].value = 0.9;
  const bad = run([written(claimed)]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /declared intentCoverage 0\.9, computed 0\.5/);
});

test('the command line rounds to the declared precision', () => {
  const statement = passport();
  delete statement.predicate.scope;
  statement.predicate.assessments[0].value = 0.33;
  assert.equal(run([written(statement)]).code, 0);
});

test('the command line does not round a declared value to fewer than two decimals', () => {
  for (const declared of [0.0, 0.3, 1, 0.34]) {
    const statement = passport();
    delete statement.predicate.scope; // computed: 0.3333
    statement.predicate.assessments[0].value = declared;
    assert.equal(run([written(statement)]).code, 1, String(declared));
  }
});

/** A passport fixture whose first per-intent or only entry carries the changes. */
function declared(fixture: string, changes: OisRecord = {}): string {
  const statement = load(fixture);
  const entries: OisRecord[] = statement.predicate.assessments;
  Object.assign(entries.find((e) => 'subject' in e) ?? (entries[0] as OisRecord), changes);
  return written(statement);
}
const PER_INTENT = 'valid/passport-coverage-per-intent.json';

test('the command line checks the coverage declared for one intent', () => {
  const good = run([declared(PER_INTENT), '--per-intent']);
  assert.equal(good.code, 0);
  assert.ok(
    good.out.includes(`${INTENT}  intentCoverage 0.5 (declared 0.5)  intentCoverageAttested 0.0  `),
  );
  assert.ok(good.out.includes('\nintentCoverage 0.6667 (declared 0.6667)\n'));
  const bad = run([declared(PER_INTENT, { value: 0.9 })]);
  assert.equal(bad.code, 1);
  assert.equal(bad.err, `ois coverage: declared intentCoverage 0.9 of ${INTENT}, computed 0.5\n`);
});

test('markdown shows the coverage declared for one intent and what does not hold', () => {
  const path = declared(PER_INTENT, { value: 0.9 });
  const { code, out } = run([path, '--per-intent', '--format', 'markdown']);
  assert.equal(code, 1);
  assert.ok(out.includes('| `INT-142@1` | 50 % (declared 90 %, differs) | 0 % |'));
  assert.ok(
    out.endsWith(
      '\n\nDeclared coverage that does not hold (R21):\n\n' +
        `- declared intentCoverage 0.9 of ${INTENT}, computed 0.5\n`,
    ),
  );
});

test('the command line does not check an attested value without verified signatures', () => {
  const changes = { name: 'intentCoverageAttested', value: 0.9 };
  const claimed = declared('valid/unsigned-passport-attested.json', changes);
  const text = run([claimed]);
  assert.equal(text.code, 0);
  assert.ok(
    text.out.includes(
      'intentCoverageAttested 0.0 (declared 0.9, not checked: the passport is not signed)',
    ),
  );
  const { code, out } = run([claimed, '--format', 'markdown']);
  assert.equal(code, 0);
  assert.ok(out.includes('| intentCoverageAttested | 0 % | 90 %, not checked |'));
});

for (const [changes, message] of [
  [{ name: 'coverage' }, 'the method defines no measurement coverage'],
  [{ subject: `${NS}/intents/INT-142@7` }, "INT-142@7 is not one of the passport's intents"],
] as const) {
  test(`the command line fails on an entry the method does not define: ${message}`, () => {
    const { code, err } = run([declared(PER_INTENT, changes)]);
    assert.equal(code, 1);
    assert.ok(err.includes(message));
  });
}

test('the command line fails on coverage declared without a criterion in scope', () => {
  const statement = passport();
  statement.predicate.scope = [];
  const { code, err } = run([written(statement)]);
  assert.equal(code, 1);
  assert.match(err, /no criterion is in scope/);
});

test('the command line prints declared values as the Python tools do', () => {
  for (const [value, shown] of [
    [1, '1.0'],
    [0.00001, '1e-05'],
    [1e22, '1e+22'],
    [true, 'True'],
    ['all', 'all'],
  ] as const) {
    const { err, out } = run([declared('valid/passport.json', { value })]);
    assert.ok(out.includes(`intentCoverage 0.5 (declared ${shown})`), shown);
    assert.equal(err, `ois coverage: declared intentCoverage ${shown}, computed 0.5\n`);
  }
});

function writtenRecords(items: OisRecord[]): string {
  const directory = join(mkdtempSync(join(tmpdir(), 'ois-records-')), '.ois');
  mkdirSync(directory);
  items.forEach((record, index) => {
    writeFileSync(join(directory, `${index}.ois.json`), JSON.stringify(record));
  });
  return directory;
}

test('the command line on records before the passport', () => {
  const directory = writtenRecords(records());
  const scoped = run([directory, '--build', BUILD, '--scope', `${INTENT}#AC-2`]);
  assert.equal(scoped.code, 0);
  assert.match(scoped.out, /intentCoverage 1\.0/);
  assert.equal(run([directory]).code, 2); // records need --build
});

test('the command line writes markdown', () => {
  const claimed = passport();
  claimed.predicate.assessments[0].value = 0.9;
  const { code, out } = run([written(claimed), '--format', 'markdown']);
  assert.equal(code, 1);
  assert.ok(out.startsWith('### Intent coverage\n'));
  assert.ok(out.includes('| intentCoverage | 50 % | 90 %, differs |'));
  assert.ok(
    out.includes('| `INT-142@1#AC-2` | WHEN an address cannot be assigned to a canton, THE portal'),
  );
  assert.ok(out.includes('… | covered | `EV-9021` |'));
});

// --- a minimum, and coverage per intent ---

const PASSPORT = join(FIXTURES, 'valid/passport.json');

test('the command line passes at the minimum', () => {
  assert.deepEqual(
    { ...run([PASSPORT, '--min', 'intentCoverage=0.5']), out: '' },
    { code: 0, out: '', err: '' },
  );
});

test('the command line fails below a minimum', () => {
  const { code, err } = run([
    PASSPORT,
    ...['--min', 'intentCoverage=0.8', '--min', 'intentCoverageAttested=0.5'],
  ]);
  assert.equal(code, 1);
  assert.equal(
    err,
    'ois coverage: intentCoverage 0.5 is below the minimum 0.8\n' +
      'ois coverage: intentCoverageAttested 0.0 is below the minimum 0.5\n',
  );
});

for (const [minimum, message] of [
  ['0.8', 'ois coverage: write a minimum as NAME=VALUE, e.g. intentCoverage=0.8: 0.8\n'],
  [
    'coverage=0.8',
    'ois coverage: no measurement coverage: one of intentCoverage, intentCoverageAttested, ' +
      'intentCoverageWeighted, intentCoverageDiverse\n',
  ],
  ['intentCoverage=80', 'ois coverage: a minimum is a share from 0 to 1, such as 0.8, not 80\n'],
  [
    'intentCoverage=high',
    'ois coverage: a minimum is a share from 0 to 1, such as 0.8, not high\n',
  ],
  ['intentCoverage=nan', 'ois coverage: a minimum is a share from 0 to 1, such as 0.8, not nan\n'],
  ['intentCoverage=', 'ois coverage: a minimum is a share from 0 to 1, such as 0.8, not \n'],
] as const) {
  test(`the command line refuses the malformed minimum ${minimum}`, () => {
    assert.deepEqual(run([PASSPORT, '--min', minimum]), { code: 2, out: '', err: message });
  });
}

test('the command line fails a minimum without criteria in scope', () => {
  const args = [writtenRecords(records()), '--build', BUILD];
  args.push('--scope', `${NS}/intents/INT-999@1#AC-1`);
  assert.equal(run(args).code, 0);
  const { code, err } = run([...args, '--min', 'intentCoverage=0.1']);
  assert.equal(code, 1);
  assert.equal(
    err,
    'ois coverage: no criteria in scope, so intentCoverage is below the minimum 0.1\n',
  );
});

test('the command line shows coverage per intent', () => {
  const args = [writtenRecords(twoIntents()), '--build', BUILD];
  const { code, out } = run([...args, '--intent', INTENT, '--intent', OTHER, '--per-intent']);
  assert.equal(code, 0);
  assert.deepEqual(out.split('\n').slice(-7), [
    `${INTENT}  intentCoverage 0.3333  intentCoverageAttested 0.0  ` +
      'intentCoverageWeighted 0.375  intentCoverageDiverse 0.3333',
    `${OTHER}  intentCoverage 0.0  intentCoverageAttested 0.0  ` +
      'intentCoverageWeighted 0.0  intentCoverageDiverse 0.0',
    'intentCoverage 0.25',
    'intentCoverageAttested 0.0',
    'intentCoverageWeighted 0.2727',
    'intentCoverageDiverse 0.25',
    '',
  ]);
});

test('the command line applies a minimum to each intent', () => {
  const args = [writtenRecords(twoIntents()), '--build', BUILD];
  args.push('--intent', INTENT, '--intent', OTHER, '--min', 'intentCoverage=0.2');
  assert.equal(run(args).code, 0); // 0.25 for both together
  const { code, err } = run([...args, '--per-intent']);
  assert.equal(code, 1);
  assert.equal(err, `ois coverage: intentCoverage 0.0 of ${OTHER} is below the minimum 0.2\n`);
});

test('markdown shows each intent and what is below the minimum', () => {
  const args = [writtenRecords(twoIntents()), '--build', BUILD];
  args.push('--intent', INTENT, '--intent', OTHER, '--per-intent');
  const { code, out } = run([...args, '--min', 'intentCoverage=0.2', '--format', 'markdown']);
  assert.equal(code, 1);
  assert.ok(
    out.includes(
      '| Intent | intentCoverage | intentCoverageAttested | intentCoverageWeighted | ' +
        'intentCoverageDiverse |\n| --- | --- | --- | --- | --- |\n' +
        '| `INT-142@1` | 33.33 % | 0 % | 37.5 % | 33.33 % |\n' +
        '| `INT-143@1` | 0 % | 0 % | 0 % | 0 % |\n',
    ),
  );
  assert.ok(
    out.endsWith(
      ' |\n\nBelow the minimum:\n\n- intentCoverage of `INT-143@1` is 0 %, the minimum is 20 %\n',
    ),
  );
});
