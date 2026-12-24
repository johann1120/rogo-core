import type { AgentContext, AgentResult } from '../../../agent-execution/core/domain/agent.js';
import { interpretVerification } from '../domain/verification-policy.js';
import type { IVerificationRunner } from '../ports/VerificationRunner.port.js';

const sampleTest = 'test/check-number.test.mjs';

export async function verifySampleRegression(
  context: Pick<AgentContext, 'worktreePath' | 'signal'>,
  repo: { name: string; repoUrl: string; clonePath: string | null } | null,
  runner: Pick<IVerificationRunner, 'verify'>,
): Promise<AgentResult> {
  if (
    repo?.name !== 'sample-repo' ||
    !repo.repoUrl.startsWith('file:///') ||
    !repo.repoUrl.endsWith('/fixtures/sample-repo.git') ||
    !repo.clonePath?.match(/^cr-smoke-[a-zA-Z0-9]+\/sample\/_repos\/sample-repo$/)
  ) {
    return {
      status: 'blocked',
      outputData: null,
      artifacts: [],
      errorMessage: 'Expected the disposable local sample repository',
    };
  }
  const command = `node --test ${sampleTest}`;
  const result = await runner.verify(context.worktreePath, {
    commands: [command],
    install: false,
    ...(context.signal && { signal: context.signal }),
  });
  const [check] = result.checks;
  if (
    interpretVerification(result).outcome !== 'passed' ||
    check?.command !== command ||
    check.reusedFrom ||
    result.reused
  ) {
    return {
      status: 'blocked',
      outputData: null,
      artifacts: [],
      errorMessage: `Local regression test did not pass: ${check?.outputTail ?? result.skipped ?? command}`,
    };
  }
  return {
    status: 'success',
    artifacts: [],
    outputData: {
      shape: 'system_result',
      summary: 'Local sample regression passed',
      checks: result.checks,
    },
  };
}
