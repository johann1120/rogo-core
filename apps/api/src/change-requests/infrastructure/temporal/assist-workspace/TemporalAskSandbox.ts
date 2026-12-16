import type { Client } from '@temporalio/client';
import { getLogger } from '../../../../logger.js';
import type {
  AskFormatRequest,
  AskFormatResult,
  AskSandboxRequest,
  AskSandboxResult,
  IAskFormatter,
  IAskSandbox,
} from '../../../core/ports/AskWorkspace.port.js';

// The API has no Docker socket. Ask shell requests run on the worker through this narrow port.
export class TemporalAskSandbox implements IAskSandbox, IAskFormatter {
  constructor(
    private readonly client: Client,
    private readonly taskQueue: string,
  ) {}
  async run(request: AskSandboxRequest, signal?: AbortSignal): Promise<AskSandboxResult> {
    return (await this.started(
      'askSandboxWorkflow',
      `ask-sandbox-${request.jobId}`,
      request,
      signal,
    )) as AskSandboxResult;
  }

  // The hotfix's formatting (7.2), the same route: the api has no Docker socket.
  async format(request: AskFormatRequest, signal?: AbortSignal): Promise<AskFormatResult> {
    return (await this.started(
      'askFormatWorkflow',
      `ask-format-${request.jobId}`,
      request,
      signal,
    )) as AskFormatResult;
  }

  private async started(
    workflow: string,
    workflowId: string,
    request: { jobId: string },
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const handle = await this.client.workflow.start(workflow, {
      workflowId,
      taskQueue: this.taskQueue,
      args: [request],
      workflowExecutionTimeout: '5 minutes',
    });
    const cancel = (): void => {
      void handle.cancel().catch((error: unknown) => {
        getLogger().warn({ err: error, jobId: request.jobId }, 'ask.sandbox.cancel_failed');
      });
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) await handle.cancel();
      return await handle.result();
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
}
