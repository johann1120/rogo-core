import type { AgentResult } from '../../../agent-execution/core/domain/agent.js';

// The same durable step report on real and fake adapters.
export function renderStepOutput(activityType: string, result: AgentResult): string {
  const summary = result.outputData?.summary ?? result.errorMessage ?? result.status;
  return [
    `# ${activityType} — ${result.status}`,
    '',
    summary,
    '',
    '```json',
    JSON.stringify(result.outputData, null, 2),
    '```',
    '',
  ].join('\n');
}
