// R21, declared coverage: what the conformance fixtures leave open.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Share } from '../src/coverage.ts';
import { agrees } from '../src/declared.ts';
import type { OisRecord } from '../src/document.ts';
import { validate } from '../src/index.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'valid');

const load = (name: string): OisRecord => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const r21 = (document: OisRecord) =>
  validate(document)
    .reports.filter((r) => r.rule === 'R21')
    .map((r) => [r.level, r.path, r.message]);

const CASES: [unknown, [number, number] | undefined, boolean][] = [
  [0.33, [1, 3], true],
  [0.3333, [1, 3], true],
  [0.3, [1, 3], false], // counts as 0.30
  [0.34, [1, 3], false],
  [0.37, [3, 8], true], // a tie agrees both ways
  [0.38, [3, 8], true],
  [0.36, [3, 8], false],
  [0.66667, [2, 3], true], // more than four places count as four
  [0.6666, [2, 3], false],
  [1, [1, 1], true],
  [1, [3, 5], false],
  [1e-5, [0, 4], true],
  [0.0001, [0, 4], false],
  [-0.004, [0, 4], false],
  [1e300, [1, 1], false],
  [5e-324, [0, 1], true],
  [true, [1, 1], false],
  ['0.5', [1, 2], false],
  [Number.NaN, [1, 2], false],
  [Number.POSITIVE_INFINITY, [1, 2], false],
  [0, undefined, false], // no criterion in scope
];

for (const [declared, computed, expected] of CASES) {
  test(`${JSON.stringify(declared)} ${expected ? 'agrees' : 'does not agree'} with ${computed?.join('/')}`, () => {
    const share: Share | undefined = computed && { part: computed[0], whole: computed[1] };
    assert.equal(agrees(declared, share), expected);
  });
}

test('a value that differs is reported with the computed one', () => {
  const passport = load('passport-coverage-per-intent.json');
  const entry = passport.predicate.assessments[1];
  entry.value = 0.9;
  assert.deepEqual(r21(passport), [
    [
      'violation',
      '$.predicate.assessments[1].value',
      `declared intentCoverage 0.9 of ${entry.subject}, computed 0.5`,
    ],
  ]);
});

test('nothing is compared while a listed bundle is not at hand', () => {
  const passport = load('passport.json');
  const location = 'https://ois.acme.example/bundles/B-1';
  passport.predicate.bundles = [{ location, digest: { sha256: 'ab'.repeat(32) } }];
  const entry = passport.predicate.assessments[0];
  entry.value = 0.9;
  assert.deepEqual(r21(passport), [
    [
      'info',
      '$.predicate.assessments[0]',
      `declared intentCoverage is not checked: the listed bundle ${location} is not at hand`,
    ],
  ]);
  entry.name = 'coverage'; // a fault of the entry itself is a violation all the same
  assert.deepEqual(r21(passport), [
    ['violation', '$.predicate.assessments[0].name', 'the method defines no measurement coverage'],
  ]);
});

test('evidence for a version beyond any number covers nothing', () => {
  const passport = load('passport.json');
  const evidence = passport.predicate.records.find((r: OisRecord) => r.type === 'evidence');
  evidence.criterion = `https://ois.acme.example/intents/INT-142@${'9'.repeat(5000)}#AC-2`;
  assert.deepEqual(
    r21(passport).map(([level]) => level),
    ['violation'],
  );
});
