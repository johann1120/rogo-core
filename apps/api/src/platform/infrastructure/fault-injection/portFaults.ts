// J3 — fault injection at the PORT boundary. A thin Proxy decorator that wraps
// any registered port adapter and, per an explicit policy, injects latency,
// errors, duplicate deliveries or an oversized result around the real impl. Because
// every dependency flows through `registerX(impl)` in wiring.ts, turning a port
// faulty is a one-line wrap there with ZERO domain-code changes.
//
// Fail-loud, never silent:
//   • the policy comes from ONE explicit env var (PORT_FAULT_INJECTION, JSON);
//   • an invalid policy throws at boot (no half-parsed chaos);
//   • it is REFUSED in production — a set policy there aborts wiring, so chaos
//     can never be turned on against real customers by a stray env var.
// Injected faults are correlationId-stamped (`port_fault.injected`) so they're
// traceable in `pnpm logs` exactly like a real failure.

import { setTimeout as delay } from 'node:timers/promises';

import { correlationStore, getLogger } from '../../../logger.js';

export type FaultMode = 'error' | 'latency' | 'duplicate' | 'oversize';

// One rule: on calls to `port`.`method` (any method if omitted), trigger the
// fault every `everyNth` calls (default 1 = always → deterministic + repeatable).
export interface FaultRule {
  port: string;
  method?: string;
  mode: FaultMode;
  everyNth?: number;
  // Fire at most this many times, then get out of the way (default: forever).
  // `times: 1` is "fail the first call" — the one-off fault a park/resume
  // drill needs, where `everyNth` would fail the resumed attempt too.
  times?: number;
  latencyMs?: number;
  code?: string;
  message?: string;
  // 'oversize': how many bytes of padding the real call's result gains (required).
  bytes?: number;
}

export interface FaultPolicy {
  rules: readonly FaultRule[];
}

const EMPTY_POLICY: FaultPolicy = { rules: [] };
const VALID_MODES = new Set<FaultMode>(['error', 'latency', 'duplicate', 'oversize']);

// The error an 'error'-mode rule throws — a structured, self-describing envelope
// (A3 shape) so an injected fault surfaces exactly like a real correlated error,
// not a blank 500.
export class PortFaultInjectedError extends Error {
  readonly statusCode = 500;
  readonly code: string;
  readonly retriable = true;
  readonly remediation = 'injected by PORT_FAULT_INJECTION — clear the policy to stop';
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PortFaultInjectedError';
    this.code = code;
  }
}

/**
 * Parse the policy from its raw env string. `undefined`/empty → no faults.
 * Throws on malformed JSON or a bad rule (fail-loud). Throws if a policy is set
 * while `isProduction` — chaos is dev/staging-only.
 */
