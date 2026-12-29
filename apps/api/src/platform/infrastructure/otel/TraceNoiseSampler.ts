import type { Attributes, Context, Link, SpanKind } from '@opentelemetry/api';
import { type Sampler, SamplingDecision, type SamplingResult } from '@opentelemetry/sdk-trace-base';

const PRISMA = 'prisma:';
const BOOKKEEPING: ReadonlySet<string> = new Set([
  'prisma:client:serialize',
  'prisma:client:start_transaction',
  'prisma:client:commit_transaction',
]);

export class TraceNoiseSampler implements Sampler {
  constructor(
    private readonly rest: Sampler,
    private readonly inSweep: () => boolean,
  ) {}

  shouldSample(
    context: Context,
    traceId: string,
    name: string,
    kind: SpanKind,
    attributes: Attributes,
    links: Link[],
  ): SamplingResult {
    if (BOOKKEEPING.has(name) || (name.startsWith(PRISMA) && this.inSweep()))
      return { decision: SamplingDecision.NOT_RECORD };
    return this.rest.shouldSample(context, traceId, name, kind, attributes, links);
  }

  toString(): string {
    return `TraceNoiseSampler{${this.rest.toString()}}`;
  }
}
