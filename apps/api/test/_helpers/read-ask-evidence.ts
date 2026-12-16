import type { SessionToolContext } from '../../src/agent-execution/core/ports/session-tools.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import type { CompletionRequest } from '../../src/models/core/ask/ports/ModelCompletion.port.js';

export class EvidenceModelCompletion extends FakeModelCompletion {
  readonly evidence: Map<string, string>[] = [];
  private readonly served = new WeakSet<object>();
  override async complete(request: CompletionRequest) {
    if (request.sessionTools !== undefined && !this.served.has(request.sessionTools)) {
      this.evidence.push(await readAskEvidence(request));
      this.served.add(request.sessionTools);
    }
    return super.complete(request);
  }
}

const context: SessionToolContext = {
  callId: 'evidence-contract',
  emitEvent: () => {
    throw new Error('Evidence tools must not emit workflow events');
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('No owner answer in an evidence contract')),
};
// Exercise the public in-memory tools exactly as a tool-hosting completion does.
export async function readAskEvidence(request: CompletionRequest): Promise<Map<string, string>> {
  const values = new Map<string, string>();
  if (request.sessionTools === undefined) return values;
  const index = request.sessionTools.tools.find((tool) => tool.name === 'evidence_index');
  const read = request.sessionTools.tools.find((tool) => tool.name === 'evidence_read');
  if (index === undefined || read === undefined) throw new Error('Missing evidence tools');
  let offset: number | null = 0;
  const names: string[] = [];
  while (offset !== null) {
    const page = (await index.handler({ offset }, context)) as {
      parts: { name: string }[];
      nextOffset: number | null;
    };
    names.push(...page.parts.map((part) => part.name));
    offset = page.nextOffset;
  }
  for (const name of names) {
    let content = '';
    offset = 0;
    while (offset !== null) {
      const page = (await read.handler({ name, offset }, context)) as {
        content: string;
        nextOffset: number | null;
      };
      content += page.content;
      offset = page.nextOffset;
    }
    values.set(name, content);
  }
  return values;
}
