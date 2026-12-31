// Command line interface: ois coverage PASSPORT | ois coverage INPUT... --build REF
//
// Shows per criterion what counts and why other evidence does not; for a passport, checks the
// declared coverage; with --min, fails below a minimum.

import { parseArgs } from 'node:util';

import { CollectError, collect, files, latestApproved, load } from './collect.ts';
import {
  type Coverage,
  CoverageError,
  coverage,
  documentCoverage,
  NAMES,
  number,
  openPassport,
} from './coverage.ts';
import { compare, type Declared } from './declared.ts';
import { loadTrustedRoots, open } from './keyless.ts';
import { oneLine } from './report.ts';
import { isObject, STATEMENT_TYPE } from './schema.ts';
import { loadTrustedKeys, SigningError } from './signing.ts';
import type { Io } from './validate-cli.ts';

const EXIT_OK = 0;
const EXIT_FAILED = 1; // declared coverage breaks R21, or a value is below its minimum
const EXIT_USAGE = 2;
const FORMATS = ['text', 'markdown'];
const USAGE = `usage: ois coverage [-h] [--build BUILD] [--intent INTENTS] [--scope SCOPE]
                    [--min NAME=VALUE] [--per-intent]
                    [--format {text,markdown}] [--trusted-key KEY]
                    [--trusted-root FILE]
                    INPUT [INPUT ...]

Intent coverage by the reference method of Appendix D, per criterion, a check
of the coverage a passport declares and, with --min, of a minimum.

positional arguments:
  INPUT                 a passport, or record and bundle files and directories
                        such as .ois/

options:
  -h, --help            show this help message and exit
  --build BUILD         release subject for records (a passport names its own)
  --intent INTENTS      versioned intent (default: latest approved of each)
  --scope SCOPE         criterion reference in scope
  --min NAME=VALUE      exit with 1 if the measurement is below this share,
                        e.g. intentCoverage=0.8
  --per-intent          also show the coverage of each intent, and apply --min
                        to each of them
  --format {text,markdown}
                        markdown: tables for a CI job summary or a pull
                        request comment
  --trusted-key KEY     public key for a signed passport (attested coverage);
                        a directory, or KEYID=FILE
  --trusted-root FILE   Sigstore trusted root for a keyless signed passport
                        (attested coverage)
`;

interface Below {
  name: string;
  value?: number; // none without criteria in scope
  intent?: string; // none for all criteria together
  minimum: number;
}

