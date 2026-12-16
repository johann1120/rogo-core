import { Context } from '@temporalio/activity';
import type {
  AskFormatRequest,
  AskSandboxRequest,
  IAskFormatter,
  IAskSandbox,
} from '../../../core/ports/AskWorkspace.port.js';

export function makeRunAskSandboxFn(ports: { readonly askSandbox: IAskSandbox }) {
  return async (request: AskSandboxRequest) => {
    const context = Context.current();
    const timer = setInterval(() => {
      context.heartbeat({ jobId: request.jobId });
    }, 2000);
    try {
      return await ports.askSandbox.run(request, context.cancellationSignal);
    } finally {
      clearInterval(timer);
    }
  };
}

// The repository's fix commands on a hotfix's files (model-step-tools 7.2), on the worker beside the
// sandbox runs: the api has no Docker socket.
export function makeRunAskFormatFn(ports: { readonly askSandbox: IAskFormatter }) {
  return async (request: AskFormatRequest) => {
    const context = Context.current();
    const timer = setInterval(() => {
      context.heartbeat({ jobId: request.jobId });
    }, 2000);
    try {
      return await ports.askSandbox.format(request, context.cancellationSignal);
    } finally {
      clearInterval(timer);
    }
  };
}
