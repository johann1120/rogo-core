// J3 — the port-level fault-injection decorator + policy parser.

import { describe, expect, it } from 'vitest';

import {
  createPortFaultWrapper,
  OVERSIZE_ARTIFACT_PATH,
  PortFaultInjectedError,
  parseFaultPolicy,
} from '../../../src/platform/infrastructure/fault-injection/portFaults.js';

interface DemoPort {
  publish(x: number): Promise<number>;
  read(): Promise<string>;
}

function demo(): { impl: DemoPort; calls: { publish: number; read: number } } {
  const calls = { publish: 0, read: 0 };
  const impl: DemoPort = {
    publish: (x) => {
      calls.publish += 1;
      return Promise.resolve(x * 2);
    },
    read: () => {
      calls.read += 1;
      return Promise.resolve('ok');
    },
  };
  return { impl, calls };
}

describe('parseFaultPolicy', () => {
  it('returns an empty policy for undefined / blank', () => {
    expect(parseFaultPolicy(undefined, false).rules).toEqual([]);
    expect(parseFaultPolicy('  ', false).rules).toEqual([]);
  });

  it('REFUSES a policy in production (fail-loud)', () => {
    expect(() => parseFaultPolicy('[{"port":"X","mode":"error"}]', true)).toThrow(/production/);
  });

  it('throws on malformed JSON', () => {
    expect(() => parseFaultPolicy('{not json', false)).toThrow(/not valid JSON/);
  });

  it('throws on a non-array', () => {
    expect(() => parseFaultPolicy('{"port":"X"}', false)).toThrow(/array/);
  });

  it('throws on a rule missing port or with a bad mode', () => {
    expect(() => parseFaultPolicy('[{"mode":"error"}]', false)).toThrow(/port/);
    expect(() => parseFaultPolicy('[{"port":"X","mode":"boom"}]', false)).toThrow(/mode/);
  });

  it('oversize needs bytes; REFUSED in production like every mode', () => {
    expect(() => parseFaultPolicy('[{"port":"X","mode":"oversize"}]', false)).toThrow(/bytes/);
    expect(() => parseFaultPolicy('[{"port":"X","mode":"oversize","bytes":0}]', false)).toThrow(
      /bytes/,
    );
    expect(() => parseFaultPolicy('[{"port":"X","mode":"oversize","bytes":10}]', true)).toThrow(
      /production/,
    );
    expect(
      parseFaultPolicy(
        '[{"port":"ActivityExecutor","method":"execute","mode":"oversize","bytes":3000000.5}]',
        false,
      ).rules,
    ).toEqual([
      { port: 'ActivityExecutor', method: 'execute', mode: 'oversize', bytes: 3_000_000 },
    ]);
  });

  it('parses a valid rule set', () => {
    const p = parseFaultPolicy(
      '[{"port":"EventPublisher","method":"publish","mode":"error","everyNth":2}]',
      false,
    );
    expect(p.rules).toEqual([
      { port: 'EventPublisher', method: 'publish', mode: 'error', everyNth: 2 },
    ]);
  });
});

