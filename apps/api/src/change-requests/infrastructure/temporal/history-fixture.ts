// Encode/decode a Temporal workflow history as a JSON fixture for the replay
// gate (`test/replay/temporal-replay.spec.ts`), and for `pnpm repro:cr --save`
// / `pnpm histories:capture` which write them.
//
// Two on-disk forms, one decoder:
//
// - proto3 JSON (`historyToJSON`), the form other Temporal tools produce —
//   but the SDK's serializer rejects some payload encodings ("don't know how
//   to convert value json/plain"), which is every history our workflows emit
//   once search attributes are upserted.
// - a protobufjs object (`History.toObject` with longs/enums/bytes as
//   strings), wrapped as `{ format: 'protobufjs-object', history }` so the
//   decoder can tell the two apart. This one round-trips every history.
//
// The encoder tries proto3 JSON first and falls back; the decoder accepts
// either, so the corpus may hold a mix.

// No `exports` map on @temporalio/common, so the proto-utils subpath is importable;
// the n-plugin resolver mis-probes the .js as .ts (resolves fine at runtime + TS).
// eslint-disable-next-line n/no-missing-import
import { historyFromJSON, historyToJSON } from '@temporalio/common/lib/proto-utils.js';
// CommonJS package: under ESM only the default export exists at runtime.
import proto from '@temporalio/proto';

import { getLogger } from '../../../logger.js';

type History = proto.temporal.api.history.v1.IHistory;

const HistoryMessage = proto.temporal.api.history.v1.History;

const FALLBACK_FORMAT = 'protobufjs-object';
export const LEGACY_REPLAY_WORKFLOW_ID = 'legacy-history-without-recorded-id';

interface FallbackFixture {
  format: typeof FALLBACK_FORMAT;
  history: Record<string, unknown>;
  workflowId?: string;
}

function isFallbackFixture(value: unknown): value is FallbackFixture {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { format?: unknown }).format === FALLBACK_FORMAT &&
    typeof (value as { history?: unknown }).history === 'object'
  );
}

// The fixture text for a history. Proto3 JSON when the SDK can produce it,
// the protobufjs-object form otherwise — `form` says which.
export function encodeHistoryFixture(
  history: History,
  metadata?: { workflowId: string },
): {
  text: string;
  form: 'proto3-json' | typeof FALLBACK_FORMAT;
} {
  if (metadata !== undefined) validateWorkflowId(metadata.workflowId);
  if (metadata === undefined) {
    try {
      return { text: `${historyToJSON(history)}\n`, form: 'proto3-json' };
    } catch (error) {
      // The protobufjs form preserves encodings proto3 JSON cannot represent.
      getLogger().debug({ err: error }, 'history_fixture.proto3_json.unencodable');
    }
  }
  const message = HistoryMessage.fromObject(history);
  const object = HistoryMessage.toObject(message, {
    longs: String,
    enums: String,
    bytes: String,
    defaults: false,
  });
  const fixture: FallbackFixture = {
    format: FALLBACK_FORMAT,
    history: object,
    ...(metadata === undefined ? {} : { workflowId: metadata.workflowId }),
  };
  return { text: `${JSON.stringify(fixture, null, 2)}\n`, form: FALLBACK_FORMAT };
}

// A replayable history from fixture text in either form.
export function decodeHistoryFixture(text: string): History {
  return decodeHistoryFixtureWithMetadata(text).history;
}

// The original Temporal identity is transport metadata, independent of the fixture filename.
// Legacy histories have no recorded identity; callers may retain their existing diagnostic ID.
export function decodeHistoryFixtureWithMetadata(text: string): {
  history: History;
  workflowId?: string;
} {
  const parsed: unknown = JSON.parse(text);
  if (isFallbackFixture(parsed)) {
    if (parsed.workflowId !== undefined) validateWorkflowId(parsed.workflowId);
    return {
      history: HistoryMessage.fromObject(parsed.history),
      ...(parsed.workflowId === undefined ? {} : { workflowId: parsed.workflowId }),
    };
  }
  return { history: historyFromJSON(parsed) };
}
function validateWorkflowId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048)
    throw new TypeError('invalid recorded history workflowId');
}
