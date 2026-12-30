// R21: the coverage a passport declares under the method of Appendix D, compared with the one its
// records show.

import { documentCoverage, METHOD, NAMES, number, round, type Share } from './coverage.ts';
import type { Document, OisRecord } from './document.ts';
import type { Report } from './report.ts';
import { releasedBuild } from './rules.ts';

/** One entry of `assessments` under the method. */
export interface Declared {
  path: string;
  name: string;
  subject: string | undefined; // one intent version; undefined for all listed intents together
  value: unknown;
  fault?: string; // how it breaks R21
  unchecked?: string; // why it cannot be compared
}

/** Every entry of a passport under the method; none without a release subject (R16). */
export function compare(document: Document): Declared[] {
  const { passport } = document;
  if (passport === undefined || releasedBuild(document, document.subjects) === undefined) return [];
  const listed = ((passport.assessments ?? []) as OisRecord[])
    .map((entry, index) => ({ entry, path: `$.predicate.assessments[${index}]` }))
    .filter(({ entry }) => entry.method === METHOD);
  if (!listed.length) return [];
  const result = documentCoverage(document);
  const each = result.perIntent();
  return listed.map(({ entry, path }) => {
    const { name, subject, value } = entry as { name: string; subject?: string; value: unknown };
    const found = { name, subject, value };
    if (!NAMES.includes(name)) {
      return { ...found, path: `${path}.name`, fault: `the method defines no measurement ${name}` };
    }
    if (subject !== undefined && !passport.intents.includes(subject)) {
      const fault = `${subject} is not one of the passport's intents`;
      return { ...found, path: `${path}.subject`, fault };
    }
    const reason = unchecked(document, name);
    if (reason !== undefined) return { ...found, path, unchecked: reason };
    const computed = (subject === undefined ? result : each.get(subject))?.shares().get(name);
    if (agrees(value, computed)) return { ...found, path };
    const shown = `declared ${name} ${number(value)}${subject ? ` of ${subject}` : ''}`;
    const fault =
      computed === undefined
        ? `${shown}, but no criterion is in scope`
        : `${shown}, computed ${number(round(computed))}`;
    return { ...found, path: `${path}.value`, fault };
  });
}

export function check(document: Document): Report[] {
  return compare(document).flatMap(({ name, path, fault, unchecked: reason }): Report[] => {
    if (fault !== undefined) return [{ level: 'violation', rule: 'R21', message: fault, path }];
    if (reason === undefined) return [];
    const message = `declared ${name} is not checked: ${reason}`;
    return [{ level: 'info', rule: 'R21', message, path }];
  });
}

/** Whether the two differ by at most half a unit of the last decimal place declared, counted as
 * two places at least and four at most. */
export function agrees(declared: unknown, computed: Share | undefined): boolean {
  if (computed === undefined || typeof declared !== 'number' || !Number.isFinite(declared)) {
    return false;
  }
  // The shortest digits that read back as the number, as an integer times a power of ten.
  const [digits = '', power] = declared.toExponential().split('e');
  const decimals = digits.split('.')[1]?.length ?? 0;
  const exponent = Number(power) - decimals;
  const places = Math.max(2, Math.min(4, -exponent));
  const integer = BigInt(digits.replace('.', ''));
  const above = integer * 10n ** BigInt(Math.max(0, exponent));
  const below = 10n ** BigInt(Math.max(0, -exponent));
  const [part, whole] = [BigInt(computed.part), BigInt(computed.whole)];
  const difference = above * whole - part * below; // over below * whole
  const size = difference < 0n ? -difference : difference;
  return size * 2n * 10n ** BigInt(places) <= below * whole;
}

function unchecked(document: Document, name: string): string | undefined {
  const bundles = (document.passport?.bundles ?? []) as OisRecord[];
  if (bundles[0] !== undefined) return `the listed bundle ${bundles[0].location} is not at hand`;
  if (name !== 'intentCoverageAttested' || document.verified) return undefined;
  return document.enveloped
    ? 'not every signature of the passport is verified'
    : 'the passport is not signed';
}
