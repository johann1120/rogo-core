import type { SimpleGit } from 'simple-git';

export interface GitClientInvocation {
  method: string;
  args: unknown[];
}
export interface GitClientConfiguration {
  env?: NodeJS.ProcessEnv | undefined;
  outputHandler?: Parameters<SimpleGit['outputHandler']>[0];
}
type Invoke = (
  configuration: GitClientConfiguration,
  invocation: GitClientInvocation,
) => Promise<unknown>;
interface ClientState {
  configuration: GitClientConfiguration;
  invoke: Invoke;
}

function captured(configuration: GitClientConfiguration): GitClientConfiguration {
  return {
    ...configuration,
    ...(configuration.env === undefined ? {} : { env: { ...configuration.env } }),
  };
}

function ignoreIntermediateFailure(): void {
  // silent-catch-ok: the final public chain handle owns the same failure.
}

function propertyOf(
  state: ClientState,
  previous: Promise<unknown> | undefined,
  property: string | symbol,
): unknown {
  if (property === 'then') return previous?.then.bind(previous);
  if (property === 'catch') return previous?.catch.bind(previous);
  if (property === 'finally') return previous?.finally.bind(previous);
  if (typeof property !== 'string') return;
  if (property === 'env')
    return (...args: unknown[]) => {
      state.configuration.env =
        typeof args[0] === 'string'
          ? { ...state.configuration.env, [args[0]]: args[1] as string }
          : { ...(args[0] as NodeJS.ProcessEnv) };
      return handle(state, previous);
    };
  if (property === 'outputHandler')
    return (handler: GitClientConfiguration['outputHandler']) => {
      state.configuration.outputHandler = handler;
      return handle(state, previous);
    };
  return (...args: unknown[]) => {
    const configuration = captured(state.configuration);
    const task = (previous ?? Promise.resolve()).then(() =>
      state.invoke(configuration, { method: property, args }),
    );
    // silent-catch-ok: SimpleGit starts tasks eagerly; the final chain owns failures.
    void task.catch(ignoreIntermediateFailure);
    return handle(state, task);
  };
}

function handle(state: ClientState, previous?: Promise<unknown>): SimpleGit {
  return new Proxy(Object.create(null) as object, {
    get: (_target, property) => propertyOf(state, previous, property),
  }) as SimpleGit;
}

// Roots are deliberately not thenable. Only command results implement the
// Promise/chain interface, preserving async functions returning a bare client.
export function scheduledGitClient(invoke: Invoke): SimpleGit {
  return handle({ configuration: {}, invoke });
}
