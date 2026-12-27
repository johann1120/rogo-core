// Ask workspace operations have narrow ports: shell runs only in an isolated disposable copy;
// a hotfix lives in a different worktree and can stop only at an open pull request.
import type { CrHotfixInput, CrRunCheckInput } from '@rogo/api-schemas';

export interface AskSandboxRequest extends CrRunCheckInput {
  readonly screenshot?: boolean;
  readonly runPretest?: boolean;
  readonly jobId: string;
  readonly repositoryId: string;
  readonly conversationId: string;
}
export interface AskSandboxResult {
  readonly snapshot?: { readonly head: string; readonly tree: string };
  readonly screenshotPng?: string;
  readonly exitCode: number;
  readonly output: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
  readonly copyMs: number;
  readonly changes: readonly string[];
}
export interface IAskSandbox {
  run(request: AskSandboxRequest, signal?: AbortSignal): Promise<AskSandboxResult>;
}

// The repository's fix commands on a hotfix's files (model-step-tools 7.2): run in Ask's sandbox —
// a disposable copy of the change request's worktree, no network — on the files as the hotfix
// writes them; nothing runs on the hotfix branch. Each command gets the files as argv.
export interface AskFormatRequest {
  readonly repositoryId: string;
  readonly changeRequestId: string;
  readonly conversationId: string;
  readonly jobId: string;
  readonly commands: readonly string[];
  readonly files: readonly { path: string; content: string }[];
  readonly timeoutMs: number;
}
export interface AskFormatResult {
  // Every file as the commands left it (unchanged ones included), in the request's order.
  readonly files: readonly { path: string; content: string }[];
  // The command that failed, its exit and its output's tail; null when every command passed.
  readonly failed: { command: string; exitCode: number; timedOut: boolean; output: string } | null;
}
export interface IAskFormatter {
  format(request: AskFormatRequest, signal?: AbortSignal): Promise<AskFormatResult>;
}
export interface AskSandboxLease {
  readonly lost: AbortSignal;
  readonly timings: { readonly ladderMs: number };
  currentGrantMs(): number;
  onGrant(listener: (grantMs: number) => void): () => void;
  adopt(exited: Promise<unknown>): void;
  assertHeld(): Promise<void>;
  release(): Promise<boolean>;
  expireNow(): Promise<void>;
}

export interface AskHotfixRequest extends CrHotfixInput {
  readonly conversationId: string;
  readonly repositoryId: string;
  readonly repositoryUrl: string;
  readonly targetBranch: string;
}
export interface AskHotfixState {
  readonly branch: string;
  readonly head: string | null;
  readonly tree: string | null;
}
export interface AskHotfixResult extends AskHotfixState {
  readonly says: string;
  readonly prUrl?: string;
}
export interface IAskHotfix {
  inspect(request: AskHotfixRequest): Promise<AskHotfixState>;
  run(request: AskHotfixRequest, expected?: AskHotfixState): Promise<AskHotfixResult>;
}

let sandbox: IAskSandbox | undefined;
let sandboxExecution: (IAskSandbox & IAskFormatter) | undefined;
let hotfix: IAskHotfix | undefined;
export function registerAskSandbox(value: IAskSandbox): void {
  sandbox = value;
}
export function registerAskSandboxExecution(value: IAskSandbox & IAskFormatter): void {
  sandboxExecution = value;
}
export function registerAskHotfix(value: IAskHotfix): void {
  hotfix = value;
}
export function getAskSandbox(): IAskSandbox {
  if (sandbox === undefined) throw new Error('Ask sandbox is not wired.');
  return sandbox;
}
export function getAskSandboxExecution(): IAskSandbox & IAskFormatter {
  if (sandboxExecution === undefined) throw new Error('Ask sandbox execution is not wired.');
  return sandboxExecution;
}
export function getAskHotfix(): IAskHotfix {
  if (hotfix === undefined) throw new Error('Ask hotfix workspace is not wired.');
  return hotfix;
}
export function resetAskWorkspace(): void {
  sandbox = undefined;
  sandboxExecution = undefined;
  hotfix = undefined;
}

export interface AskSandboxContainer {
  readonly image: string;
  readonly name: string;
  readonly label: string;
  readonly copyPath: string;
  readonly readOnlyMounts: readonly { source: string; target: string }[];
  readonly environment: Readonly<Record<string, string>>;
  readonly command: readonly string[];
  readonly supervisorScript: string;
  readonly timeoutMs: number;
}
export interface AskSandboxProcessResult {
  readonly exitCode: number;
  readonly output: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}
export interface IAskSandboxRuntime {
  readonly inlineDependencies?: boolean;
  image(): Promise<string>;
  execute(
    input: AskSandboxContainer,
    lease: AskSandboxLease,
    signal?: AbortSignal,
  ): Promise<AskSandboxProcessResult>;
  cleanup(name: string, label: string): Promise<void>;
}
