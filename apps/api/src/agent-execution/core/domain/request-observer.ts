import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../ports/HeadlessAgentRunner.port.js';

interface Observer {
  before: (params: RunParams) => unknown;
  after?: (result: RunResult) => void;
  dry: boolean;
}
export function observedRunner(
  runner: IHeadlessAgentRunner,
  observer: Observer,
): IHeadlessAgentRunner {
  const run = async (params: RunParams) => {
    await observer.before(params);
    if (observer.dry) throw new Error('Dry preparation stopped before model invocation');
    const result = await runner.run(params);
    observer.after?.(result);
    return result;
  };
  return {
    run,
    ...(runner.transcriptFiles && { transcriptFiles: runner.transcriptFiles.bind(runner) }),
    ...(runner.readTranscript && { readTranscript: runner.readTranscript.bind(runner) }),
  };
}
