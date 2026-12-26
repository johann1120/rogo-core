import { defaultPayloadConverter } from '@temporalio/common';
import proto from '@temporalio/proto';
import { z } from 'zod';
import {
  executionEpochOfArg,
  generationOfArg,
} from '../../src/change-requests/core/domain/workflow-generation.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import {
  activityRecordIdFor,
  allocatedActivityRecordId,
} from '../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { type Source, sourceSchema } from '../../src/run-insights/core/activity-replay/manifest.js';
import { scopeSchema } from '../../src/run-insights/core/domain/replay-attempt.js';
import {
  projectReplaySource,
  type ScheduledCall,
} from '../../src/run-insights/core/run-analysis/replay-source.js';

function query(source: Source) {
  const { cr, repository, customer, number } = scopeSchema.parse(source);
  const cutoff = z.iso.datetime({ offset: true }).parse(source.cutoff);
  const scope = `r.change_request_id='${cr}' and r.customer_id='${customer}' and r.repository_id='${repository}' and r.cr_number=${String(number)}`;
  return `SELECT json_build_object('cr','${cr}','repository','${repository}','customer','${customer}','number',${String(number)},'role',s.role,'generation',s.generation,'digest',p.digest,'bytes',p.bytes,'json',p.body_json,'blob',encode(p.body_blob,'base64'))
 from (
 select f.role, f.digest,case when f.role='workflow_history' then r.generation end generation
 from run_insights.records r join run_insights.record_parts f on f.record_id=r.id
 where ${scope} and r.kind='final' and r.created_at<='${cutoff}' and (f.role='workflow_history' or f.role like 'attempts/%' or f.role like 'transcripts/%')
 union
 select v->>'role',v->>'digest',null::int
 from run_insights.cr_identities r join run_insights.attempt_captures a on a.change_request_id=r.change_request_id
 cross join lateral jsonb_array_elements(a.parts) v
 where ${scope} and a.state='final' and a.captured_at<='${cutoff}' and (v->>'role' like 'attempts/%' or v->>'role' like 'transcripts/%')
 ) s join run_insights.parts p on p.digest=s.digest
 where p.kind in ('attempt','workflow_history','transcript') order by s.role,s.generation,s.digest`;
}

const eventId = z.union([z.string().regex(/^\d+$/), z.int().positive()]);
const history = z.object({
  events: z.array(
    z.object({
      eventId: eventId.optional(),
      activityTaskScheduledEventAttributes: z
        .object({
          activityId: z.string(),
          activityType: z.object({ name: z.string() }),
          input: z
            .object({ payloads: z.array(z.record(z.string(), z.unknown())).optional() })
            .nullish(),
        })
        .nullish(),
      activityTaskStartedEventAttributes: z
        .object({ scheduledEventId: eventId, attempt: z.int().optional() })
        .nullish(),
    }),
  ),
});
const envelope = z.union([
  z.object({ format: z.literal('protobufjs-object'), workflowId: z.string().optional(), history }),
  history.transform((value) => ({ history: value, workflowId: undefined })),
]);
function scheduledCall(
  arg: Record<string, unknown> | undefined,
  activityId: string,
  workflowId: string,
  cr: string,
  generation: number,
) {
  if (!arg) return null;
  const input = z
    .record(z.string(), z.unknown())
    .parse(
      defaultPayloadConverter.fromPayload<unknown>(
        proto.temporal.api.common.v1.Payload.fromObject(arg),
      ),
    );
  if (input['changeRequestId'] !== cr) throw new Error('Foreign activity in workflow history');
  if ((generationOfArg(input) ?? 0) !== generation) return null;
  const id =
    allocatedActivityRecordId(input) ??
    activityRecordIdFor(
      { workflowExecution: { workflowId }, activityId },
      generationOfArg(input),
      executionEpochOfArg(input),
    );
  return id ? { id, input } : null;
}
function decode(text: string, cr: string, generation: number): ScheduledCall[] {
  const fixture = envelope.parse(JSON.parse(text));
  const workflowId = workflowIdFor(cr);
  if (fixture.workflowId && fixture.workflowId !== workflowId)
    throw new Error('Foreign workflow history');
  const pending = new Map<string, { id: string; input: Record<string, unknown> }>();
  const calls: ScheduledCall[] = [];
  for (const event of fixture.history.events) {
    const schedule = event.activityTaskScheduledEventAttributes;
    const start = event.activityTaskStartedEventAttributes;
    if (
      schedule?.activityType.name === 'executeActivityFn' &&
      schedule.activityId &&
      event.eventId
    ) {
      const pendingCall = scheduledCall(
        schedule.input?.payloads?.[0],
        schedule.activityId,
        workflowId,
        cr,
        generation,
      );
      if (pendingCall) pending.set(event.eventId.toString(), pendingCall);
    }
    if (start?.scheduledEventId && start.attempt) {
      const scheduled = pending.get(start.scheduledEventId.toString());
      if (scheduled)
        calls.push({
          id: scheduled.id,
          attempt: start.attempt,
          input: { ...scheduled.input, recordId: scheduled.id, attempt: start.attempt, workflowId },
        });
    }
  }
  return calls;
}

export async function enrich(
  instance: string,
  source: Source,
  read: (instance: string, ...args: string[]) => Promise<Buffer>,
): Promise<Source> {
  const data = await read(instance, 'sql', query(source));
  const projected = projectReplaySource(
    source,
    data
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown),
    decode,
  );
  return sourceSchema.parse({ ...source, ...projected });
}
