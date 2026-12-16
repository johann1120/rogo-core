// What a headless run's shadow checks share (_plans/jev/jev-pilots-implementation.md 6.2, 6.3):
// whether their purpose can reach a model from this box — checked at most once per `ttlMs` for the
// run, so on a box with no route a check is a field read — and whom their rows are for, resolved
// once per run and only when there is a route to ask. Neither ever throws.

import type { RunDecisionContext } from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { crLogger, getLogger } from '../../../../logger.js';
import { getScopeContextResolver } from '../../ports/ScopeContextResolver.port.js';
import { decideHasRoute } from '../decide.js';
import type { DecidePurposeName } from '../purposes.js';
import type { DecisionScope } from '../types.js';

// The model use and the provider rows are cached for 30 s by their adapters; a run reads the
// answer again no more often than they do.
export const RUN_ROUTE_TTL_MS = 30_000;

export class RunRoute {
  private known: { readonly routed: boolean; readonly at: number } | null = null;
  private reading: Promise<boolean> | null = null;

  constructor(
    private readonly purpose: DecidePurposeName,
    private readonly ttlMs: number = RUN_ROUTE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  // The answer while it is fresh — a field and a clock read, the whole cost of a check once it is
  // known — or null when it has to be read.
  answer(): boolean | null {
    if (this.known !== null && this.now() - this.known.at < this.ttlMs) return this.known.routed;
    return null;
  }

  // The read in flight, or a new one (`decideHasRoute`, which never rejects).
  read(): Promise<boolean> {
    this.reading ??= decideHasRoute(this.purpose).then((routed) => {
      this.known = { routed, at: this.now() };
      this.reading = null;
      return routed;
    });
    return this.reading;
  }
}

// Whom a run's rows are for: what its context names, the change request's customer and client
// resolved once when the context lacks them. A failed resolve leaves them null.
export class RunScope {
  private resolved: Promise<DecisionScope> | null = null;

  constructor(private readonly context: RunDecisionContext) {}

  of(): Promise<DecisionScope> {
    this.resolved ??= resolveScope(this.context);
    return this.resolved;
  }
}

async function resolveScope(context: RunDecisionContext): Promise<DecisionScope> {
  const known: DecisionScope = {
    changeRequestId: context.changeRequestId,
    repositoryId: context.repositoryId,
    customerId: context.customerId,
    clientId: context.clientId,
  };
  const crId = context.changeRequestId;
  if (crId === null || (context.customerId !== null && context.clientId !== null)) return known;
  try {
    const scope = await getScopeContextResolver().resolve(crId);
    return {
      ...known,
      customerId: context.customerId ?? scope.customerId,
      clientId: context.clientId ?? scope.clientId,
    };
  } catch (error) {
    crLogger(crId).debug({ err: error }, 'decide: run scope not resolved');
    return known;
  }
}

// The asks a check has started and not finished, for a spec and for shutdown.
export class RunAsks {
  private readonly running = new Set<Promise<void>>();

  // `ask` started behind the caller once the purpose is known to have a route: nothing at all —
  // no task, no read — while the run's answer is a known no; a wait on the run's one route read
  // while it is not known. A failure only logs, under `failed`.
  startWhenRouted(
    route: RunRoute,
    ask: () => Promise<void>,
    failed: string,
    where: Record<string, unknown>,
  ): void {
    const known = route.answer();
    if (known === false) return;
    this.start(
      async () => {
        if (known === true || (await route.read())) await ask();
      },
      failed,
      where,
    );
  }

  // `ask` started behind the caller; a failure only logs, under `failed`.
  start(ask: () => Promise<void>, failed: string, where: Record<string, unknown>): void {
    const task = Promise.resolve()
      .then(ask)
      .catch((error: unknown) => {
        getLogger().warn({ ...where, err: error }, failed);
      });
    this.running.add(task);
    void task.finally(() => this.running.delete(task));
  }

  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }
}
