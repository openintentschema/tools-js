// Integrity rules in cases the conformance fixtures leave open.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import type { OisRecord } from '../src/document.ts';
import { validate } from '../src/index.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const NS = 'https://ois.acme.example';
const INTENT = `${NS}/intents/INT-142`;
const BEYOND = '9'.repeat(5000); // a version no number holds

const load = (path: string): OisRecord => JSON.parse(readFileSync(join(FIXTURES, path), 'utf8'));
const records = (document: OisRecord): OisRecord[] =>
  document.records ?? document.predicate.records;
const get = (document: OisRecord, id: string) =>
  records(document).find((r) => r.id === id) as OisRecord;
const version = (document: OisRecord, number: number) =>
  records(document).find((r) => r.type === 'intent' && r.version === number) as OisRecord;
const reports = (document: OisRecord, rule: string) =>
  validate(document).reports.filter((r) => r.rule === rule);
const levels = (document: OisRecord, rule: string) => reports(document, rule).map((r) => r.level);
const paths = (document: OisRecord, rule: string) => reports(document, rule).map((r) => r.path);

test('R10: a restated criterion is a reference', () => {
  const bundle = load('valid/restated-context.json');
  const second = version(bundle, 2);
  second.criteria[1].restates = `${NS}/intents/INT-999@1#AC-2`;
  const at = `$.records[${records(bundle).indexOf(second)}].criteria[1].restates`;
  assert.deepEqual(paths(bundle, 'R10'), [at]);
});

test('R10: the subject of a measurement is a reference', () => {
  const bundle = load('valid/bundle.json');
  const missing = { name: 'x', value: 1, subject: `${NS}/artifacts/ART-999` };
  const expected: string[] = [];
  for (const [index, record] of records(bundle).entries()) {
    const name = { evidence: 'measures', decision: 'assessments' }[record.type as string];
    if (name === undefined) continue;
    record[name] = [{ name: 'y', value: 1 }, missing];
    expected.push(`$.records[${index}].${name}[1].subject`);
  }
  assert.ok(expected.length >= 2);
  assert.deepEqual(paths(bundle, 'R10'), expected);
});

test('R18: a withdrawal and a decision are compared as moments', () => {
  const bundle = load('valid/delegation-revoked-later.json');
  get(bundle, `${NS}/decisions/DEC-882`).decidedAt = '2026-10-19T11:30:00+02:00'; // merge: 09:42Z
  const merge = records(bundle).indexOf(get(bundle, `${NS}/decisions/DEC-881`));
  const [report, ...others] = reports(bundle, 'R18');
  assert.deepEqual(others, []);
  assert.equal(report?.level, 'violation');
  assert.equal(report?.path, `$.records[${merge}].authority`);
  assert.match(report?.message ?? '', /withdrawn at 2026-10-19T11:30:00\+02:00 by .*DEC-882/);
});

test('R18: an unresolved withdrawn delegation is left to R10', () => {
  const bundle = load('valid/delegation-revoked-later.json');
  const withdrawal = get(bundle, `${NS}/decisions/DEC-882`);
  withdrawal.subject = `${NS}/decisions/DEC-000`;
  const violations = validate(bundle).reports.filter((r) => r.level === 'violation');
  assert.deepEqual(
    violations.map((r) => [r.rule, r.path]),
    [['R10', `$.records[${records(bundle).indexOf(withdrawal)}].subject`]],
  );
});

/** Three versions of AC-2, of which the second restates the first and the third equals the
 * second; the evidence is for the third and its test saw the first. */
function threeVersions(): OisRecord {
  const passport = load('valid/restated-criterion-kept-later.json');
  get(passport, `${NS}/evidence/EV-9021`).criterion = `${INTENT}@3#AC-2`;
  return passport;
}

test('R4: a context carries over in several steps', () => {
  const passport = threeVersions();
  assert.deepEqual(levels(passport, 'R4'), []);
  delete version(passport, 2).criteria[1].restates;
  assert.deepEqual(levels(passport, 'R4'), ['violation']);
});

test('R4: a context carries over through a draft without digests', () => {
  const passport = threeVersions();
  const draft = version(passport, 2);
  draft.status = 'draft';
  delete draft.digest;
  for (const criterion of draft.criteria) delete criterion.digest;
  assert.deepEqual(levels(passport, 'R4'), []);
});

test('R4: a restatement of an older version does not vouch for the one in between', () => {
  const passport = threeVersions();
  version(passport, 3).criteria[1].restates = `${INTENT}@1#AC-2`;
  version(passport, 2).criteria[1] = structuredClone(version(passport, 1).criteria[1]);
  const producer = get(passport, `${NS}/artifacts/ART-304`);
  producer.context = [`${INTENT}@1`];
  assert.deepEqual(levels(passport, 'R4'), []);
  producer.context = [`${INTENT}@2`]; // the same content as version 1, but not the version named
  assert.deepEqual(levels(passport, 'R4'), ['violation']);
});

test('R20: an unresolved restatement is left to R10', () => {
  const bundle = load('valid/restated-context.json');
  records(bundle).splice(records(bundle).indexOf(version(bundle, 1)), 1);
  const at = `$.records[${records(bundle).indexOf(version(bundle, 2))}].criteria[1].restates`;
  assert.deepEqual(levels(bundle, 'R20'), []);
  assert.ok(paths(bundle, 'R10').includes(at));
});

test('R20: targets are compared as JSON values', () => {
  const bundle = load('valid/restated-context.json');
  const restated = version(bundle, 2).criteria[2];
  restated.restates = `${INTENT}@1#NFR-1`;
  restated.target = Object.fromEntries(Object.entries(restated.target).reverse());
  assert.deepEqual(levels(bundle, 'R20'), ['info']); // the digests are equal
  delete restated.target;
  assert.deepEqual(levels(bundle, 'R20'), ['violation']);
});

test('R20: a version beyond any number is no earlier one', () => {
  const bundle = load('valid/restated-context.json');
  version(bundle, 2).criteria[1].restates = `${INTENT}@${BEYOND}#AC-2`;
  assert.deepEqual(levels(bundle, 'R20'), ['violation']);
});
