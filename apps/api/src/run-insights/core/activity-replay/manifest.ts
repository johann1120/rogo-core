import { readDoerDelivery } from '@rogo/api-schemas';
import { z } from 'zod';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { type Attempt, attemptSchema, oid, scopeSchema } from '../domain/replay-attempt.js';
import { attemptStartSchema } from './attempt-start.js';

export const nameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
export const refSchema = z.string().regex(/^[a-z][a-z0-9-]{0,79}@[1-9]\d{0,8}$/);
const facts = z.record(z.string(), z.unknown());
export const sourceSchema = scopeSchema
  .extend({
    cutoff: z.string(),
    schemaVersion: z.string(),
    clone: z.string().refine((v) => v.split('/').every((part) => /^[a-zA-Z0-9_-]+$/.test(part))),
    generation: z.int(),
    version: z.int(),
    document: facts,
    request: facts,
    settings: facts.nullable(),
    definitions: z.unknown(),
    attempts: z.array(attemptSchema),
    start: attemptStartSchema.optional(),
    sealed: z
      .array(
        z.object({
          id: z.uuid(),
          attempt: z.int().positive(),
          generation: z.int().nullable(),
          digest: z.string().nullable(),
          scheduled: facts.nullable(),
          evidence: facts.nullable(),
          gaps: z.array(z.string()),
        }),
      )
      .optional(),
  })
  .strict()
  .superRefine((source, ctx) => {
    const start = source.start;
    if (
      start &&
      (start.cr !== source.cr ||
        start.repository !== source.repository ||
        source.attempts.length !== 1 ||
        start.record !== source.attempts[0]?.id ||
        start.attempt !== source.attempts[0].attempt)
    )
      ctx.addIssue({ code: 'custom', message: 'Foreign executor image' });
    const seen = new Set<string>();
    for (const a of source.attempts) {
      const key = `${a.id}#${String(a.attempt)}`;
      if (
        seen.has(key) ||
        (a.input?.['changeRequestId'] && a.input['changeRequestId'] !== source.cr)
      )
        ctx.addIssue({ code: 'custom', message: `Duplicate or foreign attempt ${key}` });
      seen.add(key);
    }
  });
export type Source = z.infer<typeof sourceSchema>;

export function unique<T>(items: readonly T[], label: string): T {
  if (items.length !== 1)
    throw new Error(`${label}: expected one match, found ${String(items.length)}`);
  return items[0] as T;
}
export function selectAttempt<T extends Pick<Attempt, 'id' | 'attempt'>>(
  items: readonly T[],
  id: string,
  attempt: number,
) {
  return unique(
    items.filter((a) => a.id === id && a.attempt === attempt),
    'attempt',
  );
}
export function inventory(
  value: unknown,
  provenance: string,
  state: 'captured' | 'reconstructed' | 'changed' | 'missing' = 'captured',
) {
  const bytes = value == null ? null : canonicalJson(value);
  return {
    provenance,
    state: bytes === null ? 'missing' : state,
    bytes: bytes === null ? null : Buffer.byteLength(bytes),
    digest: bytes === null ? null : sha256(bytes),
  };
}
export function deliveredTree(a: Attempt) {
  return oid.safeParse(readDoerDelivery(a.output).delivered.deliveredTree).data;
}
export function objects(source: Source) {
  if (source.start?.workspace) {
    const w = source.start.workspace;
    return z.array(oid).parse([w['head'], w['tree'], w['indexTree']]);
  }
  return [
    ...new Set(
      source.attempts
        .flatMap((a) => [a.head, a.delivered, deliveredTree(a)])
        .filter((s): s is string => !!s),
    ),
  ];
}
function startingGaps(start: Source['start'], scheduled: boolean) {
  return start
    ? [
        ...start.gaps,
        ...(start.workspace ? [] : ['workspace']),
        ...(start.parents ? [] : ['parent rows']),
        ...(start.boundary?.length ? [] : ['session start and continuation evidence']),
      ]
    : [
        'pre-attempt CR document and version',
        'workspace index, unstaged and untracked state',
        ...(scheduled ? [] : ['scheduled workflow input']),
        'session start and continuation evidence',
      ];
}
export function describeAttempt(source: Source, a: Attempt, missing: readonly string[]) {
  const sealed = source.sealed?.find((s) => s.id === a.id && s.attempt === a.attempt);
  const reviewed = z.object({ recordId: z.uuid() }).safeParse(a.input?.['reviewed']).data?.recordId;
  const matches = source.attempts.filter((p) => p.id === reviewed && p.run === a.run);
  const producer = matches.length === 1 ? matches[0] : undefined;
  const tree = producer ? deliveredTree(producer) : undefined;
  const start = source.start;
  const gaps = startingGaps(start, !!sealed?.scheduled);
  if (sealed) gaps.push(...sealed.gaps);
  if (!a.head || missing.includes(a.head)) gaps.push('starting commit');
  if (reviewed && (!tree || missing.includes(tree))) gaps.push('reviewed tree');
  if (!a.input?.['execution']) gaps.push('assignment');
  if (a.trigger?.['trigger'] === 'send_back')
    gaps.push('revision feedback and preceding reviewed workspace');
  return {
    id: a.id,
    attempt: a.attempt,
    run: a.run,
    runNumber: a.runNumber,
    generation: a.input?.['completionGeneration'] ?? null,
    phase: a.phase,
    step: a.step,
    stepKey: a.stepKey,
    cycle: a.cycle,
    seat: a.seat,
    head: a.head,
    reviewed,
    tree,
    execution: a.input?.['execution'],
    deployment: a.deployment,
    gaps,
    inputs: {
      ...(start && { start: inventory(start, 'executor start') }),
      record: inventory(a.input, 'activity input'),
      delivery: inventory(producer?.output, 'reviewed producer'),
      history: inventory(sealed?.scheduled, 'workflow history'),
    },
    outcomes: {
      result: inventory(a.output, 'activity output'),
      sessions: inventory(a.sessions, 'sessions'),
      tree: deliveredTree(a),
    },
  };
}
export function manifest(instance: string, ref: string, source: Source, missing: string[]) {
  if (source.attempts.length === 0) throw new Error('No recorded attempts');
  return {
    format: 1,
    instance,
    ref: refSchema.parse(ref),
    ...scopeSchema.parse(source),
    cutoff: source.cutoff,
    schemaVersion: source.schemaVersion,
    generation: source.generation,
    version: source.version,
    settings: inventory(source.settings, 'frozen settings'),
    definitions: inventory(source.definitions, 'frozen definitions'),
    request: inventory(source.request, 'request at capture'),
    reference: inventory(source.document, 'CR document at capture'),
    ...(source.sealed && { sealed: inventory(source.sealed, 'sealed run projection') }),
    missing,
    attempts: source.attempts.map((a) => describeAttempt(source, a, missing)),
  };
}
