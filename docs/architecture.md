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
3. Only if the schema passes: the integrity rules (`rules.ts`) and profiles (`profiles.ts`) on the
   records (`document.ts`).

## Modules

| Module | Responsibility |
| --- | --- |
| `report.ts` | levels, reports, results |
| `schema.ts` | Appendix B check of a record, a bundle or a passport statement |
| `document.ts` | the records of the input with their JSONPaths, reference resolution, signers |
| `digests.ts` | RFC 8785 canonical JSON, the normal form of a statement, the criterion and intent digests |
| `rules.ts` | one function per integrity rule, in rule order |
| `profiles.ts` | the profiles `regulated/v0.2` and `autonomy/v0.1` |
| `signing.ts` | DSSE envelopes, key ids and trusted keys |
| `keyless.ts` | Sigstore bundles, verified offline with `@sigstore/verify` against trusted roots |
| `validator.ts` | `validate()`: signatures, schema, rules |
| `sarif.ts` | SARIF 2.1.0 output, with line numbers from a JSON scanner |
| `collect.ts` | the records of JSON files and directories, each once (R10); latest approved intents |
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
  is then matched to actors by R12, not fixed in advance.
- **Coverage rounds like Python.** Values are rounded to four decimals, half to even on exact
  ties, and printed as Python prints floats, so declared values written by either implementation
  are checked alike.
- **A minimum per intent.** With `--per-intent`, `--min` is checked for each intent and not again
  for all criteria together: each value is a ratio of sums over the intents, so it lies between
  their lowest and highest value. The check sets the exit code and writes nothing.
- **One specification version.** A release checks the version it was built for, 0.2 since
  draft 6, and rejects records of another: section 7 counts each minor version of 0.x as its own
  major version. Records of v0.1 are checked with versions up to 0.4.
- **One function for the released build.** `releasedBuild` in `rules.ts` finds the build whose
  release decision covers every statement subject, by its own digest or that of a direct input;
  R16 and the coverage of a passport both use it.
- **Grants are compared as written.** `grants.subjects` and `grants.models` of a delegation are
  not references: R18 compares them with the decision's `subject` and `models` as strings, and
  R10 does not ask for the records they name.
- **Diverse coverage reads artifacts.** The models of the test and of the subject are compared by
  `operator` and `name`; when one of the two lists none, it must come from a human.
- **JSON only.** Records are read from JSON; authored YAML drafts never count for coverage, and
  reading YAML exactly as section 7 requires is left to the Python tools.
- **No network access.** Trusted keys and roots are files the verifier chooses.
