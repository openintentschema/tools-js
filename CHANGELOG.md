# Changelog

`ois-tools` for Node.js. [Semantic Versioning](https://semver.org/); during 0.x any release may
change behaviour.

## Unreleased

## 0.5.1

- `ois coverage`: a declared value is compared at two decimals or more. Before, a value written
  without decimals was compared after rounding to a whole number, so a passport that declared
  `intentCoverage` 1.0 agreed with a computed 0.6, and 0.0 with 0.4.

## 0.5.0

Draft 6 of the specification, which is version 0.2: records carry `"ois": "0.2"`, and the
passport predicate type, the schema `$id` and the coverage method URI end in `v0.2`. Records and
passports of version 0.1 are rejected; check them with versions up to 0.4.

- R16: the build of one release decision covers every subject of the statement, by its own
  digest or that of one of its inputs.
- R17: a criterion digest is computed over the normal form of its statement.
- R18, delegation: a decision that names an `authority` rests on an approved delegation to its
  deciding actor that grants its gate, subject and models and holds when it is decided.
- R19, models as actors: `models` lists actors of kind `model`; an artifact produced or a
  decision made by an agent lists at least one. `intentCoverageDiverse` compares the models of
  the test and of the subject.
- Conditions on a target: coverage counts evidence only under the same statistic, a window at
  least as long and the same environment.
- Profiles: `regulated/v0.2` replaces `regulated/v0.1`; the new profile `autonomy/v0.1` with
  rule `autonomy/A1`. The library exports `AUTONOMY`.
- SARIF output describes R18, R19 and `autonomy/A1` and links each profile rule to the page of
  its profile.

## 0.4.0

- `ois coverage --min NAME=VALUE`: exit code 1 below a minimum, for a pipeline that blocks a
  release on its coverage.
- `ois coverage --per-intent`: the coverage of each intent, with the minimum applied to each of
  them.
- `perIntent()` on the coverage a library call returns.
- The package names the editors as author, with a contact address, and where to report issues.

## 0.3.0

- Draft 5 of the specification: the passport predicate type, the schema `$id` and the coverage
  method URI are under `https://openintentschema.io/`; passports with the old placeholder type
  are rejected.
- R16, R17 and the rule IDs `schema` and `signature` are rules of the specification.

## 0.2.0

- `ois coverage`: intent coverage by the reference method of Appendix D, per criterion, with the
  check of what a passport declares; text and Markdown output.
- `coverage()`, `passportCoverage()` and `collect()` in the library.

## 0.1.0

- `ois validate`: Appendix B, R1 to R5 and R8 to R17, the profile `regulated/v0.1`, DSSE and
  keyless Sigstore signatures; text, JSON and SARIF output. Passes every conformance fixture of
  the specification.
- `validate()` and the loaders for keys and trusted roots as a library.
