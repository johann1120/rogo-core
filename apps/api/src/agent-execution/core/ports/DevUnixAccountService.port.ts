// Rogo user → unix account on the Rogo box.
//
// The VS Code deep link cannot be built without it: the URI's authority is
// `ssh-remote+<unixAccount>@<host>`, and there is no way to derive that account
// from `req.actor`. A user with no mapping gets no link — never a guessed
// one, which would point a developer at somebody else's home directory.
// _plans/vscode-remote-sessions.md Phase 3.

export interface DevUnixAccountRow {
  userId: string;
  unixAccount: string;
}

export interface IDevUnixAccountService {
  // null when this user has no account on the box.
  findByUserId(userId: string): Promise<DevUnixAccountRow | null>;
  // Idempotent upsert — re-running provisioning must not fail.
  set(userId: string, unixAccount: string): Promise<DevUnixAccountRow>;
  // Offboarding. Idempotent.
  remove(userId: string): Promise<void>;
  list(): Promise<DevUnixAccountRow[]>;
}

let _impl: IDevUnixAccountService | undefined;

export function registerDevUnixAccountService(impl: IDevUnixAccountService): void {
  _impl = impl;
}

export function getDevUnixAccountService(): IDevUnixAccountService {
  if (!_impl) {
    throw new Error('IDevUnixAccountService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetDevUnixAccountService(): void {
  _impl = undefined;
}
