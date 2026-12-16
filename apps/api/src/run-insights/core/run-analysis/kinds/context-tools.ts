// Context tools (_plans/tech-debt-from-retros/top-improvements-tool.md, 2.2): named, read-only tool
// sets a kind mounts beside its record tools — reads of work items, change requests and commits —
// served on the same `run_record` session server (arch.run-record-and-analysis #8: never a write
// tool). The composition root registers each set; a kind names the sets it mounts, and a kind
// naming one that is not registered is refused at its registration, not at run time.

import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import type { Asker } from '../domain/asker.js';

// What a set is built for: one analysis's run.
export interface ContextToolsInput {
  analysisId: string;
  asker: Asker;
  recordIds: readonly string[];
}

export interface ContextToolSet {
  // The tools' names, known before a run: what `allowedTools` lists and the tools line names.
  readonly tools: readonly string[];
  build(input: ContextToolsInput): SessionToolDefinition[];
}

export class AnalysisContextTools {
  private readonly sets = new Map<string, ContextToolSet>();

  register(id: string, set: ContextToolSet): this {
    if (this.sets.has(id)) throw new Error(`context tool set "${id}" is already registered`);
    this.sets.set(id, set);
    return this;
  }

  has(id: string): boolean {
    return this.sets.has(id);
  }

  // The tool names the sets mount, in the order named.
  toolNames(ids: readonly string[]): string[] {
    return ids.flatMap((id) => [...this.setOf(id).tools]);
  }

  // The sets' tools for one run; a tool a set builds that it did not declare is refused, so
  // `allowedTools` never misses a mounted tool.
  build(ids: readonly string[], input: ContextToolsInput): SessionToolDefinition[] {
    return ids.flatMap((id) => {
      const set = this.setOf(id);
      const built = set.build(input);
      const undeclared = built.filter((tool) => !set.tools.includes(tool.name));
      if (undeclared.length > 0) {
        throw new Error(
          `context tool set "${id}" built tools it does not declare: ${undeclared.map((t) => t.name).join(', ')}`,
        );
      }
      return built;
    });
  }

  private setOf(id: string): ContextToolSet {
    const set = this.sets.get(id);
    if (set === undefined) throw new Error(`no context tool set "${id}"`);
    return set;
  }
}
