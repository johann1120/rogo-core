// Where the editor bridge keeps a signed-in person's credential
// (_plans/mvp-rework/14-skills-for-my-sessions.md, "Client side: `rogo-mcp`"): the refresh token
// from Auth0's device flow, one per api URL. The access token never comes here; it lives in the
// bridge's memory and is refreshed before it expires.
//
// An interface so no spec touches the person's own credential (`pnpm check` also runs on prod's
// box): the bridge's `cli.ts` passes the private file store (`file-store.ts`,
// `~/.config/rogo-mcp/credentials/`), specs an in-memory store or a temp folder. Two harnesses'
// bridges share one credential, and rotation makes the stored token stale the moment either
// refreshes, so a refresh re-reads it under a per-credential lock before it spends it (3.4).

// What is kept for one api: the refresh token, and when it was written (ISO), so a reader that
// re-reads under the lock can tell a token another process rotated in.
export interface StoredCredential {
  refreshToken: string;
  savedAt: string;
}

export interface TokenStore {
  readonly lockDir?: string;
  // The credential kept for `key` (the api URL), or null when nobody is signed in there.
  read(key: string): Promise<StoredCredential | null>;
  // Replaces what is kept for `key`.
  write(key: string, credential: StoredCredential): Promise<void>;
  // Forgets `key`'s credential; false when there was none.
  remove(key: string): Promise<boolean>;
}
