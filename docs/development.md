# Development

How to work on `ois-tools` for Node.js. How it is built: [architecture.md](architecture.md).
Rules for contributions: [CONTRIBUTING.md](../.github/CONTRIBUTING.md).

## Setup and checks

Requires Node.js 24 or later.

```bash
npm ci                     # node_modules from package-lock.json
npm test                   # all tests, including every conformance fixture
npm run check              # strict type check and Biome
npm run build              # dist/ for the package
npm run test:package -- <folder with the .tgz> <report.xml>   # conformance tests on the packed file
```

CI (`.github/workflows/checks.yml`) runs the same on Node.js 24 and 26, plus a job that checks the
copies from the specification (below), one that compares the results with the Python tools and one
that builds the passport of a release with a throwaway key.

## Copies from the specification

The schema, the examples and the conformance fixtures are copies from the
[specification repository](https://github.com/openintentschema/openintentschema). Never edit
them here. To update them, check out the specification next to this repository, commit there,
and run:

```bash
node scripts/sync-spec.ts ../openintentschema
```

The script refuses a checkout with uncommitted changes and records its commit in `spec.lock`.
CI checks out the specification at that commit and fails if a copy differs
(`sync-spec.ts --check`). Push the specification first, then this repository.

A new draft changes the passport that the keyless fixtures sign. Until their Sigstore bundle is
recorded again on `main` of the specification, `valid/keyless-passport.json` and
`invalid/signature/keyless-tampered.json` are absent from the copies, and the command line test
for keyless passports is skipped. Sync again once the specification carries the new bundle.

## Same results as the Python tools

`scripts/compare.ts` runs both implementations on every fixture: `validate` must give the same
rules, levels and paths, and the same messages for the integrity and profile rules; `coverage`
the same output and exit code. CI runs it against the Python release in `OIS_TOOLS` of
`checks.yml`; locally against a checkout of
[openintentschema/tools](https://github.com/openintentschema/tools):

```bash
node scripts/compare.ts ../tools/.venv/bin/ois
```

When the copied fixtures change what the validator reports, change both implementations and set
`OIS_TOOLS` to the Python release that follows the same specification commit.

## Releases

1. Add the changes under a new version in `CHANGELOG.md`, set `version` in `package.json` and
   update `package-lock.json` with `npm install --package-lock-only`.
2. Say who wrote what: `release-passport.toml` names the version of the agent that made the latest
   change and every model that took part, each with `since`, the time it was first named. Agents
   enter themselves (AGENTS.md); use the same lines as in `openintentschema/tools`.
3. Set `TOOLS` in `release.yml` and `checks.yml` to the commit of the newest release tag of
   `openintentschema/tools`, and `OIS_TOOLS` to its version; a test compares them.
4. Merge to `main` and wait for CI.
5. Rehearse if the release jobs, `scripts/test-package.ts`, `release-passport.toml`, `TOOLS` or the
   secret `RELEASE_APPROVER` changed: *Actions → Publish to npm → Run workflow* on `main`, then
   approve `rehearsal`. It ends with `check` and publishes no package and no release; the signature
   is entered in the public transparency log all the same.
6. Push a tag: `git tag v<version> && git push origin v<version>`. Approve `npm` once the job
   `evidence` is green, not before.

When a release follows a new Python release (`OIS_TOOLS`), publish the Python tools first: the
comparison job installs that version from PyPI and fails until it is there.

The workflow `.github/workflows/release.yml` checks that tag and version match, runs the tests,
packs the package, smoke-tests it from a clean install and publishes it to npm with trusted
publishing: no stored token, and npm records a signed provenance of where it was built. The `npm`
environment asks a maintainer to approve each release and accepts only tags `v*`
(*Settings → Environments → npm*). A published version cannot be replaced; fix forward with a
new version.

The trusted publisher is set on npmjs.com under *ois-tools → Settings → Trusted publishing*:
GitHub Actions, organization `openintentschema`, repository `tools-js`, workflow `release.yml`,
environment `npm`, and under *Allowed actions* `npm publish`. Without that permission npm answers
`E403 OIDC permission denied for this action`. A connection cannot be edited, only deleted and
created again. npm only offers trusted publishing for a package that exists, so version 0.1.0 was
published once by hand.

Beside it, the workflow publishes the signed passport of the release as a GitHub release (reasons:
[architecture.md](architecture.md#the-passport-of-a-release)). For that:

- **Approve `npm` as a person in the secret `RELEASE_APPROVER`.** Without the approval of such a
  person there is no passport. The secret has the format described in the
  [Python tools](https://github.com/openintentschema/tools/blob/main/docs/development.md#releases);
  as a secret of the organization it serves both repositories.
- **If `evidence` is red, reject the release.** `npm` still asks for the approval when the tests
  passed and only recording them failed; approving then gives a version without a passport.
- **If `passport`, `sign`, `check` or `release` fails,** choose *Re-run failed jobs*, never *Re-run
  all jobs*: GitHub returns no approval once a run has a second attempt.
- **If `requirements` fails,** the newest intent in `openintentschema/tools` at the commit in `TOOLS`
  is not approved, or GitHub did not answer; its message says which. The secret has to be the same as
  there.
- **If `build`, `requirements`, `evidence` or `publish` fails, or the release was rejected,** do not re-run any job,
  for the same reason. As long as npm does not have the version, delete the tag, push it again and
  approve the new run; a defect needs its correction on `main` first.
- **If `approval` fails,** the version stays without a passport, because npm refuses a version it
  already has. The next patch gets one.

Set once, on GitHub in *Settings*: the secret `RELEASE_APPROVER`, the environment `rehearsal` with
the maintainers as required reviewers, and *Enable release immutability* (*General → Releases*). In
the environments `npm` and `rehearsal`, *Allow administrators to bypass configured protection rules*
is off, so that no release goes out without a review.

After a release, check the package from the registry itself, since `npm view` caches:

```bash
curl -s https://registry.npmjs.org/ois-tools | jq '."dist-tags"'
npx -y ois-tools@<version> --version
npm audit signatures                 # in a project that installed it: provenance verified
```

Then update the guides on the website (specification repository, `site/src/content/docs/`)
that describe a changed command.

## Conventions

- Newest released versions of Node.js, TypeScript, libraries and GitHub Actions, looked up
  rather than remembered; exact versions in `package.json`; Actions pinned to a commit SHA with
  the version as a comment. Dependencies are updated by hand, without bots.
- TypeScript that Node.js runs directly (`erasableSyntaxOnly`), Biome with line width 100.
- English in code and documentation; rule IDs and levels exactly as in the specification.
- Every commit carries a DCO sign-off: `git commit -s -m "<what changed>"`, one line.
- No network access at run time: commands read the files and keys they are given.