export function parseFaultPolicy(raw: string | undefined, isProduction: boolean): FaultPolicy {
  if (raw === undefined || raw.trim() === '') return EMPTY_POLICY;
  if (isProduction) {
    throw new Error(
      'PORT_FAULT_INJECTION is set in production — refusing to enable fault injection',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`PORT_FAULT_INJECTION is not valid JSON: ${String(error)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new TypeError('PORT_FAULT_INJECTION must be a JSON array of fault rules');
  }
  const rules = parsed.map((r, i) => parseRule(r, i));
  return { rules };
}

function parseRule(raw: unknown, index: number): FaultRule {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`PORT_FAULT_INJECTION rule ${String(index)} is not an object`);
  }
  const r = raw as Record<string, unknown>;
  const port = r['port'];
  const mode = r['mode'];
  if (typeof port !== 'string' || port === '') {
    throw new Error(`PORT_FAULT_INJECTION rule ${String(index)} needs a non-empty "port"`);
  }
  if (typeof mode !== 'string' || !VALID_MODES.has(mode as FaultMode)) {
    throw new Error(
      `PORT_FAULT_INJECTION rule ${String(index)} has invalid "mode" (want error|latency|duplicate|oversize)`,
    );
  }
  const rule: FaultRule = { port, mode: mode as FaultMode };
  if (typeof r['method'] === 'string') rule.method = r['method'];
  if (typeof r['everyNth'] === 'number' && r['everyNth'] >= 1)
    rule.everyNth = Math.floor(r['everyNth']);
  if (typeof r['times'] === 'number' && r['times'] >= 1) rule.times = Math.floor(r['times']);
  if (typeof r['latencyMs'] === 'number') rule.latencyMs = r['latencyMs'];
  if (typeof r['code'] === 'string') rule.code = r['code'];
  if (typeof r['message'] === 'string') rule.message = r['message'];
  if (typeof r['bytes'] === 'number' && r['bytes'] >= 1) rule.bytes = Math.floor(r['bytes']);
  if (rule.mode === 'oversize' && rule.bytes === undefined) {
    throw new Error(`PORT_FAULT_INJECTION rule ${String(index)} (oversize) needs "bytes" >= 1`);
  }
  return rule;
}

// The artifact an 'oversize' rule adds to a result.
export const OVERSIZE_ARTIFACT_PATH = '_port_fault/oversize.txt';

interface Artifacts {
  artifacts: { relativePath: string; content: string; artifactType: string }[];
}

function hasArtifacts(value: unknown): value is Artifacts {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { artifacts?: unknown }).artifacts)
  );
}

// Pads the real call's result by `bytes`, as one more artifact: on the result's own `artifacts`
// list, or on its `result.artifacts` (`ActivityExecutor.execute`'s `{ activityRecordId, result }`).
// A field that rides to Temporal's completion whole — how an agent output over the blob limit is
// reproduced (failure-logging-and-diagnosis Phase 3). A result with neither list is refused loud.
function padResult<R>(value: R, rule: FaultRule): R {
  const outer: unknown = value;
  const nested: unknown =
    typeof outer === 'object' && outer !== null
      ? (outer as { result?: unknown }).result
      : undefined;
  let holder: Artifacts;
  if (hasArtifacts(value)) holder = value;
  else if (hasArtifacts(nested)) holder = nested;
  else {
    throw new Error(
      `PORT_FAULT_INJECTION oversize on ${rule.port}.${rule.method ?? '*'}: the result has no artifacts list to pad`,
    );
  }
  holder.artifacts.push({
    relativePath: OVERSIZE_ARTIFACT_PATH,
    content: 'x'.repeat(rule.bytes ?? 0),
    artifactType: 'port_fault_padding',
  });
  return value;
}

export interface PortFaultWrapper {
  // Wrap a port impl so its methods consult the policy. Returns the impl
  // UNCHANGED when no rule targets `portName` (zero overhead on normal runs).
  wrap<T extends object>(portName: string, impl: T): T;
  readonly active: boolean;
}

/**
 * Build a wrapper from a policy. Per (port, method) an internal counter makes
 * `everyNth` deterministic, so a given policy reproduces the same fault sequence
 * every run — reproducible chaos, not flaky chaos.
 */
export function createPortFaultWrapper(policy: FaultPolicy): PortFaultWrapper {
  const counters = new Map<string, number>();
  const fired = new Map<string, number>();

  // The first rule targeting this port+method (methods rarely carry more than
  // one rule; first-match keeps the invoke path unambiguous).
  function ruleFor(port: string, method: string): FaultRule | undefined {
    return policy.rules.find(
      (r) => r.port === port && (r.method === undefined || r.method === method),
    );
  }

  async function applyRule<R>(rule: FaultRule, key: string, invoke: () => Promise<R>): Promise<R> {
    const n = (counters.get(key) ?? 0) + 1;
    counters.set(key, n);
    const everyNth = rule.everyNth ?? 1;
    if (n % everyNth !== 0) return invoke(); // not this call
    const firedSoFar = fired.get(key) ?? 0;
    if (rule.times !== undefined && firedSoFar >= rule.times) return invoke(); // spent
    fired.set(key, firedSoFar + 1);

    getLogger().warn(
      {
        correlationId: correlationStore.getStore()?.correlationId,
        port: rule.port,
        method: rule.method ?? '*',
        mode: rule.mode,
        ...(rule.bytes !== undefined && { bytes: rule.bytes }),
      },
      'port_fault.injected',
    );

    if (rule.mode === 'latency') {
      await delay(rule.latencyMs ?? 1000);
      return invoke();
    }
    if (rule.mode === 'duplicate') {
      // Deliver twice — proves the consumer/side effect is idempotent on re-run.
      await invoke();
      return invoke();
    }
    if (rule.mode === 'oversize') return padResult(await invoke(), rule);
    // error
    throw new PortFaultInjectedError(
      rule.code ?? 'INJECTED_PORT_FAULT',
      rule.message ?? `chaos: injected fault on ${rule.port}.${rule.method ?? '*'}`,
    );
  }

  // Build the faulted replacement for one method (kept at this scope so the
  // Proxy `get` trap stays shallow — no deeply-nested function literals).
  function faultedMethod(
    fn: (...a: unknown[]) => unknown,
    key: string,
    rule: FaultRule,
  ): (...a: unknown[]) => Promise<unknown> {
    return (...args: unknown[]) => applyRule(rule, key, () => Promise.resolve(fn(...args)));
  }

  function get(
    target: object,
    prop: string | symbol,
    receiver: unknown,
    portName: string,
  ): unknown {
    const orig = Reflect.get(target, prop, receiver) as unknown;
    if (typeof orig !== 'function' || typeof prop !== 'string') return orig;
    const fn = (orig as (...a: unknown[]) => unknown).bind(target);
    const rule = ruleFor(portName, prop);
    return rule === undefined ? fn : faultedMethod(fn, `${portName}.${prop}`, rule);
  }

  function wrap<T extends object>(portName: string, impl: T): T {
    if (!policy.rules.some((r) => r.port === portName)) return impl;
    return new Proxy(impl, {
      get: (target, prop, receiver) => get(target, prop, receiver, portName),
    });
  }

  return { wrap, active: policy.rules.length > 0 };
}
