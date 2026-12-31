# Changelog

`ois-tools` for Node.js. [Semantic Versioning](https://semver.org/); during 0.x any release may
change behaviour.

## Unreleased

## 0.7.1

- Error messages and Markdown keep the text of a document on its line, too.
- Broken Unicode in a document is a violation.

## 0.7.0

- `ois validate` shows who signed a document.
- `ois validate --signer` and `--artifact`: check the expected signer and the file a passport is about.
- Library: `parseSigner()`, `unmet()`, and the signers in the result of `validate()`.
- A document can no longer write lines of its own into the text output.

## 0.6.2

- `ois coverage` reads records of several runs together.

## 0.6.1

- Each release carries a signed Quality Passport.

## 0.6.0

- **Breaking:** version 0.3 of the specification. Check records of version 0.2 with 0.5.
- New rules: restated criteria (R20), declared coverage (R21), withdrawn delegations (R18).
- Library: `shares()` and the types `Measurement` and `Share`.

## 0.5.1

- `ois coverage` compares declared values at two decimals or more.

## 0.5.0

- **Breaking:** version 0.2 of the specification. Check records of version 0.1 with 0.4.
- Delegation (R18), models as actors (R19), conditions on targets, profile `autonomy/v0.1`.

## 0.4.0

- `ois coverage --min` and `--per-intent`; `perIntent()` in the library.

## 0.3.0

- **Breaking:** draft 5 of the specification, with identifiers under `https://openintentschema.io/`.

## 0.2.0

- `ois coverage`: intent coverage by the reference method of Appendix D, per criterion, with the
  check of what a passport declares; text and Markdown output.
- `coverage()`, `passportCoverage()` and `collect()` in the library.

## 0.1.0

- `ois validate`: Appendix B, R1 to R5 and R8 to R17, the profile `regulated/v0.1`, DSSE and
  keyless Sigstore signatures; text, JSON and SARIF output. Passes every conformance fixture of
  the specification.
- `validate()` and the loaders for keys and trusted roots as a library.
