import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { sha256 } from '../../../../shared/core/domain/content-digest.js';
import { scrubSecrets } from '../../../../shared/core/domain/secret-scrub.js';
import { contentsOfEdits } from '../../scope/exact-edits.js';
import { formatHotfixFiles } from '../../scope/hotfix-format.js';
import type {
  AskFormatRequest,
  AskFormatResult,
  AskHotfixRequest,
  AskHotfixResult,
  AskHotfixState,
  AskSandboxRequest,
  AskSandboxResult,
  IAskFormatter,
  IAskHotfix,
  IAskSandbox,
} from '../AskWorkspace.port.js';

export class FakeAskSandbox implements IAskSandbox {
  readonly calls: AskSandboxRequest[] = [];
  next: AskSandboxResult = {
    exitCode: 0,
    output: '',
    truncated: false,
    timedOut: false,
    snapshot: { head: 'head', tree: 'tree' },
    copyMs: 1,
    changes: [],
  };
  failure: Error | null = null;
  async run(request: AskSandboxRequest, signal?: AbortSignal): Promise<AskSandboxResult> {
    signal?.throwIfAborted();
    this.calls.push(structuredClone(request));
    if (this.failure !== null) throw this.failure;
    const output = scrubSecrets(this.next.output);
    return {
      ...structuredClone(this.next),
      output: output.slice(0, 64_000),
      truncated: this.next.truncated || output.length > 64_000,
    };
  }
}

// The repository's fix commands, run on fakes (7.2): each command's `transform` applied to every
// file in turn; a command named in `failing` fails with its output.
export class FakeAskFormatter implements IAskFormatter {
  readonly calls: AskFormatRequest[] = [];
  constructor(
    private readonly transform: (content: string, command: string) => string = (content) => content,
    private readonly failing: ReadonlyMap<string, string> = new Map(),
  ) {}
  format(request: AskFormatRequest): Promise<AskFormatResult> {
    this.calls.push(structuredClone(request));
    let files = request.files.map((file) => ({ ...file }));
    for (const command of request.commands) {
      const output = this.failing.get(command);
      if (output !== undefined)
        return Promise.resolve({
          files: request.files.map((file) => ({ ...file })),
          failed: { command, exitCode: 1, timedOut: false, output },
        });
      files = files.map((file) => ({ ...file, content: this.transform(file.content, command) }));
    }
    return Promise.resolve({ files, failed: null });
  }
}

export class FakeAskHotfix implements IAskHotfix {
  readonly calls: AskHotfixRequest[] = [];
  constructor(
    // As the adapter: the repository's fix commands and the sandbox that runs them (7.2).
    private readonly fixCommands: readonly string[] = [],
    private readonly formatter: IAskFormatter = new FakeAskFormatter(),
  ) {}
  lastSays = '';
  state: AskHotfixState = { branch: 'hotfix/fake', head: null, tree: null };
  next: AskHotfixResult | null = null;
  private readonly files = new Map<string, string>();
  private committedTree: string | null = null;
  failure: Error | null = null;
  inspect(): Promise<AskHotfixState> {
    return Promise.resolve(structuredClone(this.state));
  }
  async run(request: AskHotfixRequest, expected?: AskHotfixState): Promise<AskHotfixResult> {
    if (
      expected !== undefined &&
      (expected.head !== this.state.head || expected.tree !== this.state.tree)
    )
      throw new Error('The hotfix changed after approval; request the action again.');
    this.calls.push(structuredClone(request));
    if (this.failure !== null) throw this.failure;
    if (this.next !== null) {
      this.state = { branch: this.next.branch, head: this.next.head, tree: this.next.tree };
      return structuredClone(this.next);
    }
    if (request.operation === 'edit') await this.edit(request);
    else if (request.operation === 'commit') {
      if (this.state.head === null) throw new Error('Edit the hotfix before committing.');
      this.committedTree = this.state.tree;
      this.state = { ...this.state, head: sha256(`commit:${this.state.tree ?? ''}`) };
    } else if (this.committedTree === null || this.committedTree !== this.state.tree) {
      throw new Error('Commit the hotfix edits before pushing or opening its pull request.');
    }
    return {
      ...this.state,
      says:
        request.operation === 'edit'
          ? `The hotfix edit completed. ${this.lastSays}`
          : `The hotfix ${request.operation} completed.`,
      ...(request.operation === 'open_pr' && { prUrl: 'https://example.invalid/fake-hotfix' }),
    };
  }

  // An edit as the adapter makes it: paths checked, exact replacements planned on the files the
  // call's edits leave (7.1), then formatted by the fix commands (7.2).
  private async edit(request: AskHotfixRequest): Promise<void> {
    for (const edit of request.edits) {
      const relative = normalizeRepoPath(edit.path);
      if (
        relative === null ||
        relative === '' ||
        relative !== edit.path ||
        relative.split('/').some((part) => part === '.git' || part === 'node_modules')
      )
        throw new Error(
          'An edit must name a normalized repository file outside .git and node_modules.',
        );
    }
    const contents = await contentsOfEdits(request.edits, (rel) =>
      Promise.resolve(this.files.get(rel) ?? null),
    );
    const formatted = await formatHotfixFiles(contents, this.fixCommands, (files, commands) =>
      this.formatter.format({
        repositoryId: request.repositoryId,
        changeRequestId: request.changeRequestId,
        conversationId: request.conversationId,
        jobId: 'fake-format',
        commands,
        files,
        timeoutMs: 120_000,
      }),
    );
    this.lastSays = formatted.says;
    for (const edit of formatted.files) this.files.set(edit.path, edit.content);
    this.state = {
      ...this.state,
      head: this.state.head ?? sha256('base'),
      tree: sha256(JSON.stringify([...this.files].toSorted(([a], [b]) => a.localeCompare(b)))),
    };
  }
}
