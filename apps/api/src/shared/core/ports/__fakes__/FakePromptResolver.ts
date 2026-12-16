import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import type {
  IPromptResolver,
  PromptResolution,
} from '../../../../change-requests/core/ports/PromptResolver.port.js';

// Returns an empty template regardless. The default test suite doesn't need
// real prompt content; the real PromptResolver is exercised in its own
// integration spec against a tmpdir.
export class FakePromptResolver implements IPromptResolver {
  async resolve(activityType: string, context: AgentContext): Promise<string> {
    const meta = await this.resolveWithMeta(activityType, context);
    return meta.text;
  }

  resolveWithMeta(_activityType: string, _context: AgentContext): Promise<PromptResolution> {
    return Promise.resolve({
      text: '',
      promptHash: 'sha256:000000000000',
      templateSha: '0'.repeat(40),
      sourcePath: '',
    });
  }
}
