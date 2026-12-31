// release.yml: who may sign and publish, what a rehearsal leaves out, and that a problem with the
// passport does not reach npm.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
}
interface Job {
  name: string;
  needs?: string | string[];
  if?: string;
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  steps: Step[];
}

const FOLDER = join(import.meta.dirname, '..', '.github', 'workflows');
const text = (name: string) => readFileSync(join(FOLDER, name), 'utf8');
const RELEASE = text('release.yml');
const workflow = parse(RELEASE) as {
  permissions: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<string, Job>;
};
const names = Object.keys(workflow.jobs);

function job(name: string): Job {
  const found = workflow.jobs[name];
  assert.ok(found, `no job ${name}`);
  return found;
}
const holding = (permission: string) =>
  names.filter((name) => job(name).permissions?.[permission] === 'write').sort();
const needs = (name: string) => [job(name).needs ?? []].flat();
const after = (name: string): string[] =>
  names.filter((other) => needs(other).includes(name)).flatMap((other) => [other, ...after(other)]);
const used = (name: string) =>
  new Set(job(name).steps.flatMap(({ uses }) => (uses ? [uses.split('@')[0]] : [])));
const scripts = (name: string) =>
  job(name)
    .steps.map(({ run }) => run ?? '')
    .join('\n');
const condition = (name: string) => job(name).if ?? '';

test('only these jobs can sign or write', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(holding('id-token'), ['publish', 'sign']);
  assert.deepEqual(holding('attestations'), ['sign']);
  assert.deepEqual(holding('contents'), ['release']);
});

test('the jobs that sign or write run no code of the project', () => {
  const download = 'actions/download-artifact';
  assert.deepEqual(used('publish'), new Set(['actions/setup-node', download]));
  assert.deepEqual(used('sign'), new Set([download, 'actions/attest', 'actions/upload-artifact']));
  assert.deepEqual(used('release'), new Set([download]));
  assert.equal(scripts('publish').trim(), 'npm publish ois-tools-*.tgz --access public');
  assert.equal(scripts('sign').trim(), '');
  assert.match(scripts('release'), /gh release create/);
  assert.doesNotMatch(scripts('release'), /\b(npm|npx|node|uv|python3?|bash|sh|ois) /);
});

test('a rehearsal publishes nothing', () => {
  assert.match(condition('publish'), /github\.event_name == 'push'/);
  assert.match(condition('rehearsal'), /github\.event_name == 'workflow_dispatch'/);
  assert.match(condition('release'), /needs\.publish\.result == 'success'/);
  assert.deepEqual(job('publish').environment, {
    name: 'npm',
    url: 'https://www.npmjs.com/package/ois-tools',
  });
  assert.equal(job('rehearsal').environment, 'rehearsal');
});

test('a skipped or failed job does not skip the rest', () => {
  // without a status function GitHub adds success(), which counts every earlier job
  const later = new Set(['publish', 'rehearsal', ...after('publish'), ...after('rehearsal')]);
  for (const name of ['approval', 'passport', 'sign', 'check', 'release'])
    assert.ok(later.has(name));
  for (const name of later) {
    assert.match(condition(name), /!cancelled\(\)/);
    const required = [...condition(name).matchAll(/needs\.(\w+)\.result == 'success'/g)];
    assert.ok(required.length);
    for (const [, needed] of required) assert.ok(needs(name).includes(needed ?? ''));
  }
});

test('only a package that passed the conformance tests is published', () => {
  for (const name of ['publish', 'rehearsal']) {
    assert.match(condition(name), /needs\.build\.result == 'success'/);
    assert.match(condition(name), /needs\.evidence\.outputs\.conformance == 'passed'/);
    assert.doesNotMatch(condition(name), /needs\.evidence\.result/); // recording may fail
  }
  assert.deepEqual(needs('publish'), ['build', 'evidence']);
});

test('nothing is published without approved requirements', () => {
  const allowed = { contents: 'read', 'pull-requests': 'read' };
  assert.deepEqual(job('requirements').permissions, allowed);
  assert.deepEqual(needs('evidence'), ['build', 'requirements']);
  // no condition: without requirements it is skipped, and publish waits for its output
  assert.equal(job('evidence').if, undefined);
  assert.match(scripts('evidence'), /--requirements requirements\.json/);
  assert.ok(
    job('evidence').steps.some((step) => step.with?.pattern === '{sums,requirements}'),
    'the job evidence gets what requirements found',
  );
});

