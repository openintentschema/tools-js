// scripts/test-package.ts: the conformance tests run against the packed files, and nothing that
// keeps them from running looks like success.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';

const ROOT = join(import.meta.dirname, '..');
const folder = mkdtempSync(join(tmpdir(), 'ois-package-'));
const packed = join(folder, 'packed');

function run(dist: string, report: string) {
  return spawnSync(process.execPath, ['scripts/test-package.ts', dist, report], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

before(() => {
  mkdirSync(packed);
  execFileSync('npm', ['pack', '--silent', '--pack-destination', packed], { cwd: ROOT });
});

test('the packed package passes, and the report names the rules', () => {
  const report = join(folder, 'report.xml');
  const { status, stderr } = run(packed, report);
  assert.equal(status, 0, stderr);
  const names = [...readFileSync(report, 'utf8').matchAll(/<testcase name="([^"]+)"/g)];
  for (const start of ['invalid/R1/', 'invalid/signature/', 'valid/']) {
    assert.ok(names.some(([, name]) => name?.startsWith(start)));
  }
});

function packageOf(name: string, index: string): string {
  const base = join(folder, name);
  mkdirSync(join(base, 'package', 'dist'), { recursive: true });
  writeFileSync(join(base, 'package', 'package.json'), '{"type": "module"}');
  writeFileSync(join(base, 'package', 'dist', 'index.js'), index);
  mkdirSync(join(base, 'dist'));
  execFileSync('tar', ['-czf', join('dist', 'ois-tools-0.0.0.tgz'), 'package'], { cwd: base });
  return join(base, 'dist');
}

test('a package that cannot be loaded fails', () => {
  const broken = packageOf('broken', "throw new Error('broken');\n");
  const { status, stdout } = run(broken, join(folder, 'broken.xml'));
  assert.notEqual(status, 0);
  assert.match(stdout, /Error: broken/); // it was this package that was tested
});

test('a package that ends the run before the tests fails', () => {
  const { status, stderr } = run(packageOf('ends', 'process.exit(0);\n'), join(folder, 'ends.xml'));
  assert.notEqual(status, 0);
  assert.match(stderr, /(\d+) of \1 fixtures have no result/);
});

test('no package and several packages are refused', () => {
  const none = join(folder, 'none');
  const two = join(folder, 'two');
  mkdirSync(none);
  mkdirSync(two);
  writeFileSync(join(two, 'a.tgz'), '');
  writeFileSync(join(two, 'b.tgz'), '');
  for (const dist of [none, two]) {
    const { status, stderr } = run(dist, join(folder, 'refused.xml'));
    assert.notEqual(status, 0);
    assert.ok(stderr.includes(`expected one .tgz in ${dist}`));
  }
  assert.ok(!existsSync(join(folder, 'refused.xml')));
});
