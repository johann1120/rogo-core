import { z } from 'zod';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { type Attempt, attemptSchema, scopeSchema } from '../domain/replay-attempt.js';
import { safeFacts } from '../domain/safe-facts.js';
import { contentOf } from '../run-record/domain/part.js';

function roleKey(id: string, attempt: number) {
  return `${id}#${String(attempt)}`;
}

type Source = z.infer<typeof scopeSchema> & { attempts: Attempt[] };
type Facts = Record<string, unknown>;
export interface ScheduledCall {
  id: string;
  attempt: number;
  input: Facts;
}
const partSchema = scopeSchema.extend({
  role: z.string(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.int().nonnegative(),
  generation: z.int().nullable(),
  json: z.unknown(),
  blob: z.string().nullable(),
});
const facts = z.record(z.string(), z.unknown());
const payload = z.object({
  record: facts,
  sessions: z.array(facts).default([]),
  modelRequests: z.array(facts).default([]),
  turns: z.array(facts).default([]),
  comments: z.array(facts).default([]),
  tickets: z.array(z.object({ row: facts, events: z.array(facts) })).default([]),
});

type Part = z.infer<typeof partSchema>;

function checkScope(source: Source, id: string, row: Facts) {
  if (
    (row['customerId'] != null && row['customerId'] !== source.customer) ||
    (row['changeRequestId'] != null && row['changeRequestId'] !== source.cr) ||
    (row['repositoryId'] != null && row['repositoryId'] !== source.repository) ||
    (row['activityRecordId'] != null && row['activityRecordId'] !== id)
  )
    throw new Error('Foreign attempt evidence');
}

function projectAttempt(source: Source, part: Part) {
  const body = payload.parse(part.json);
  const r = body.record;
  const id = z.uuid().parse(r['id']);
  const attempt = z.int().positive().parse(r['attemptNumber']);
  const key = roleKey(id, attempt);
  if (part.role !== `attempts/${key}` || r['changeRequestId'] !== source.cr)
    throw new Error('Mismatched sealed attempt');
  const { sessions, modelRequests, turns, comments, tickets } = body;
  for (const row of [
    r,
    ...sessions,
    ...modelRequests,
    ...turns,
    ...comments,
    ...tickets.flatMap((t) => [t.row, ...t.events]),
  ])
    checkScope(source, id, row);
  const captured = attemptSchema.parse({
    id,
    attempt,
    run: r['runId'] ?? null,
    runNumber: r['runNumber'] ?? null,
    phase: r['phaseId'] ?? null,
    step: r['activityType'],
    stepKey: r['stepKey'] ?? null,
    cycle: r['roundNumber'] ?? null,
    seat: r['seat'] ?? null,
    head: r['headAtStart'] ?? null,
    delivered: r['deliveredSha'] ?? null,
    input: r['inputData'] ?? null,
    output: r['outputData'] ?? null,
    trigger: r['trigger'] ?? null,
    agent: r['agentId'] ?? null,
    deployment: r['deploySha'] ?? null,
    caps: r['caps'] ?? null,
    documents: r['documentsDelivered'] ?? null,
    started: r['startedAt'] ?? null,
    ended: r['completedAt'] ?? null,
    status: r['status'],
    sessions: sessions.map((s) => ({
      model: s['model'],
      actual: s['answeredModel'],
      harness: s['harness'],
      prompt: s['promptHash'],
      config: s['configHash'],
      status: s['status'],
      tokensIn: s['tokensInput'],
      tokensOut: s['tokensOutput'],
      cost: s['apiCostUsd'],
    })),
  });
  const evidence = {
    modelRequests,
    turns,
    comments,
    tickets,
    sessions,
    submitRejections: r['submitRejections'] ?? null,
    error: r['errorMessage'] ?? null,
  };
  return { captured, evidence, key, digest: part.digest };
}

function verified(source: Source, raw: unknown) {
  const part = partSchema.parse(raw);
  if (canonicalJson(scopeSchema.parse(part)) !== canonicalJson(scopeSchema.parse(source)))
    throw new Error('Foreign run record');
  if (part.blob !== null && part.json != null) throw new Error('Ambiguous replay part body');
  const json = part.json == null ? null : Buffer.from(canonicalJson(part.json));
  const bytes =
    part.blob === null
      ? json
      : contentOf({ encoding: 'gzip', blob: Buffer.from(part.blob, 'base64') });
  if (bytes && (bytes.length !== part.bytes || sha256(bytes) !== part.digest))
    throw new Error('Run part checksum mismatch');
  return { part, bytes };
}

interface Call extends ScheduledCall {
  generation: number;
  digest: string;
}

function identity(a: Attempt) {
  const { id, attempt, step, head, input, run, phase, stepKey, cycle, seat } = a;
  return canonicalJson({ id, attempt, step, head, input, run, phase, stepKey, cycle, seat });
}

function matches(a: Attempt, call: Call) {
  const i = call.input;
  return (
    i['activityType'] === a.step &&
    (i['phaseId'] ?? null) === a.phase &&
    (i['run'] == null || a.runNumber === null || i['run'] === a.runNumber) &&
    (a.input?.['completionGeneration'] == null ||
      a.input['completionGeneration'] === call.generation)
  );
}

type Decode = (text: string, cr: string, generation: number) => ScheduledCall[];
class Projection {
  readonly attempts = new Map<string, Attempt>();
  readonly captures = new Map<string, ReturnType<typeof projectAttempt>>();
  readonly calls = new Map<string, Call[]>();
  readonly missing = new Set<string>();
  readonly transcripts = new Map<string, Facts[]>();

  constructor(
    private readonly source: Source,
    private readonly decode: Decode,
  ) {
    for (const a of source.attempts) this.attempts.set(roleKey(a.id, a.attempt), a);
  }

  add(raw: unknown) {
    const { part, bytes } = verified(this.source, raw);
    if (!bytes) {
      this.missing.add(part.role);
      return;
    }
    if (part.role === 'workflow_history' && part.generation !== null) {
      this.history(bytes, part.generation, part.digest);
    } else if (part.role.startsWith('attempts/')) {
      this.capture(part);
    } else if (part.role.startsWith('transcripts/')) {
      this.transcript(part, bytes);
    } else throw new Error('Unexpected replay part');
  }

  private history(bytes: Buffer, generation: number, digest: string) {
    for (const call of this.decode(bytes.toString(), this.source.cr, generation)) {
      if (call.input['changeRequestId'] !== this.source.cr)
        throw new Error('Foreign scheduled input');
      const key = roleKey(call.id, call.attempt);
      const list = this.calls.get(key) ?? [];
      list.push({ ...call, generation, digest });
      this.calls.set(key, list);
    }
  }

  private capture(part: Part) {
    const result = projectAttempt(this.source, part);
    const prior = this.captures.get(result.key);
    if (prior && prior.digest !== part.digest)
      throw new Error('Conflicting immutable attempt captures');
    this.captures.set(result.key, result);
    if (!this.attempts.has(result.key)) this.attempts.set(result.key, result.captured);
  }

  private transcript(part: Part, bytes: Buffer) {
    const key = part.role.split('/')[1];
    if (!key) throw new Error('Missing transcript owner');
    const entries = this.transcripts.get(key) ?? [];
    const text = bytes.toString();
    if (text.includes('�')) this.missing.add(part.role);
    else entries.push({ role: part.role, digest: part.digest, text });
    this.transcripts.set(key, entries);
  }

  private selection(key: string, a: Attempt) {
    const capture = this.captures.get(key);
    const candidates = this.calls.get(key) ?? [];
    const only = candidates.length === 1 ? candidates[0] : undefined;
    const conflict = capture && identity(a) !== identity(capture.captured);
    const call = only && matches(a, only) && !conflict ? only : null;
    const gaps = [...this.missing]
      .filter((role) => role.split('/')[1] === key || role === 'workflow_history')
      .map((role) => `unavailable: ${role}`);
    if (!capture) gaps.push('sealed attempt unavailable');
    if (conflict) gaps.push('mutable and sealed attempt inputs differ');
    if (!call)
      gaps.push(
        candidates.length > 0
          ? 'conflicting scheduled input'
          : 'scheduled workflow input unavailable',
      );
    const transcripts = this.transcripts.get(key) ?? [];
    const sessions = new Set(capture?.evidence.sessions.map((s) => s['id']));
    const permitted = transcripts.filter((t) => sessions.has(String(t['role']).split('/')[2]));
    if (permitted.length !== transcripts.length) gaps.push('unverified transcript owner');
    return {
      id: a.id,
      attempt: a.attempt,
      generation: call?.generation ?? null,
      digest: capture?.digest ?? null,
      scheduled: call?.input ?? null,
      evidence: {
        ...capture?.evidence,
        ...(conflict ? { original: capture.captured } : {}),
        historyDigest: call?.digest ?? null,
        transcripts: permitted,
      },
      gaps,
    };
  }
  finish() {
    if (this.attempts.size === 0) throw new Error('No mutable or sealed attempts');
    const sealed = Array.from(this.attempts, ([key, a]) => this.selection(key, a));
    return safeFacts({ attempts: [...this.attempts.values()], sealed }) as Facts;
  }
}
export function projectReplaySource(source: Source, rows: unknown[], decode: Decode) {
  const projection = new Projection(source, decode);
  for (const row of rows) projection.add(row);
  return projection.finish();
}