describe('createPortFaultWrapper', () => {
  it('returns the impl UNCHANGED when no rule targets the port', () => {
    const { impl } = demo();
    const w = createPortFaultWrapper({ rules: [{ port: 'Other', mode: 'error' }] });
    expect(w.wrap('EventPublisher', impl)).toBe(impl);
    expect(w.active).toBe(true);
  });

  it('passes calls through for methods no rule targets', async () => {
    const { impl, calls } = demo();
    const w = createPortFaultWrapper({ rules: [{ port: 'P', method: 'publish', mode: 'error' }] });
    const wrapped = w.wrap('P', impl);
    await expect(wrapped.read()).resolves.toBe('ok'); // read untargeted → real
    expect(calls.read).toBe(1);
  });

  it('injects an error on the targeted method (structured envelope)', async () => {
    const { impl, calls } = demo();
    const w = createPortFaultWrapper({
      rules: [{ port: 'P', method: 'publish', mode: 'error', code: 'BOOM' }],
    });
    const wrapped = w.wrap('P', impl);
    await expect(wrapped.publish(5)).rejects.toBeInstanceOf(PortFaultInjectedError);
    await expect(wrapped.publish(5)).rejects.toMatchObject({ code: 'BOOM', retriable: true });
    expect(calls.publish).toBe(0); // never reached the real method
  });

  it('everyNth makes injection deterministic (only every Nth call faults)', async () => {
    const { impl, calls } = demo();
    const w = createPortFaultWrapper({
      rules: [{ port: 'P', method: 'publish', mode: 'error', everyNth: 3 }],
    });
    const wrapped = w.wrap('P', impl);
    await expect(wrapped.publish(1)).resolves.toBe(2); // call 1 ok
    await expect(wrapped.publish(2)).resolves.toBe(4); // call 2 ok
    await expect(wrapped.publish(3)).rejects.toBeInstanceOf(PortFaultInjectedError); // call 3 faults
    expect(calls.publish).toBe(2);
  });

  it('`times` spends the fault after N firings so a resumed attempt succeeds', async () => {
    const { impl, calls } = demo();
    const w = createPortFaultWrapper({
      rules: [{ port: 'P', method: 'publish', mode: 'error', times: 1 }],
    });
    const wrapped = w.wrap('P', impl);
    await expect(wrapped.publish(1)).rejects.toBeInstanceOf(PortFaultInjectedError); // first fails
    await expect(wrapped.publish(2)).resolves.toBe(4); // then out of the way
    await expect(wrapped.publish(3)).resolves.toBe(6);
    expect(calls.publish).toBe(2);
  });

  // The latency is `node:timers/promises`' `setTimeout`, which vi's fake timers do not drive (6.6 of
  // _plans/one-citation-reader-and-shared-helpers.md): a short real one instead.
  it('injects latency then delegates', async () => {
    const { impl, calls } = demo();
    const w = createPortFaultWrapper({
      rules: [{ port: 'P', method: 'publish', mode: 'latency', latencyMs: 30 }],
    });
    const wrapped = w.wrap('P', impl);
    const started = performance.now();
    const promise = wrapped.publish(7);
    expect(calls.publish).toBe(0);
    await expect(promise).resolves.toBe(14);
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
    expect(calls.publish).toBe(1);
  });

  it('duplicate mode delivers twice (idempotency probe)', async () => {
    const { impl, calls } = demo();
    const w = createPortFaultWrapper({
      rules: [{ port: 'P', method: 'publish', mode: 'duplicate' }],
    });
    const wrapped = w.wrap('P', impl);
    await wrapped.publish(9);
    expect(calls.publish).toBe(2);
  });

  describe('oversize mode', () => {
    interface ExecResult {
      activityRecordId: string;
      result: {
        status: string;
        artifacts: { relativePath: string; content: string; artifactType: string }[];
      };
    }
    function executor(): { impl: { execute(x: string): Promise<ExecResult> }; calls: string[] } {
      const calls: string[] = [];
      return {
        calls,
        impl: {
          execute: (x) => {
            calls.push(x);
            return Promise.resolve({
              activityRecordId: 'rec-1',
              result: {
                status: 'success',
                artifacts: [{ relativePath: 'a.md', content: 'a', artifactType: 'doc' }],
              },
            });
          },
        },
      };
    }

    it('calls the real method and pads its result.artifacts by `bytes`', async () => {
      const { impl, calls } = executor();
      const w = createPortFaultWrapper({
        rules: [{ port: 'ActivityExecutor', method: 'execute', mode: 'oversize', bytes: 1000 }],
      });
      const out = await w.wrap('ActivityExecutor', impl).execute('in');
      expect(calls).toEqual(['in']);
      expect(out.activityRecordId).toBe('rec-1');
      expect(out.result.status).toBe('success');
      expect(out.result.artifacts).toHaveLength(2);
      expect(out.result.artifacts[0]?.relativePath).toBe('a.md');
      expect(out.result.artifacts[1]).toMatchObject({
        relativePath: OVERSIZE_ARTIFACT_PATH,
        artifactType: 'port_fault_padding',
      });
      expect(out.result.artifacts[1]?.content).toHaveLength(1000);
    });

    it('pads a top-level artifacts list too', async () => {
      const impl = {
        run: () =>
          Promise.resolve({
            artifacts: [] as { relativePath: string; content: string; artifactType: string }[],
          }),
      };
      const w = createPortFaultWrapper({ rules: [{ port: 'P', mode: 'oversize', bytes: 5 }] });
      const out = await w.wrap('P', impl).run();
      expect(out.artifacts.map((a) => a.content)).toEqual(['xxxxx']);
    });

    it('refuses loud on a result with no artifacts list', async () => {
      const { impl, calls } = demo();
      const w = createPortFaultWrapper({ rules: [{ port: 'P', mode: 'oversize', bytes: 5 }] });
      await expect(w.wrap('P', impl).publish(1)).rejects.toThrow(/no artifacts list/);
      expect(calls.publish).toBe(1);
    });

    it('`times` spends it: the next call returns the real result untouched', async () => {
      const { impl } = executor();
      const w = createPortFaultWrapper({
        rules: [{ port: 'E', method: 'execute', mode: 'oversize', bytes: 10, times: 1 }],
      });
      const wrapped = w.wrap('E', impl);
      expect((await wrapped.execute('1')).result.artifacts).toHaveLength(2);
      expect((await wrapped.execute('2')).result.artifacts).toHaveLength(1);
    });
  });
});
