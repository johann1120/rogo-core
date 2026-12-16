import type { ExecutionLimit } from '../../../../../agent-execution/core/domain/execution-budget.js';
// A model in memory: each `complete` takes the next scripted reply (or error),
// and every request is kept so a spec can read what was sent.

import type {
  CompletionCapabilities,
  CompletionTarget,
  PreparedCompletion,
} from '../CompletionResolver.port.js';
import type {
  CompletionReply,
  CompletionRequest,
  IModelCompletion,
} from '../ModelCompletion.port.js';

export type ScriptedReply = string | Error | ((request: CompletionRequest) => Promise<string>);

export class FakeModelCompletion implements IModelCompletion {
  readonly requests: Omit<CompletionRequest, 'signal'>[] = [];
  private readonly script: ScriptedReply[] = [];

  constructor(
    private readonly routes: ReadonlyMap<
      string,
      {
        billed: boolean;
        tools?: boolean;
        capabilities?: Partial<CompletionCapabilities>;
        limits?: readonly ExecutionLimit[];
        fallbackCapabilities?: readonly CompletionCapabilities[];
      }
    > = new Map([['fake', { billed: false }]]),
  ) {}

  reply(...replies: ScriptedReply[]): this {
    this.script.push(...replies);
    return this;
  }

  hostsTools(route: string): boolean {
    return this.routes.get(route)?.tools === true;
  }

  hasRoute(route: string): Promise<boolean> {
    return Promise.resolve(this.routes.has(route));
  }

  routeIsBilled(route: string): Promise<boolean> {
    return Promise.resolve(this.routes.get(route)?.billed ?? false);
  }

  async prepare(requested: CompletionTarget): Promise<PreparedCompletion | null> {
    const target = Object.freeze({ ...requested });
    if (!(await this.hasRoute(target.route))) return null;
    const tools = this.hostsTools(target.route);
    const capabilities: CompletionCapabilities = {
      selection: tools ? 'assigned' : 'configured',
      wire: null,
      evidenceTools: tools,
      restrictedTools: tools,
      disabledProjectSettings: tools,
      dataOnlyTools: tools,
      readOnly: tools ? 'held' : null,
      harness: null,
      turnCapUnit: tools ? 'tool_calls' : null,
      contextWindow: null,
      ...this.routes.get(target.route)?.capabilities,
    };
    const route = this.routes.get(target.route);
    return {
      target,
      capabilities: Object.freeze(capabilities),
      ...(route?.limits === undefined
        ? {}
        : {
            limits: Object.freeze(
              structuredClone(route.limits).map((limit) => Object.freeze(limit)),
            ),
          }),
      ...(route?.fallbackCapabilities === undefined
        ? {}
        : {
            fallbackCapabilities: Object.freeze(
              structuredClone(route.fallbackCapabilities).map((capability) =>
                Object.freeze(capability),
              ),
            ),
          }),
      complete: (request) => this.complete({ ...request, ...target }),
    };
  }

  async complete(request: CompletionRequest): Promise<CompletionReply> {
    this.requests.push({
      ...structuredClone({
        route: request.route,
        model: request.model,
        messages: request.messages,
        ...(request.jsonSchema !== undefined && { jsonSchema: request.jsonSchema }),
        ...(request.maxOutputTokens !== undefined && { maxOutputTokens: request.maxOutputTokens }),
        ...(request.maxTurns !== undefined && { maxTurns: request.maxTurns }),
        ...(request.executionBudget !== undefined && { executionBudget: request.executionBudget }),
        ...(request.executionInstructions !== undefined && {
          executionInstructions: request.executionInstructions,
        }),
      }),
      ...(request.sessionTools !== undefined && { sessionTools: request.sessionTools }),
      ...(request.onExecutionRestart !== undefined && {
        onExecutionRestart: request.onExecutionRestart,
      }),
    });
    request.signal?.throwIfAborted();
    const next = this.script.shift() ?? new Error('FakeModelCompletion: no reply scripted');
    if (next instanceof Error) throw next;
    const content = typeof next === 'string' ? next : await next(request);
    return {
      content,
      responseId: `fake-${String(this.requests.length)}`,
      answeredModel: null,
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 20,
    };
  }
}
