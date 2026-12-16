import { describe, expect, it } from 'vitest';
import {
  decodeHistoryFixture,
  decodeHistoryFixtureWithMetadata,
  encodeHistoryFixture,
} from '../../../src/change-requests/infrastructure/temporal/history-fixture.js';

describe('Temporal history fixture transport identity', () => {
  it('preserves an actual workflow identity independently of diagnostic fixture names', () => {
    const encoded = encodeHistoryFixture({ events: [] }, { workflowId: 'actual-live-workflow' });
    const copiedToAnotherFilename = encoded.text;
    expect(decodeHistoryFixtureWithMetadata(copiedToAnotherFilename)).toMatchObject({
      workflowId: 'actual-live-workflow',
      history: { events: [] },
    });
    expect(decodeHistoryFixture(encoded.text).events).toEqual([]);
  });
  it('reads legacy proto3 and protobufjs fixtures without inventing an identity', () => {
    expect(decodeHistoryFixtureWithMetadata('{"events":[]}')).toEqual({ history: { events: [] } });
    expect(
      decodeHistoryFixtureWithMetadata('{"format":"protobufjs-object","history":{"events":[]}}'),
    ).toEqual({ history: { events: [] } });
  });
  it('keeps event IDs and binary payloads intact in the metadata envelope', () => {
    const history = decodeHistoryFixture(
      '{"format":"protobufjs-object","history":{"events":[{"eventId":"9007199254740993","eventType":"EVENT_TYPE_WORKFLOW_EXECUTION_STARTED","workflowExecutionStartedEventAttributes":{"input":{"payloads":[{"metadata":{"encoding":"anNvbi9wbGFpbg=="},"data":"eyJmb28iOiJiYXIifQ=="}]}}}]}}',
    );
    const loaded = decodeHistoryFixtureWithMetadata(
      encodeHistoryFixture(history, { workflowId: 'original' }).text,
    );
    expect(String(loaded.history.events?.[0]?.eventId)).toBe('9007199254740993');
    expect(
      Buffer.from(
        loaded.history.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads?.[0]
          ?.data ?? [],
      ).toString(),
    ).toBe('{"foo":"bar"}');
  });
  it('rejects malformed recorded identities rather than using a filename alias', () => {
    expect(() => {
      decodeHistoryFixtureWithMetadata(
        '{"format":"protobufjs-object","workflowId":"","history":{"events":[]}}',
      );
    }).toThrow('workflowId');
    expect(() => {
      decodeHistoryFixtureWithMetadata(
        '{"format":"protobufjs-object","workflowId":12,"history":{"events":[]}}',
      );
    }).toThrow('workflowId');
    expect(() => {
      encodeHistoryFixture({ events: [] }, { workflowId: '' });
    }).toThrow('workflowId');
  });
});
