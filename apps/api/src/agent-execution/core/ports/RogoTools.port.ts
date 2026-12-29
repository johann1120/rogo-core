export interface RogoToolsRun {
  readonly runId: string;
  readonly changeRequestId: string | null;
  readonly customerId: string | null;
  readonly readOnly: boolean;
}

export interface RogoToolSummary {
  readonly tool: string;
  readonly effect: 'read' | 'act';
  readonly says: string;
}

export interface RogoToolDescription extends RogoToolSummary {
  readonly input: unknown;
}

export interface IRogoTools {
  list(run: RogoToolsRun): Promise<readonly RogoToolSummary[]>;
  describe(run: RogoToolsRun, tools: readonly string[]): Promise<readonly RogoToolDescription[]>;
  call(run: RogoToolsRun, tool: string, args: Record<string, unknown>): Promise<unknown>;
}

export class RogoToolRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RogoToolRefused';
  }
}

let _impl: IRogoTools | undefined;

export function registerRogoTools(impl: IRogoTools): void {
  _impl = impl;
}

export function findRogoTools(): IRogoTools | undefined {
  return _impl;
}

export function resetRogoTools(): void {
  _impl = undefined;
}
