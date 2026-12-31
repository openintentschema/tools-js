# Architecture

## A second implementation

The validator follows the specification and the conformance fixtures, not the Python code. The
modules mirror those of the Python `ois-tools` so that a change to a rule is easy to find in
both, but each rule is written from the specification and `fixtures/README.md`. CI runs both on
the same fixtures (`scripts/compare.ts`); the messages of schema, Sigstore and JSON errors may
differ, rules, levels and paths may not.

## Flow of one check

1. A DSSE envelope or Sigstore bundle is opened and its signature verified (`signing.ts`,
   `keyless.ts`). Its payload is checked from here on; who signed it is kept for R12.
2. Appendix B (`schema.ts`): each record against its own type's definition, with Ajv for JSON
   Schema 2020-12.
3. Only if the schema passes: the integrity rules (`rules.ts`), the declared coverage
   (`declared.ts`) and profiles (`profiles.ts`) on the records (`document.ts`).

## Modules

| Module | Responsibility |
| --- | --- |
| `report.ts` | levels, reports, results |
| `schema.ts` | Appendix B check of a record, a bundle or a passport statement |
| `document.ts` | the records of the input with their JSONPaths, reference resolution, signers |
| `digests.ts` | RFC 8785 canonical JSON, the normal form of a statement, the criterion and intent digests |
| `rules.ts` | one function per integrity rule, in rule order |
| `declared.ts` | R21: the coverage a passport declares, compared with the one its records show |
| `profiles.ts` | the profiles `regulated/v0.3` and `autonomy/v0.2` |
| `signing.ts` | DSSE envelopes, key ids and trusted keys |
| `keyless.ts` | Sigstore bundles, verified offline with `@sigstore/verify` against trusted roots |
| `validator.ts` | `validate()`: signatures, schema, rules |
| `expectations.ts` | what the caller expects beside conformance: `--signer` and `--artifact` |
| `sarif.ts` | SARIF 2.1.0 output, with line numbers from a JSON scanner |
| `collect.ts` | the records of JSON files and directories, each once (R10), of one written twice the earlier; latest approved intents |
| `coverage.ts` | intent coverage by the reference method of Appendix D and its variants |
| `main.ts`, `validate-cli.ts`, `coverage-cli.ts`, `cli.ts` | the `ois` command |

## Design decisions

- **TypeScript that Node.js runs directly.** Only erasable syntax, `.ts` imports rewritten on
  build: tests and scripts need no compile step, and the package ships plain JavaScript.
- **Few dependencies.** Ajv for the schema, the Sigstore libraries for keyless signatures; DSSE,
  canonical JSON and the rules use Node.js only.
- **Same output as the Python tools.** Rules, levels, paths, messages of the integrity rules, exit
  codes and the JSON and SARIF formats match, so either implementation can replace the other in
  a pipeline. Schema messages come from Ajv, keyless verification messages from the Sigstore
  library and JSON errors from the runtime; they are worded differently.
- **Keyless without a fixed identity.** A bundle verifies when its certificate chains to a given
  trusted root and its transparency log entry holds; the certificate identity (issuer, subject)
  is then matched to actors by R12, not fixed in advance. Whether it is the one the caller expects is
  no question of conformance, so `expectations.ts` answers it apart and `conforms` stays as it is.
- **Coverage is an exact share.** `shares()` returns integers, part and whole, and R21 compares a
  declared value with them, so no rounding decides whether it agrees. Only output is rounded, to
  four decimals, half to even on exact ties, and printed as Python prints floats. JavaScript
  reads `5.0` and `5` in JSON as the same number and the Python tools do not: a target of `5.0` is
  shown as `5`, a declared `1` as `1.0`.
- **Declared coverage has one home.** `compare()` in `declared.ts` says of every declared value
  whether it agrees, breaks R21 or cannot be checked; `ois validate` and `ois coverage` only
  present that. Whether the attested value can be checked depends on the envelope, so a `Document`
  keeps whether it was signed and whether every signature is verified.
- **Carry-over follows version numbers.** `carriesOver()` in `rules.ts` walks the versions of an
  intent that the document holds and keeps those reached from the earlier one, by an equal digest
  or by a `restates` that names a version already reached; the same content in another version does
  not count as named. R4 and coverage share it. Drafts state no digest, so it is computed.
- **A minimum per intent.** With `--per-intent`, `--min` is checked for each intent and not again
  for all criteria together: each value is a ratio of sums over the intents, so it lies between
  their lowest and highest value. The check sets the exit code and writes nothing.
- **One specification version.** A release checks the version it was built for, 0.3 since
  draft 7, and rejects records of another: section 7 counts each minor version of 0.x as its own
  major version. Records of v0.2 are checked with version 0.5, records of v0.1 with versions up
  to 0.4.
- **One function for the released build.** `releasedBuild` in `rules.ts` finds the build whose
  release decision covers every statement subject, by its own digest or that of a direct input,
  and of several the one decided last; R16, R21 and the coverage of a passport use it.
- **Grants are compared as written.** `grants.subjects` and `grants.models` of a delegation are
  not references: R18 compares them with the decision's `subject` and `models` as strings, and
  R10 does not ask for the records they name.
- **Diverse coverage reads artifacts.** The models of the test and of the subject are compared by
  `operator` and `name`; when one of the two lists none, it must come from a human.
- **JSON only.** Records are read from JSON; authored YAML drafts never count for coverage, and
  reading YAML exactly as section 7 requires is left to the Python tools.
- **No network access.** Trusted keys and roots are files the verifier chooses.

## The passport of a release

Each release publishes a signed Quality Passport for itself. The reasons are those of the Python
tools, see [The project's own passport](https://github.com/openintentschema/tools/blob/main/docs/architecture.md#the-projects-own-passport);
what differs here:

- **The script comes from `openintentschema/tools`.** `release.yml` checks it out at the release tag
  in `TOOLS`, together with the approved intent. The intent states what the validator reports
  under OIS 0.3 and names no language, so it holds for both packages and is approved once. This
  repository has no `.ois/`; what is specific to it stands in `release-passport.toml`.
- **The signer is this repository.** The jobs are therefore here and not in a shared workflow, whose
  identity the certificate would name instead.
- **The packed file is tested.** `scripts/test-package.ts` unpacks the `.tgz` below `node_modules/`,
  where it finds the locked dependencies, and runs the conformance tests against it. It removes
  `NODE_TEST_CONTEXT` and insists on a result for each fixture, because Node.js skips a test run
  inside another one, and one that ends early, and exits with 0 both times.
- **One script, two release names.** The passport calls the package `ois-tools (npm)`, because the
  Python package has versions of the same number.
- **Checked by both validators.** `check` validates the signed passport with this package and with
  the Python tools, which also fetch the trusted root.
