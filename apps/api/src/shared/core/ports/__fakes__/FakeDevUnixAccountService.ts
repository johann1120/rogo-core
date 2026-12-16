import type {
  DevUnixAccountRow,
  IDevUnixAccountService,
} from '../../../../agent-execution/core/ports/DevUnixAccountService.port.js';

export class FakeDevUnixAccountService implements IDevUnixAccountService {
  // userId → unixAccount
  private readonly byUser = new Map<string, string>();

  findByUserId(userId: string): Promise<DevUnixAccountRow | null> {
    const unixAccount = this.byUser.get(userId);
    return Promise.resolve(unixAccount === undefined ? null : { userId, unixAccount });
  }

  set(userId: string, unixAccount: string): Promise<DevUnixAccountRow> {
    // The unique constraint is modelled: a test that maps two users to one
    // account should fail here, not silently pass and break on real Postgres.
    for (const [otherUser, account] of this.byUser) {
      if (account === unixAccount && otherUser !== userId) {
        return Promise.reject(
          new Error(`unix account "${unixAccount}" is already mapped to ${otherUser}`),
        );
      }
    }
    this.byUser.set(userId, unixAccount);
    return Promise.resolve({ userId, unixAccount });
  }

  remove(userId: string): Promise<void> {
    this.byUser.delete(userId);
    return Promise.resolve();
  }

  list(): Promise<DevUnixAccountRow[]> {
    return Promise.resolve(
      [...this.byUser].map(([userId, unixAccount]) => ({ userId, unixAccount })),
    );
  }
}
