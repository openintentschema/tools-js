// Run the conformance tests against the packed package, with the locked dependencies.
//
//   node scripts/test-package.ts <folder with the .tgz> <JUnit report to write>

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const [folder, target] = process.argv.slice(2);
if (!folder || !target) throw new Error('usage: node scripts/test-package.ts <folder> <report>');
const [archive, ...others] = readdirSync(folder).filter((name) => name.endsWith('.tgz'));
if (!archive || others.length) throw new Error(`expected one .tgz in ${folder}`);

// below node_modules, where the package finds the locked dependencies
const unpacked = join(ROOT, 'node_modules', '.packed');
rmSync(unpacked, { recursive: true, force: true });
mkdirSync(unpacked, { recursive: true });
execFileSync('tar', ['-xzf', resolve(folder, archive), '-C', unpacked]);

const report = resolve(target);
rmSync(report, { force: true });
// inside of another test run Node.js would skip the tests and exit with 0
const { NODE_TEST_CONTEXT: _, ...environment } = process.env;
const { status } = spawnSync(
  process.execPath,
  [
    '--test',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=junit',
    `--test-reporter-destination=${report}`,
    join('tests', 'conformance.test.ts'),
  ],
  {
    cwd: ROOT,
    env: { ...environment, OIS_PACKAGE: join(unpacked, 'package', 'dist', 'index.js') },
    stdio: 'inherit',
  },
);
if (!existsSync(report)) throw new Error('the conformance tests left no report');
if (status === 0) {
  // Node.js also exits with 0 if the process ended before the tests
  const manifest = readFileSync(join(ROOT, 'tests', 'fixtures', 'manifest.json'), 'utf8');
  const { fixtures } = JSON.parse(manifest) as { fixtures: { path: string }[] };
  const results = readFileSync(report, 'utf8');
  const missing = fixtures.filter(({ path }) => !results.includes(`<testcase name="${path}"`));
  if (missing.length)
    throw new Error(`${missing.length} of ${fixtures.length} fixtures have no result`);
}
process.exitCode = status ?? 1;
