// collect: records of several runs and releases, each once.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { CollectError, collect } from '../src/collect.ts';
import type { OisRecord } from '../src/document.ts';

const BUNDLE = join(import.meta.dirname, 'fixtures', 'valid', 'bundle.json');
const records = (): OisRecord[] => JSON.parse(readFileSync(BUNDLE, 'utf8')).records;
const first = (type: string) => records().find((r) => r.type === type) as OisRecord;

test('a record written twice is taken once, with the earlier time', () => {
  const actor = first('actor');
  const again = { ...actor, createdAt: '2027-01-01T01:00:00+02:00' };
  assert.deepEqual(collect([actor, again]), [actor]);
  assert.deepEqual(collect([again, actor]), [actor]);
});

test('a malformed time is left to the validation', () => {
  const { createdAt: _, ...undated } = first('actor');
  const actor = first('actor');
  assert.deepEqual(collect([undated, actor]), [actor]);
  assert.deepEqual(collect([{ ...undated, createdAt: 'soon' }, actor]), [actor]);
});

test('an intent written at another time is refused, since its digest covers createdAt', () => {
  const intent = first('intent');
  const again = { ...intent, createdAt: '2027-01-01T00:00:00Z' };
  assert.throws(() => collect([intent, again]), CollectError);
});

test('records that differ in anything else are refused', () => {
  const artifact = first('artifact');
  const other = { ...artifact, createdAt: '2027-01-01T00:00:00Z', path: 'somewhere/else' };
  assert.throws(() => collect([artifact, other]), /R10: two records .* differ in content/);
});

test('of a draft and its approved record, the approved one stays', () => {
  const intent = first('intent');
  const draft = { ...intent, status: 'draft' };
  assert.deepEqual(collect([draft, intent]), [intent]);
  assert.deepEqual(collect([intent, draft]), [intent]);
});
