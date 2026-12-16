// Shared leaf values for completion transport and prepared execution ports.
import type { ExecutionBudgetEnforcement } from '../../../../agent-execution/core/domain/execution-budget.js';
import type { Effort } from '../../../../agent-execution/core/domain/execution-profile.js';
import type { SessionToolServer } from '../../../../agent-execution/core/ports/session-tools.js';

export interface CompletionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionRequest {
  // The provider route id (`ollama`, `openrouter`), lowercase.
  route: string;
  // The model as the route names it: what follows the route and its slash.
  model: string;
  messages: CompletionMessage[];
  // Asks the route for structured output (`response_format` of type
  // `json_schema`). The reply is still checked by the caller.
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  maxOutputTokens?: number;
  sessionTools?: SessionToolServer;
  // In the selected harness's turnCapUnit; never raises its own cap.
  maxTurns?: number;
  executionBudget?: ExecutionBudgetEnforcement;
  // Structured selection of per-link budget instructions; the content belongs to Ask policy.
  executionInstructions?: {
    readonly messageIndex: number;
    readonly links: readonly { readonly index: number; readonly content: string }[];
  };
  // A failed substantive attempt restarts on another execution; coverage must start fresh.
  onExecutionRestart?: () => void;
  // How hard the model thinks, in Rogo's vocabulary; the provider's kind spells
  // it (D5). Absent: nothing is sent and the provider decides.
  effort?: Effort;
  signal?: AbortSignal;
}

export interface CompletionReply {
  content: string;
  // The provider's own id for the response (`chatcmpl-…`, `gen-…`): what
  // prices it after the fact.
  responseId: string | null;
  // The model that answered, when the route names one.
  answeredModel: string | null;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}
