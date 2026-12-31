// Validate a parsed OIS document: signatures, then Appendix B, then the rules of section 5.

import type { TrustMaterial } from '@sigstore/verify';

import { check as checkDeclared } from './declared.ts';
import { Document, type OisRecord } from './document.ts';
import { open } from './keyless.ts';
import { check as checkProfiles } from './profiles.ts';
import { type Result, result } from './report.ts';
import { check as checkRules } from './rules.ts';
import { check as checkSchema, isObject } from './schema.ts';
import { isVerified, type TrustedKey } from './signing.ts';

export interface Options {
  trustedKeys?: Iterable<TrustedKey>;
  trustedRoots?: Iterable<TrustMaterial>;
  profiles?: Iterable<string>; // profile URIs to check besides those the records list
}

/** Check a record, bundle, passport, DSSE envelope or Sigstore bundle, and the profiles its
 * records list or `profiles` names. Integrity rules run only after the schema passes; report paths
 * on a payload are relative to it. */
export function validate(document: unknown, options: Options = {}): Result {
  const opened = open(document, options.trustedKeys, options.trustedRoots);
  const { payload, signers, reports, signed: enveloped } = opened;
  if (payload === undefined) return result(reports);
  const found = checkSchema(payload);
  let subjects: Record<string, string>[] = [];
  if (!found.length && isObject(payload)) {
    const verified = isVerified(opened);
    const parsed = Document.of(payload as OisRecord, { signers, enveloped, verified });
    found.push(
      ...checkRules(parsed),
      ...checkDeclared(parsed),
      ...checkProfiles(parsed, options.profiles ?? []),
    );
    subjects = parsed.subjects;
  }
  return result([...reports, ...found], signers.asIdentities(), subjects);
}
