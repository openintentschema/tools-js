# ois-tools (JavaScript)

[![npm](https://img.shields.io/npm/v/ois-tools)](https://www.npmjs.com/package/ois-tools)
[![Checks](https://github.com/openintentschema/tools-js/actions/workflows/checks.yml/badge.svg)](https://github.com/openintentschema/tools-js/actions/workflows/checks.yml)

The validator of the [Open Intent Schema (OIS)](https://openintentschema.io) for Node.js, the
open data standard that links what was required to what was built and to the evidence in
between. It checks records, bundles and Quality Passports against the specification: the JSON
Schema of Appendix B, the integrity rules R1 to R5 and R8 to R21, the profiles `regulated/v0.3`
and `autonomy/v0.2`, DSSE signatures and keyless Sigstore signatures. And it recomputes the intent
coverage a passport declares. It targets specification v0.3 (working draft 7); records of v0.2
are checked by version 0.5, records of v0.1 by versions up to 0.4.

It is the second implementation of the validator, next to the Python
[`ois-tools`](https://github.com/openintentschema/tools), and passes the same conformance
fixtures. The Python package also writes records; this one checks them: `ois validate` and
`ois coverage`.

## Install

```bash
npx ois-tools validate passport.json          # without installing
npm install -g ois-tools                      # then: ois validate passport.json
npm install --save-dev ois-tools              # in a project: npx ois validate passport.json
```

Node.js 24 or later.

## Official packages

Published only as [`ois-tools` on PyPI](https://pypi.org/project/ois-tools/),
[`ois-tools` on npm](https://www.npmjs.com/package/ois-tools) and
`ghcr.io/openintentschema/ois-tools`, each built and signed by a workflow of the
`openintentschema` organization on GitHub (on npm from version 0.2.0; 0.1.0 was published by hand). A package under another name or scope is not part of
the project. How to check where a download was built:
[Official packages](https://openintentschema.io/develop/tools/#official-packages).

### Verifying a release

From 0.6.1 on, each [GitHub release](https://github.com/openintentschema/tools-js/releases) carries
the package as published on npm, `SHA256SUMS` and a signed Quality Passport,
`ois-tools-<version>.passport.sigstore.json`. The passport states what the validator has to do (an
approved intent with a criterion per rule), how the conformance tests of this package ended, and
who approved the release. The text of the release shows the same as tables.

It declares an intent coverage of 0, and that is meant so: the same agent wrote code and tests, so
no result counts as independent evidence, although every test passed.

`ois` checks that the passport conforms to the specification, that the release workflow of this
repository signed it at the tag of that version, and that it is about this file. `npm pack` fetches
the package from npm; the trusted root comes from the Python tools, since the ones here open no
network connection:

```bash
version=<version>
workflow=https://github.com/openintentschema/tools-js/.github/workflows/release.yml@refs/tags/v$version
npm pack ois-tools@$version
curl -LO https://github.com/openintentschema/tools-js/releases/download/v$version/ois-tools-$version.passport.sigstore.json
uvx --from 'ois-tools[sigstore]' ois trust update --output trusted_root.json
npx ois-tools validate ois-tools-$version.passport.sigstore.json \
  --trusted-root trusted_root.json \
  --signer "https://token.actions.githubusercontent.com=$workflow" \
  --artifact ois-tools-$version.tgz
```

A program should not be the only one to vouch for itself. [cosign](https://docs.sigstore.dev/cosign/)
3 or later, from another project, checks the signer and the file independently:

```bash
cosign verify-blob-attestation ois-tools-$version.tgz \
  --bundle ois-tools-$version.passport.sigstore.json \
  --type https://openintentschema.io/passport/v0.3 \
  --certificate-identity $workflow \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Validate

```bash
ois validate bundle.json passport.json
ois validate passport.dsse.json --trusted-key keys/
ois validate passport.sigstore.json --trusted-root trusted_root.json
ois validate passport.json --profile regulated/v0.3
ois validate passport.json --format sarif > ois.sarif
```

| Option | Meaning |
| --- | --- |
| `--format` | `text` (default), `json`, or `sarif` for GitHub code scanning and IDEs |
| `--trusted-key` | a PEM public key, a directory of `*.pub` files, or `KEYID=FILE`; repeatable |
| `--trusted-root` | a Sigstore trusted root, or JSON lines as `gh attestation trusted-root` writes them; repeatable |
| `--profile` | also check a profile, by URI or name (`regulated/v0.3`, `autonomy/v0.2`); records may list it too; repeatable |
| `--signer` | who has to have signed: `ISSUER=SUBJECT` of a certificate, or a key id; repeatable, and each one has to |
| `--artifact` | a file whose SHA-256 the passport has to name; needs `--signer`; repeatable |

Exit code 0 means every file conforms (warnings and info allowed), 1 a violation or an unmet
`--signer` or `--artifact`, 2 that an argument or file could not be read. Rules, levels, paths, exit
codes and formats are the same as those of the Python `ois validate`; only the wording of schema
errors, of Sigstore verification failures and of errors in JSON, files and arguments differs.

Each report has a level, a rule and a JSONPath:

```
passport.json: warning [R12] $.predicate.records[7].context: context is self-declared: no contextRecordedBy
```

| Level | Meaning |
| --- | --- |
| `violation` | a MUST is broken; the file does not conform |
| `warning` | a rule asks for a report, for example a self-declared context (R12) |
| `info` | a SHOULD is not followed, or a declared value could not be checked (R21) |

Signatures are checked offline: DSSE envelopes with Ed25519 or ECDSA keys you trust, Sigstore
bundles against trusted roots you give. The signer's key id or certificate identity then counts
for R12, so a context recorded and signed by another actor is attested. Each verified signer is
shown; anyone can sign a passport that conforms, so say with `--signer` whom you expect. What is not
met is no violation of the specification: `conforms` stays as it is, and `--format json` lists it
under `unmet`.

A passport conforms only if the coverage it declares under the method of Appendix D agrees with the
one its records show (R21). Attested coverage is compared once every signature of the passport is
verified, so give the trusted keys or roots; until then, and while the passport lists external
`bundles`, the report is an info.

## Coverage

```bash
ois coverage passport.json                        # also checks the coverage the passport declares
ois coverage passport.dsse.json --trusted-key keys/   # with the attested variant
ois coverage .ois/ --build "$BUILD"               # before the passport: what is still missing
ois coverage passport.json --format markdown >> "$GITHUB_STEP_SUMMARY"
ois coverage passport.json --per-intent --min intentCoverage=0.8   # exit code 1 below the minimum
```

```
https://ois.acme.example/intents/INT-142@1#AC-1  not covered
    no evidence
https://ois.acme.example/intents/INT-142@1#AC-2  covered  https://ois.acme.example/evidence/EV-9021
intentCoverage 0.5 (declared 0.5)
intentCoverageAttested 0.0
intentCoverageWeighted 0.5
intentCoverageDiverse 0.5
```

Intent coverage follows the reference method of Appendix D, with its attested, weighted and
diverse variants. Evidence for a criterion with a target counts only under the target's
conditions: the same statistic, a window at least as long and the same environment. Evidence for
an earlier version of an intent counts while the criterion is unchanged or restated (`restates`,
R20). `--intent` and `--scope` choose what counts for records; a passport names its own. Records
are read from JSON files and directories; YAML drafts are read by the Python tools.

`--min NAME=VALUE` makes a pipeline job fail below a minimum, a share from 0 to 1; repeat it for
several measurements. `--per-intent` also shows the coverage of each intent and applies the
minimum to each of them instead of to all criteria together. The command records no decision;
without criteria in scope a minimum is not met.

Exit code 1 means the declared coverage breaks R21, or a value is below its minimum; 2 that a file
could not be read, the release subject is missing or a minimum is malformed. A declared value
agrees when it is within half a unit of its last decimal place, counted as two places at least
and four at most. The coverage declared for one intent (`subject`) is shown with `--per-intent`
and checked in any case. The output is the same as that of the Python `ois coverage`.

## As a library

```js
import { readFileSync } from 'node:fs';
import { loadTrustedKeys, validate } from 'ois-tools';

const passport = JSON.parse(readFileSync('passport.dsse.json', 'utf8'));
const result = validate(passport, { trustedKeys: loadTrustedKeys(['keys/']) });
if (!result.conforms) console.error(result.reports);
```

`validate(document, { trustedKeys, trustedRoots, profiles })` returns `{ conforms, reports, signers,
subjects }`: the verified signers, and the digests of the files a passport names. `unmet(result,
signers, artifacts)` answers what `--signer` and `--artifact` do, with signers from `parseSigner(text)`
and a map of file names to SHA-256.
`passportCoverage(passport, trustedKeys, trustedRoots)` and `coverage(records, { subject,
intents, scope })` return the coverage per criterion, its `measurements()`, the exact `shares()`
behind them and, with `perIntent()`, the coverage of each intent.
`loadTrustedRoots(files)` reads Sigstore trusted roots, `resolveProfile(name)` a profile URI.

## Privacy

`ois validate` and `ois coverage` open no network connection. They read the files and keys they
are given and print the result.

## Documentation

- [Specification, schema and conformance fixtures](https://github.com/openintentschema/openintentschema)
- [Reference tools](https://openintentschema.io/develop/tools/) on the website
- [Architecture](docs/architecture.md): how the validator is built, and why

## Contributing

See [CONTRIBUTING.md](.github/CONTRIBUTING.md). Changes to what counts as valid start in the
specification repository.

## License

Apache-2.0, see [LICENSE](LICENSE).
