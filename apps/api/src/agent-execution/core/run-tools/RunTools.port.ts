// The run tool table (_plans/model-step-tools/model-step-tools.md 1.1, decided option B,
// 2026-11-14): the tools a model step is handed by name, bound to the facts of its run.
//
// It sits beside the toolset catalog (`platform/core/agent-toolsets/`), never inside it. The
// catalog serves every row of a toolset to its HTTP MCP and to the editor, and its `run(caller,
// args)` carries no run facts; a run-only tool (`run_check`, `edit_files`, `check_submission`, …)
// is therefore registered here, and nothing but a step's session composition reads this table —
// so it is never listed by the HTTP MCP, the editor or a conversation. A tool both sides use is one
// core function with two thin wrappers under the same name: a catalog row and an entry here.
//
// The table defines no tool. Each owning domain's presentation ring (`<domain>/features/
// agent-tools/`) builds its entries, and the composition root registers them. A step's contract
// names the entries it mounts (`stepTools`); the engine binds them per run.
//
// `F` is the facts a run is handed (the change requests' `CrRunFacts`). An entry declares the facts
// it reads (`needs`) and is bound with those alone (I): a run that lacks one — an intake has no
// change request, no worktree — is refused at bind time, naming the tool and the fact, never handed
// an `undefined` it would read as a fact.

import type { ZodRawShape } from 'zod';

import type { SessionToolDefinition } from '../ports/session-tools.js';

// The facts `K` of `F`, each present: what a bound entry reads.
export type BoundFacts<F, K extends keyof F> = { readonly [P in K]-?: NonNullable<F[P]> };

export interface RunToolEntry<F> {
  // The tool's name on the step's server; unique in the table.
  readonly name: string;
  readonly description: string;
  readonly inputShape: ZodRawShape;
  // The run facts the tool reads. It is bound with these and no other.
  readonly needs: readonly (keyof F & string)[];
  // Left out of a run that lacks a fact it needs, instead of refused.
  readonly optional?: true;
  // The handler for one run, given exactly the facts it needs.
  bind(facts: Readonly<Partial<F>>): SessionToolDefinition['handler'];
}

/**
 * An entry, typed by the facts it needs: `bind` sees each as present. `runTool<CrRunFacts>()({ … })`.
 */
export function runTool<F>() {
  return <K extends keyof F & string>(entry: {
    readonly name: string;
    readonly description: string;
    readonly inputShape: ZodRawShape;
    readonly needs: readonly K[];
    readonly optional?: true;
    bind(facts: BoundFacts<F, K>): SessionToolDefinition['handler'];
  }): RunToolEntry<F> => entry as unknown as RunToolEntry<F>;
}

export class RunToolBindError extends Error {
  override readonly name = 'RunToolBindError';
}

export interface IRunTools<F> {
  // Every registered name, in registration order.
  names(): readonly string[];
  // The named entries bound to one run's facts, in the order named. Throws `RunToolBindError` for a
  // name not registered, a name given twice, or a fact an entry needs that the run lacks.
  bind(names: readonly string[], facts: Readonly<Partial<F>>): SessionToolDefinition[];
}

/** The table. A name registered twice stops the boot: two tools can never answer to one name. */
export class RunToolTable<F> implements IRunTools<F> {
  private readonly entries = new Map<string, RunToolEntry<F>>();

  constructor(entries: readonly RunToolEntry<F>[] = []) {
    for (const entry of entries) this.register(entry);
  }

  register(entry: RunToolEntry<F>): void {
    if (this.entries.has(entry.name))
      throw new Error(`run tool "${entry.name}" is registered twice`);
    this.entries.set(entry.name, entry);
  }

  names(): readonly string[] {
    return [...this.entries.keys()];
  }

  bind(names: readonly string[], facts: Readonly<Partial<F>>): SessionToolDefinition[] {
    if (new Set(names).size !== names.length)
      throw new RunToolBindError(`a step names one run tool twice: ${names.join(', ')}`);
    return names.flatMap((name) => {
      const entry = this.entries.get(name);
      if (entry === undefined)
        throw new RunToolBindError(
          `run tool "${name}" is not registered (registered: ${this.names().join(', ') || 'none'})`,
        );
      return isLeftOut(entry, facts) ? [] : [bindEntry(entry, facts)];
    });
  }
}

// An optional entry on a run that lacks a fact it needs.
export function isLeftOut<F>(entry: RunToolEntry<F>, facts: Readonly<Partial<F>>): boolean {
  if (entry.optional !== true) return false;
  const given = new Map<string, unknown>(Object.entries(facts));
  return entry.needs.some((key) => (given.get(key) ?? null) === null);
}

// One entry bound: its definition, its handler given only the facts it declared.
export function bindEntry<F>(
  entry: RunToolEntry<F>,
  facts: Readonly<Partial<F>>,
): SessionToolDefinition {
  // Only the declared keys, read through a Map so no key off a caller reaches an index expression.
  const given = new Map<string, unknown>(Object.entries(facts));
  const picked = new Map<string, unknown>();
  for (const key of entry.needs) {
    const value = given.get(key);
    if (value === undefined || value === null)
      throw new RunToolBindError(
        `run tool "${entry.name}" needs ${key}, which this run does not have`,
      );
    picked.set(key, value);
  }
  return {
    name: entry.name,
    description: entry.description,
    inputSchema: entry.inputShape,
    handler: entry.bind(Object.fromEntries(picked) as Partial<F>),
  };
}
