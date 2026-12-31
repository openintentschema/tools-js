// Validation reports with the three levels of spec section 11.1.

/** violation: a MUST is broken; warning: a rule asks for a report; info: a SHOULD is not followed. */
export type Level = 'violation' | 'warning' | 'info';

export interface Report {
  level: Level;
  rule: string; // "schema", "signature", R1 to R21, or a profile rule such as regulated/P1
  message: string;
  path: string; // JSONPath into the input document
}

/** Like the `identity` of an actor (section 4.4). */
export type Identity = { issuer: string; subject: string } | { keyId: string };

export interface Result {
  reports: Report[];
  conforms: boolean; // no violation
  signers: Identity[]; // as verified
  subjects: Record<string, string>[]; // digests of a passport's files
}

export function result(
  reports: Report[],
  signers: Identity[] = [],
  subjects: Record<string, string>[] = [],
): Result {
  const conforms = !reports.some((r) => r.level === 'violation');
  return { reports, conforms, signers, subjects };
}

/** A UTF-16 code unit as JSON escapes it. */
export function escaped(unit: string): string {
  return `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

/** Text of a document as one line of output: it can neither start a line of its own nor change what
 * the terminal shows. */
export function oneLine(text: string): string {
  return text.replace(
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    escaped,
  );
}