export function main(argv: string[], io: Io): number {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    return usageError(io, (error as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(USAGE);
    return EXIT_OK;
  }
  const format = values.format ?? 'text';
  if (!positionals.length) return usageError(io, 'the following arguments are required: INPUT');
  if (!FORMATS.includes(format)) {
    return usageError(
      io,
      `argument --format: invalid choice: '${format}' (choose from text, markdown)`,
    );
  }

  let result: Coverage;
  let declared: Declared[] = [];
  let minimums: Map<string, number>;
  try {
    minimums = parseMinimums(values.min ?? []);
    const documents = files(positionals).map(load);
    const single = documents.length === 1 ? documents[0] : undefined;
    const statement = open(single).payload;
    if (isObject(statement) && statement._type === STATEMENT_TYPE) {
      const passport = openPassport(
        single,
        loadTrustedKeys(values['trusted-key'] ?? []),
        loadTrustedRoots(values['trusted-root'] ?? []),
      );
      result = documentCoverage(passport);
      declared = compare(passport);
    } else {
      if (values.build === undefined)
        throw new CoverageError('records need --build: the release subject');
      const records = collect(documents);
      result = coverage(records, {
        subject: values.build,
        intents: values.intent ?? latestApproved(records),
        ...(values.scope ? { scope: values.scope } : {}),
      });
    }
  } catch (error) {
    const known = [CoverageError, CollectError, SigningError].some((kind) => error instanceof kind);
    if (!known && !(error instanceof Error && 'code' in error)) throw error;
    io.err(`${oneLine(`ois coverage: ${(error as Error).message}`)}\n`);
    return EXIT_USAGE;
  }

  const faults = faultsOf(declared);
  const each = values['per-intent'] ? result.perIntent() : new Map<string, Coverage>();
  const below = belowMinimum(result, each, minimums);
  if (format === 'markdown') {
    io.out(markdown(result, declared, each, below));
  } else {
    for (const line of show(result)) io.out(`${oneLine(line)}\n`);
    for (const [intent, part] of each) {
      io.out(`${oneLine([intent, ...valuesOf(part, declared, intent)].join('  '))}\n`);
    }
    for (const line of valuesOf(result, declared)) io.out(`${line}\n`);
  }
  for (const fault of faults) io.err(`${oneLine(`ois coverage: ${fault}`)}\n`);
  for (const { name, value, intent, minimum } of below) {
    const found =
      value === undefined
        ? `no criteria in scope, so ${name} is`
        : `${name} ${number(value)}${intent ? ` of ${intent}` : ''} is`;
    io.err(`${oneLine(`ois coverage: ${found} below the minimum ${number(minimum)}`)}\n`);
  }
  return faults.length || below.length ? EXIT_FAILED : EXIT_OK;
}

/** Each measurement with its value and, where the passport declares it, the declared one. */
function valuesOf(part: Coverage, declared: Declared[], subject?: string): string[] {
  return part.measurements().map(({ name, value }) => {
    const entry = entryFor(declared, name, subject);
    if (entry === undefined) return `${name} ${number(value)}`;
    const note = entry.unchecked ? `, not checked: ${entry.unchecked}` : '';
    return `${name} ${number(value)} (declared ${number(entry.value)}${note})`;
  });
}

/** The entry for a measurement; of several, one with a fault. */
function entryFor(declared: Declared[], name: string, subject?: string): Declared | undefined {
  const found = declared.filter((entry) => entry.name === name && entry.subject === subject);
  return found.find((entry) => entry.fault !== undefined) ?? found[0];
}

function faultsOf(declared: Declared[]): string[] {
  return declared.flatMap((entry) => (entry.fault === undefined ? [] : [entry.fault]));
}

function parseMinimums(pairs: string[]): Map<string, number> {
  const minimums = new Map<string, number>();
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at < 0) {
      throw new CoverageError(`write a minimum as NAME=VALUE, e.g. intentCoverage=0.8: ${pair}`);
    }
    const [name, text] = [pair.slice(0, at), pair.slice(at + 1)];
    if (!NAMES.includes(name)) {
      throw new CoverageError(`no measurement ${name}: one of ${NAMES.join(', ')}`);
    }
    const value = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(text) ? Number(text) : NaN;
    if (!(value >= 0 && value <= 1)) {
      throw new CoverageError(`a minimum is a share from 0 to 1, such as 0.8, not ${text}`);
    }
    minimums.set(name, value);
  }
  return minimums;
}

/** Every value below its minimum: of each intent in `each`, or else of all criteria. */
function belowMinimum(
  result: Coverage,
  each: Map<string, Coverage>,
  minimums: Map<string, number>,
): Below[] {
  if (!result.criteria.length) return [...minimums].map(([name, minimum]) => ({ name, minimum }));
  const parts: [string | undefined, Coverage][] = each.size ? [...each] : [[undefined, result]];
  return parts.flatMap(([intent, part]) =>
    part.measurements().flatMap(({ name, value }) => {
      const minimum = minimums.get(name);
      if (minimum === undefined || value >= minimum) return [];
      return [{ name, value, ...(intent === undefined ? {} : { intent }), minimum }];
    }),
  );
}

