// Intent coverage by the reference method of Appendix D and its variants. Several listed intents
// are counted together (section 8.2).

import type { TrustMaterial } from '@sigstore/verify';

import { equal } from './digests.ts';
import { Document, NOBODY, type OisRecord, type Signers, split } from './document.ts';
import { isSigstoreBundle, openSigstoreBundle } from './keyless.ts';
import { criterion as criterionOf, releasedBuild, selfDeclared } from './rules.ts';
import { isObject, STATEMENT_TYPE } from './schema.ts';
import { isEnvelope, openEnvelope, type TrustedKey } from './signing.ts';

export const METHOD = 'https://openintentschema.io/methods/basic-intent-coverage/v0.2';
export const NAMES = [
  'intentCoverage',
  'intentCoverageAttested',
  'intentCoverageWeighted',
  'intentCoverageDiverse',
];
const WEIGHTS: Record<string, number> = { high: 3, medium: 2, low: 1 };
export const OPERATORS: Record<string, (a: number, b: number) => boolean> = {
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  eq: (a, b) => a === b,
};

export class CoverageError extends Error {}

export interface Criterion {
  intent: string; // <intent>@<version>
  reference: string; // <intent>@<version>#<key>
  statement: string;
  weight: number;
  counted: string[]; // evidence ids that count
  attested: string[]; // of those, the ones whose test context is not self-declared
  diverse: string[]; // of those, the ones with diverse producers
  reasons: [string, string][]; // (evidence id, why it does not count)
  covered: boolean;
}

export interface Measurement {
  name: string;
  value: number;
  method: string;
}

export class Coverage {
  readonly criteria: Criterion[];

  constructor(criteria: Criterion[]) {
    this.criteria = criteria;
  }

  /** intentCoverage and its variants, rounded to four decimals; none without criteria. */
  measurements(): Measurement[] {
    if (!this.criteria.length) return [];
    const total = this.criteria.reduce((sum, c) => sum + c.weight, 0);
    const share = (covered: (c: Criterion) => boolean) =>
      this.criteria.filter(covered).length / this.criteria.length;
    const fractions = [
      share((c) => c.counted.length > 0),
      share((c) => c.attested.length > 0),
      this.criteria.filter((c) => c.counted.length).reduce((sum, c) => sum + c.weight, 0) / total,
      share((c) => c.diverse.length > 0),
    ];
    return NAMES.map((name, i) => ({ name, value: round(fractions[i] ?? 0), method: METHOD }));
  }

  /** The criteria of each intent version on their own, in the order listed. */
  perIntent(): Map<string, Coverage> {
    const grouped = new Map<string, Criterion[]>();
    for (const criterion of this.criteria) {
      grouped.set(criterion.intent, [...(grouped.get(criterion.intent) ?? []), criterion]);
    }
    return new Map([...grouped].map(([intent, criteria]) => [intent, new Coverage(criteria)]));
  }
}

/** Coverage of a passport: its intents and scope, for the build its release decision names. A
 * signed passport counts its verified signers for the attested variant (R12). */
export function passportCoverage(
  document: unknown,
  trustedKeys: Iterable<TrustedKey> = [],
  trustedRoots: Iterable<TrustMaterial> = [],
): Coverage {
  let statement = document;
  let signers = NOBODY;
  if (isEnvelope(document)) {
    ({ payload: statement, signers } = openEnvelope(document, trustedKeys));
  } else if (isSigstoreBundle(document)) {
    ({ payload: statement, signers } = openSigstoreBundle(document, trustedRoots));
  }
  if (!isObject(statement) || statement._type !== STATEMENT_TYPE) {
    throw new CoverageError('not a passport: expected an in-toto Statement');
  }
  const predicate = statement.predicate as OisRecord;
  const { subjects } = Document.of(statement as OisRecord);
  const build = releasedBuild(documentOf(predicate.records), subjects);
  if (build === undefined) {
    throw new CoverageError(
      'no release decision approves a build that covers every subject of the statement (R16)',
    );
  }
  return coverage(predicate.records, {
    subject: build.id,
    intents: predicate.intents,
    ...(predicate.scope ? { scope: predicate.scope } : {}),
    signers,
  });
}

/** Coverage of the listed intent versions for the release subject (an artifact id); `signers`
 * signed the document carrying the records (R12). */
export function coverage(
  records: OisRecord[],
  options: { subject: string; intents: string[]; scope?: string[]; signers?: Signers },
): Coverage {
  const document = documentOf(records, options.signers);
  const release = document.record(options.subject);
  if (release?.type !== 'artifact') {
    throw new CoverageError(
      `the release subject ${options.subject} is not an artifact among the records`,
    );
  }
  const criteria: Criterion[] = [];
  for (const listed of options.intents) {
    const intent = document.record(listed);
    if (intent?.type !== 'intent') continue;
    const reference = `${intent.id}@${intent.version}`;
    for (const required of intent.criteria as OisRecord[]) {
      if (options.scope !== undefined && !options.scope.includes(`${reference}#${required.key}`)) {
        continue;
      }
      criteria.push(criterionCoverage(document, intent, required, release));
    }
  }
  return new Coverage(criteria);
}

/** Rounded to `digits` decimals, half to even on exact ties. */
export function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  if (scaled - floor === 0.5 && (floor + 0.5) / factor === value) {
    return (floor % 2 === 0 ? floor : floor + 1) / factor;
  }
  return Number(value.toFixed(digits));
}