test('a release is no trial', () => {
  assert.doesNotMatch(RELEASE, /--trial/);
});

test('the signer is checked by cosign and by both validators', () => {
  assert.match(scripts('check'), /cosign verify-blob-attestation/);
  const identity = '--certificate-identity "https://github.com/$GITHUB_WORKFLOW_REF"';
  assert.ok(scripts('check').includes(identity));
  const validators = scripts('check').match(/ois validate .*"\$\{expected\[@\]\}"$/gm);
  assert.equal(validators?.length, 2); // each at the end of its line, so nothing hides a failure
  const issuer = 'https://token.actions.githubusercontent.com';
  const signer = `"${issuer}=https://github.com/$GITHUB_WORKFLOW_REF"`;
  const options = `expected=(--signer ${signer}\n  --artifact "$package")\n`;
  assert.ok(scripts('check').includes(options));
  const trial = text('checks.yml');
  assert.match(trial, /expected=\([^)]*--signer "\$\(jq [^)]*\)"\s+--artifact [^)]*\)/);
  assert.equal(trial.match(/ validate passport\.json "\$\{expected\[@\]\}"$/gm)?.length, 2);
});

test('no step hides a failure', () => {
  assert.doesNotMatch(RELEASE, /continue-on-error|\|\| *(true|:|echo)/);
});

test('the logins of the maintainers reach these steps only', () => {
  const holders = names.flatMap((name) =>
    job(name).steps.filter((step) => JSON.stringify(step).includes('RELEASE_APPROVER')),
  );
  assert.equal(holders.length, 2);
  assert.equal(RELEASE.split('secrets.RELEASE_APPROVER').length, 3);
  const command =
    'uv run --project tools --locked --no-dev python tools/scripts/release_passport.py';
  for (const [index, name] of ['requirements', 'approval'].entries()) {
    const script = holders[index]?.run?.trim() ?? '';
    assert.ok(script.startsWith(`${command} ${name} `));
    // one command, whose failure and output nothing else touches
    assert.equal(script.replaceAll('\\\n', '').split('\n').length, 1);
    assert.doesNotMatch(script, /[|;&<>]/);
  }
});

test('the approved job is named as it is called', () => {
  const [step] = job('approval').steps.filter(({ run }) => run?.includes('.py approval '));
  for (const name of ['publish', 'rehearsal']) {
    assert.ok(step?.env?.JOB?.includes(`'${job(name).name}'`));
  }
});

test('the release text comes from the checked passport and is no asset', () => {
  const steps = job('check').steps.map(({ name }) => name);
  assert.ok(steps.indexOf('Who did what') > steps.indexOf('States what was built'));
  assert.match(scripts('check'), /GITHUB_STEP_SUMMARY/); // so that a rehearsal shows it too
  const downloads = job('release').steps.flatMap((step) => (step.uses ? [step.with] : []));
  const files = downloads.find((given) => given?.pattern?.includes('checked'))?.path;
  const summary = downloads.find((given) => given?.name === 'summary')?.path;
  assert.ok(files && summary && files !== summary);
  assert.ok(scripts('release').includes(`cat ${summary}summary.md`));
});

test('the Python tools verify Sigstore bundles only with their extra', () => {
  const commands = scripts('check').match(/uv run .* ois .*/g) ?? [];
  assert.equal(commands.length, 2);
  for (const command of commands) assert.match(command, / --extra sigstore /);
});

test('both workflows use the script from the same release of the tools', () => {
  const pin = /^ {2}TOOLS: ([0-9a-f]{40}) # v(\d+\.\d+\.\d+)$/m;
  const [release, checks] = [pin.exec(RELEASE), pin.exec(text('checks.yml'))];
  assert.ok(release && checks);
  assert.deepEqual([release[1], release[2]], [checks[1], checks[2]]);
  assert.ok(text('checks.yml').includes(`OIS_TOOLS: "${release[2]}"`));
  const checkouts = names.flatMap((name) =>
    job(name).steps.filter((step) => step.with?.repository === 'openintentschema/tools'),
  );
  assert.ok(checkouts.length);
  for (const step of checkouts) assert.equal(step.with?.ref, '$' + '{{ env.TOOLS }}');
});

for (const name of readdirSync(FOLDER)) {
  test(`every action in ${name} is pinned`, () => {
    const lines = text(name)
      .split('\n')
      .filter((line) => line.includes('uses:'));
    assert.ok(lines.length);
    for (const line of lines) assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d/);
  });
}