/** The coverage and each criterion as Markdown tables; ids shortened to their last part. */
export function markdown(
  result: Coverage,
  declared: Declared[],
  each: Map<string, Coverage> = new Map(),
  below: Below[] = [],
): string {
  const lines = ['### Intent coverage', ''];
  if (!result.criteria.length) {
    lines.push('No criteria in scope.', '', ...faultsList(declared), ...belowList(below));
    return lines.join('\n');
  }
  lines.push('| Measure | Value | Declared |', '| --- | --- | --- |');
  for (const { name, value } of result.measurements()) {
    lines.push(`| ${name} | ${percent(value)} | ${stated(entryFor(declared, name))} |`);
  }
  if (each.size) {
    lines.push('', `| Intent | ${NAMES.join(' | ')} |`, `| --- |${' --- |'.repeat(NAMES.length)}`);
    for (const [intent, part] of each) {
      const shares = part.measurements().map(({ name, value }) => {
        const of = stated(entryFor(declared, name, intent));
        return percent(value) + (of ? ` (declared ${of})` : '');
      });
      lines.push(`| \`${short(intent)}\` | ${shares.join(' | ')} |`);
    }
  }
  lines.push('', '| Criterion | Statement | Status | Evidence |', '| --- | --- | --- | --- |');
  for (const criterion of result.criteria) {
    let statement = cell(criterion.statement);
    if ([...statement].length > 80)
      statement = `${[...statement].slice(0, 79).join('').trimEnd()}…`;
    const evidence = criterion.covered
      ? criterion.counted.map((e) => `\`${short(e)}\``).join(', ')
      : criterion.reasons.map(([e, why]) => `\`${short(e)}\`: ${cell(why)}`).join('; ');
    const status = criterion.covered ? 'covered' : 'not covered';
    lines.push(
      `| \`${short(criterion.reference)}\` | ${statement} | ${status} | ${evidence || 'no evidence'} |`,
    );
  }
  return [...lines, '', ...faultsList(declared), ...belowList(below)].join('\n');
}

function stated(entry: Declared | undefined): string {
  if (entry === undefined) return '';
  const note = entry.fault ? ', differs' : entry.unchecked ? ', not checked' : '';
  return cell(percent(entry.value)) + note;
}

function faultsList(declared: Declared[]): string[] {
  const faults = faultsOf(declared).map((fault) => `- ${cell(fault)}`);
  return faults.length ? ['Declared coverage that does not hold (R21):', '', ...faults, ''] : [];
}

function belowList(below: Below[]): string[] {
  if (!below.length) return [];
  const lines = ['Below the minimum:', ''];
  for (const { name, value, intent, minimum } of below) {
    const found = value === undefined ? 'has no criteria in scope' : `is ${percent(value)}`;
    const of = intent ? ` of \`${short(intent)}\`` : '';
    lines.push(`- ${name}${of} ${found}, the minimum is ${percent(minimum)}`);
  }
  return [...lines, ''];
}

/** Text of a document in a Markdown table or list: one line, without columns or HTML. */
export function cell(text: string): string {
  const joined = text.replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '');
  return oneLine(joined.replaceAll('|', '\\|').replaceAll('<', '&lt;'));
}

function show(result: Coverage): string[] {
  return result.criteria.flatMap(({ covered, reference, counted, reasons }) => {
    if (covered) return [`${reference}  covered  ${counted.join(', ')}`];
    const why = reasons.map(([evidence, reason]) => `    ${evidence}: ${reason}`);
    return [`${reference}  not covered`, ...(why.length ? why : ['    no evidence'])];
  });
}

function percent(value: unknown): string {
  return typeof value === 'number' ? `${Number((value * 100).toPrecision(4))} %` : number(value);
}

function short(reference: string): string {
  return cell(reference.replace(/\/+$/, '').split('/').pop() ?? reference);
}

function usageError(io: Io, problem: string): number {
  io.err(`${USAGE.split('\n\n')[0]}\nois coverage: error: ${problem}\n`);
  return EXIT_USAGE;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      build: { type: 'string' },
      intent: { type: 'string', multiple: true },
      scope: { type: 'string', multiple: true },
      min: { type: 'string', multiple: true },
      'per-intent': { type: 'boolean' },
      format: { type: 'string' },
      'trusted-key': { type: 'string', multiple: true },
      'trusted-root': { type: 'string', multiple: true },
    },
  });
}