function criterionCoverage(
  document: Document,
  intent: OisRecord,
  required: OisRecord,
  release: OisRecord,
): Criterion {
  const counted: string[] = [];
  const attested: string[] = [];
  const diverse: string[] = [];
  const reasons: [string, string][] = [];
  for (const entry of document.ofType('evidence')) {
    const evidence = entry.record;
    let why = relevance(document, evidence, intent, required);
    if (why === '') continue; // evidence for another criterion
    why ??= reason(document, evidence, required, release);
    if (why !== undefined) {
      reasons.push([evidence.id, why]);
      continue;
    }
    counted.push(evidence.id);
    const test = document.record(evidence.test) ?? {};
    if (selfDeclared(test, document) === undefined) attested.push(evidence.id);
    if (isDiverse(document, test, document.record(evidence.subject) ?? {}))
      diverse.push(evidence.id);
  }
  return {
    intent: `${intent.id}@${intent.version}`,
    reference: `${intent.id}@${intent.version}#${required.key}`,
    statement: required.statement,
    weight: WEIGHTS[required.criticality ?? ''] ?? 1,
    counted,
    attested,
    diverse,
    reasons,
    covered: counted.length > 0,
  };
}

/** undefined if the evidence is for this criterion now; why not if it is for the same criterion
 * in another version; "" if it concerns another criterion. */
function relevance(
  document: Document,
  evidence: OisRecord,
  intent: OisRecord,
  required: OisRecord,
): string | undefined {
  const [base, rest = ''] = split(evidence.criterion, '@');
  const [version, key = ''] = split(rest, '#');
  if (base !== intent.id || key !== required.key) return '';
  if (version === String(intent.version)) return undefined;
  if (Number(version) > intent.version) return `for the later version ${version}`;
  const earlier = document.record(`${base}@${version}`);
  const seen = earlier !== undefined ? criterionOf(earlier, key) : undefined;
  if (seen === undefined || !equal(seen.digest ?? {}, required.digest ?? {})) {
    return `stale: the criterion changed since version ${version}`;
  }
  return undefined;
}

/** Why a counted-evidence condition of Appendix D fails, or undefined if all hold. */
function reason(
  document: Document,
  evidence: OisRecord,
  required: OisRecord,
  release: OisRecord,
): string | undefined {
  if (evidence.result !== 'pass') return `result is ${evidence.result}`;
  if (evidence.derivedFrom !== 'intent') return `derivedFrom is ${evidence.derivedFrom}`;
  const subject: string | undefined = evidence.subject;
  if (subject === undefined) return 'no subject';
  if (subject !== release.id && !(release.inputs ?? []).includes(subject)) {
    return `subject ${subject} is neither the release subject nor one of its inputs`;
  }
  for (const entry of document.ofType('decision')) {
    if (entry.record.gate === 'evidence-revocation' && entry.record.subject === evidence.id) {
      return `revoked by ${entry.record.id}`;
    }
  }
  const produced = document.record(subject);
  if (produced === undefined) return `subject ${subject} is not among the records`;
  if (Date.parse(evidence.observedAt) <= Date.parse(produced.createdAt)) {
    return `observed at ${evidence.observedAt}, not after its subject was created at ${produced.createdAt}`;
  }
  const target = required.target;
  if (target !== undefined && !meets(evidence, target)) return `no measure ${wanted(target)}`;
  return undefined;
}

/** A target with its conditions, as a reason names it. */
function wanted(target: OisRecord): string {
  const parts = [target.metric, target.statistic, target.operator, String(target.value)];
  if ('window' in target) parts.push(`over ${target.window} or longer`);
  if ('environment' in target) parts.push(`in ${target.environment}`);
  return parts.filter(Boolean).join(' ');
}

/** A measure of the target's metric satisfies its value and states the statistic, a window at
 * least as long and, on the evidence, the environment the target states. */
function meets(evidence: OisRecord, target: OisRecord): boolean {
  if ('environment' in target && evidence.environment !== target.environment) return false;
  const compare = OPERATORS[target.operator];
  return ((evidence.measures ?? []) as OisRecord[]).some(
    (m) =>
      m.name === target.metric &&
      typeof m.value === 'number' &&
      compare?.(m.value, target.value) === true &&
      (!('statistic' in target) || m.statistic === target.statistic) &&
      (!('window' in target) ||
        ('window' in m && windowSeconds(m.window) >= windowSeconds(target.window))),
  );
}

const WINDOW = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** The length of a window (section 4.2): a week is 7 days, a day 24 hours. */
export function windowSeconds(window: string): number {
  const match = WINDOW.exec(window);
  if (match === null) {
    throw new CoverageError(
      `not a window: ${window}; expected weeks, or days and time, such as P2W or PT10M`,
    );
  }
  const [weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = match
    .slice(1)
    .map((part) => Number(part ?? 0));
  return (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds;
}

/** Both artifacts list models and share none by operator and name, or one lists none and was
 * produced by a human. */
function isDiverse(document: Document, test: OisRecord, subject: OisRecord): boolean {
  const [first = [], second = []] = [test, subject].map((artifact) => models(document, artifact));
  if (first.length && second.length) {
    return !first.some((a) => second.some((b) => a.operator === b.operator && a.name === b.name));
  }
  return (
    (!first.length && byHuman(document, test)) || (!second.length && byHuman(document, subject))
  );
}

/** The model actors an artifact lists; an entry that does not resolve stands for itself. */
function models(document: Document, artifact: OisRecord): OisRecord[] {
  return ((artifact.models ?? []) as string[]).map((r) => document.record(r) ?? { name: r });
}

function byHuman(document: Document, artifact: OisRecord): boolean {
  const producer = document.record(artifact.producedBy ?? '');
  return producer?.type === 'actor' && producer.kind === 'human';
}

function documentOf(records: OisRecord[], signers: Signers = NOBODY): Document {
  return new Document(
    records.map((record, i) => ({ record, path: `$.records[${i}]` })),
    { signers },
  );
}
