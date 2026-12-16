// Conversation workspaces in memory: `mount` answers what a spec sets (per conversation id, else
// `next`), records every call, and can be made to throw; `release` and `sweep` are recorded. A
// release may be held open (`holdReleases`) so a spec sees whether its caller awaited it.

import {
  type ConversationWorkspaces,
  type MountedWorkspace,
  type MountWorkspaceInput,
  NO_WORKSPACE,
} from '../ConversationWorkspaces.port.js';

export class FakeConversationWorkspaces implements ConversationWorkspaces {
  readonly mounts: MountWorkspaceInput[] = [];
  // Released conversation ids, in the order the releases started.
  readonly released: string[] = [];
  // Released conversation ids, in the order the releases finished.
  readonly releaseDone: string[] = [];
  sweeps = 0;
  // What a mount answers for any conversation without its own answer.
  next: MountedWorkspace = NO_WORKSPACE;
  readonly byConversation = new Map<string, MountedWorkspace>();
  mountError: Error | null = null;
  releaseError: Error | null = null;
  sweepCount = 0;
  private gate: Promise<void> | null = null;
  private openGate: (() => void) | null = null;

  mount(input: MountWorkspaceInput): Promise<MountedWorkspace> {
    this.mounts.push(input);
    if (this.mountError !== null) return Promise.reject(this.mountError);
    return Promise.resolve(this.byConversation.get(input.conversation.id) ?? this.next);
  }

  async release(conversationId: string): Promise<void> {
    this.released.push(conversationId);
    if (this.gate !== null) await this.gate;
    if (this.releaseError !== null) throw this.releaseError;
    this.releaseDone.push(conversationId);
  }

  sweep(): Promise<number> {
    this.sweeps += 1;
    return Promise.resolve(this.sweepCount);
  }

  // Every release from now on waits until `letReleasesGo()`.
  holdReleases(): void {
    this.gate = new Promise((resolve) => {
      this.openGate = resolve;
    });
  }

  letReleasesGo(): void {
    this.openGate?.();
    this.gate = null;
    this.openGate = null;
  }
}
