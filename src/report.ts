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
