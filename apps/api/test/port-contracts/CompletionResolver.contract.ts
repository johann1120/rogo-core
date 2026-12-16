import { beforeEach, describe, expect, it } from 'vitest';
import type {
  CompletionCapabilities,
  CompletionTarget,
  ICompletionResolver,
  PreparedCompletion,
} from '../../src/models/core/ask/ports/CompletionResolver.port.js';

export interface CompletionResolverHarness {
  resolver: ICompletionResolver;
  target: CompletionTarget;
  missingTarget: CompletionTarget;
  capabilities: CompletionCapabilities;
  calls: () => number;
  identity: () => unknown;
  expectedIdentity: unknown;
  lastSignal: () => AbortSignal | undefined;
  changeConfiguration: () => void;
  changedContextWindow: number;
  failResolution: (error: Error) => void;
  failExecution: (error: Error) => void;
}

async function prepared(h: CompletionResolverHarness): Promise<PreparedCompletion> {
  const execution = await h.resolver.prepare(h.target);
  if (execution === null) throw new Error('The supported contract target did not resolve');
  return execution;
}
const request = () => ({ messages: [{ role: 'user' as const, content: 'Return JSON.' }] });

export function completionResolverContract(
  name: string,
  factory: () => CompletionResolverHarness | Promise<CompletionResolverHarness>,
): void {
  describe(`Completion resolver — ${name}`, () => {
    let h: CompletionResolverHarness;
    beforeEach(async () => {
      h = await factory();
    });

    it('reports an unsupported route or absent assignment without executing a model', async () => {
      expect(await h.resolver.prepare(h.missingTarget)).toBeNull();
      expect(h.calls()).toBe(0);
    });

    it('declares the actual execution capabilities and exact target without a model call', async () => {
      const execution = await prepared(h);
      expect(execution.target).toEqual(h.target);
      expect(execution.capabilities).toEqual(h.capabilities);
      expect(h.calls()).toBe(0);
    });

    it('executes only when asked and reuses the prepared execution for a shape repair', async () => {
      const execution = await prepared(h);
      expect(h.calls()).toBe(0);
      expect((await execution.complete(request())).content).toBe('{"ok":true}');
      expect(h.calls()).toBe(1);
      expect(h.identity()).toEqual(h.expectedIdentity);
      expect((await execution.complete(request())).content).toBe('{"ok":true}');
      expect(h.calls()).toBe(2);
      expect(h.identity()).toEqual(h.expectedIdentity);
    });

    it('pins configuration for the original answer and repair while later questions see changes', async () => {
      const execution = await prepared(h);
      h.changeConfiguration();
      const next = await prepared(h);
      expect(execution.capabilities).toEqual(h.capabilities);
      expect(next.capabilities.contextWindow).toBe(h.changedContextWindow);
      await execution.complete(request());
      expect(h.identity()).toEqual(h.expectedIdentity);
      await execution.complete(request());
      expect(h.identity()).toEqual(h.expectedIdentity);
    });

    it('does not let a caller mutate the input target after preparation', async () => {
      const target = { ...h.target };
      const execution = await h.resolver.prepare(target);
      if (execution === null) throw new Error('Missing supported execution');
      target.route = 'changed';
      target.model = 'changed';
      expect(execution.target).toEqual(h.target);
      await execution.complete(request());
      expect(h.identity()).toEqual(h.expectedIdentity);
    });

    it('keeps its private target independent from the returned target view', async () => {
      const execution = await prepared(h);
      try {
        Object.assign(execution.target, { route: 'changed', model: 'changed' });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error; // A frozen view is also valid.
      }
      await execution.complete(request());
      expect(h.identity()).toEqual(h.expectedIdentity);
    });

    it('keeps capability metadata immutable for the execution budget', async () => {
      const execution = await prepared(h);
      try {
        Object.assign(execution.capabilities, {
          contextWindow: 1,
          evidenceTools: !h.capabilities.evidenceTools,
        });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
      expect(execution.capabilities).toEqual(h.capabilities);
      await execution.complete(request());
      expect(h.identity()).toEqual(h.expectedIdentity);
    });

    it('forwards the same caller cancellation signal to the prepared transport', async () => {
      const execution = await prepared(h);
      const controller = new AbortController();
      await execution.complete({ ...request(), signal: controller.signal });
      expect(h.lastSignal()).toBe(controller.signal);
    });

    it('propagates an unread resolver failure without executing', async () => {
      const error = new Error('configuration unread');
      h.failResolution(error);
      await expect(h.resolver.prepare(h.target)).rejects.toBe(error);
      expect(h.calls()).toBe(0);
    });

    it('propagates a transport failure from the pinned execution', async () => {
      const execution = await prepared(h);
      const error = new Error('transport failed');
      h.failExecution(error);
      await expect(execution.complete(request())).rejects.toBe(error);
      expect(h.calls()).toBe(1);
    });
  });
}
