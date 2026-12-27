// The run tool table's fake (model-step-tools 1.1): the same answers as `RunToolTable`, and the
// binds it was asked for, so a spec sees which tools a step mounted and with which facts.

import type { SessionToolDefinition } from '../../ports/session-tools.js';
import {
  bindEntry,
  type IRunTools,
  isLeftOut,
  RunToolBindError,
  type RunToolEntry,
} from '../RunTools.port.js';

export class FakeRunTools<F> implements IRunTools<F> {
  readonly binds: { names: readonly string[]; facts: Readonly<Partial<F>> }[] = [];
  private readonly entries = new Map<string, RunToolEntry<F>>();

  constructor(entries: readonly RunToolEntry<F>[] = []) {
    for (const entry of entries) {
      if (this.entries.has(entry.name))
        throw new Error(`run tool "${entry.name}" is registered twice`);
      this.entries.set(entry.name, entry);
    }
  }

  names(): readonly string[] {
    return [...this.entries.keys()];
  }

  bind(names: readonly string[], facts: Readonly<Partial<F>>): SessionToolDefinition[] {
    this.binds.push({ names, facts });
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
