// What the caller expects beside conformance: who signed a document, and which files a passport is
// about. An unmet expectation is no violation of the specification, so it is no `Report`.

import type { Identity, Result } from './report.ts';
import { SigningError } from './signing.ts';

/** ISSUER=SUBJECT of a certificate, whose issuer is a web address, or otherwise a key id. */
export function parseSigner(text: string): Identity {
  const at = text.indexOf('=');
  const issuer = at < 0 ? text : text.slice(0, at);
  if (text && !/^https?:\/\//.test(issuer)) return { keyId: text };
  const subject = at < 0 ? '' : text.slice(at + 1);
  if (!subject) {
    throw new SigningError(`'${text}': expected ISSUER=SUBJECT or a key id as signer`);
  }
  return { issuer, subject };
}

/** Each of `signers` that did not sign, and each file of `artifacts` (name to SHA-256) the passport
 * does not name. */
export function unmet(
  result: Result,
  signers: Iterable<Identity>,
  artifacts: Iterable<[string, string]>,
): string[] {
  const why = result.signers.length ? ' did not sign it' : ': no verified signature';
  const signed = new Set(result.signers.map(parts));
  const named = new Set(result.subjects.map(({ sha256 }) => sha256));
  return [
    ...[...signers]
      .filter((signer) => !signed.has(parts(signer)))
      .map((signer) => `expected signer ${nameOf(signer)}${why}`),
    ...[...artifacts]
      .filter(([, digest]) => !named.has(digest))
      .map(([name, digest]) => `${name} (sha256 ${digest}) is not a file this passport names`),
  ];
}

function parts(signer: Identity): string {
  return JSON.stringify('keyId' in signer ? [signer.keyId] : [signer.issuer, signer.subject]);
}

/** As the output says it. */
export function signature(signer: Identity): string {
  return 'keyId' in signer ? `signed with ${nameOf(signer)}` : `signed by ${nameOf(signer)}`;
}

function nameOf(signer: Identity): string {
  return 'keyId' in signer ? `key ${signer.keyId}` : `${signer.subject} (${signer.issuer})`;
}
