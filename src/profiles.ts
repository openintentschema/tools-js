// Profiles this validator knows (section 10.2). A profile applies when a record lists it or the
// verifier asks for it; its rules are reported as violations under the profile's rule IDs.

import type { Document, OisRecord } from './document.ts';
import type { Report } from './report.ts';

export const REGULATED = 'https://openintentschema.io/profiles/regulated/v0.2';
export const AUTONOMY = 'https://openintentschema.io/profiles/autonomy/v0.1';
const AUTONOMY_EXTENSION = 'io.openintentschema.autonomy';
export const NAMES: Record<string, string> = {
  'regulated/v0.2': REGULATED,
  'autonomy/v0.1': AUTONOMY,
};

export class ProfileError extends Error {}

/** The URI of a profile given by URI or short name, such as regulated/v0.2. */
export function resolveProfile(name: string): string {
  const uri = NAMES[name] ?? name;
  if (!Object.values(NAMES).includes(uri)) {
    throw new ProfileError(`unknown profile '${name}'; known: ${Object.keys(NAMES).join(', ')}`);
  }
  return uri;
}

export function check(document: Document, profiles: Iterable<string> = []): Report[] {
  const asked = new Set(profiles);
  const listed = document.entries.flatMap((entry) => (entry.record.profiles ?? []) as string[]);
  return [
    ...(asked.has(REGULATED) || listed.includes(REGULATED) ? regulated(document) : []),
    ...autonomy(document, asked.has(AUTONOMY)),
  ];
}

/** The autonomy level an actor carries in the profile's extension, if it is one of 0 to 3. */
function autonomyLevel(actor: OisRecord): number | undefined {
  const level: unknown = actor.extensions?.[AUTONOMY_EXTENSION]?.level;
  return Number.isInteger(level) && [0, 1, 2, 3].includes(level as number)
    ? (level as number)
    : undefined;
}

/** A1 applies to the agents that list the profile, or to every agent when the verifier asks. */
function autonomy(document: Document, everyAgent: boolean): Report[] {
  const reports: Report[] = [];
  for (const entry of document.ofType('actor')) {
    const actor = entry.record;
    const applies = everyAgent || ((actor.profiles ?? []) as string[]).includes(AUTONOMY);
    if (actor.kind === 'agent' && applies && autonomyLevel(actor) === undefined) {
      const message = `an agent carries its autonomy level, 0 to 3, in extensions.${AUTONOMY_EXTENSION}`;
      reports.push({ level: 'violation', rule: 'autonomy/A1', message, path: entry.path });
    }
  }
  return reports;
}

function regulated(document: Document): Report[] {
  const reports: Report[] = [];
  for (const entry of document.ofType('intent')) {
    if (!('risk' in entry.record))
      reports.push(violation('P1', 'an intent carries risk', entry.path));
  }
  if (document.container) {
    for (const entry of document.ofType('decision')) {
      const decision = entry.record;
      if (!['intent-approval', 'release'].includes(decision.gate)) continue;
      const actor = document.record(decision.decidedBy);
      if (actor !== undefined && actor.type === 'actor' && actor.kind !== 'human') {
        const kind = /^[aeiou]/.test(actor.kind) ? `an ${actor.kind}` : `a ${actor.kind}`;
        const message = `a ${decision.gate} decision is made by a human, not ${kind}`;
        reports.push(violation('P2', message, `${entry.path}.decidedBy`));
      }
    }
    for (const entry of document.ofType('evidence')) {
      for (const [index, reference] of ((entry.record.inputs ?? []) as string[]).entries()) {
        const dataset = document.record(reference);
        if (
          dataset?.type === 'artifact' &&
          dataset.kind === 'dataset' &&
          dataset.classification === 'production'
        ) {
          const message = `no production dataset as test input: ${reference}`;
          reports.push(violation('P4', message, `${entry.path}.inputs[${index}]`));
        }
      }
    }
  }
  if (document.passport !== undefined && !document.enveloped) {
    reports.push(violation('P3', 'a passport is signed (DSSE envelope or Sigstore bundle)', '$'));
  }
  return reports;
}

function violation(rule: string, message: string, path: string): Report {
  return { level: 'violation', rule: `regulated/${rule}`, message, path };
}
