// The VS Code Remote-SSH deep link, and the null rules that are ITS OWN rather
// than a copy of claudeWebDeepLink's.
//
// The URI form under test was read out of the shipped builds, not documentation
// (_plans/vscode-remote-sessions.md, "Phase 0 findings"): VS Code's
// `getWindowOpenableFromProtocolUrl` splits everything after
// `vscode://vscode-remote/` at the FIRST `/` — segment one is the remote
// authority, the rest is the folder path.

import { describe, expect, it } from 'vitest';
import { vscodeRemoteDeepLink } from '../../../src/change-requests/core/human-loop/ticket-deep-link.js';

// An ssh-config ALIAS, not an FQDN: the authority is whatever the developer's
// own `~/.ssh/config` calls the box, so their HostName/User/Port/IdentityFile
// apply and Rogo overrides none of them.
const HOST = 'mac01';
const WT = '/data/rogo/shyfox/rogo-mvp-test/_repos/rogo-mvp-test/worktrees/cr-abc123-johann';

describe('vscodeRemoteDeepLink', () => {
  it('builds ssh-remote+<host> followed by the absolute worktree path', () => {
    expect(vscodeRemoteDeepLink(HOST, WT)).toBe(`vscode://vscode-remote/ssh-remote+${HOST}${WT}`);
  });

  it("never prepends a unix account — the developer's ssh config owns the user", () => {
    // `user@alias` overrides the config's own `User`, so a box where the Rogo
    // account and the login name differ would authenticate as the wrong one.
    const url = vscodeRemoteDeepLink(HOST, WT) ?? '';
    expect(url).not.toContain('@');
  });

  it('splits authority from path at the first slash after the prefix', () => {
    // This is the whole contract: what VS Code hands Remote-SSH must be exactly
    // `ssh-remote+<host>`, and the folder must be the rest verbatim.
    const url = vscodeRemoteDeepLink(HOST, WT) ?? '';
    const rest = url.slice('vscode://vscode-remote/'.length);
    const firstSlash = rest.indexOf('/');
    expect(rest.slice(0, firstSlash)).toBe(`ssh-remote+${HOST}`);
    expect(rest.slice(firstSlash)).toBe(WT);
  });

  it('refuses a relative path — VS Code would resolve it against nothing', () => {
    expect(vscodeRemoteDeepLink(HOST, 'worktrees/cr-abc')).toBeNull();
  });

  it('refuses a path ending in :<digits> — VS Code routes that to "open a FILE"', () => {
    // The failure is silent: the window opens on a file-that-isn't rather than
    // the worktree, with no error anywhere.
    expect(vscodeRemoteDeepLink(HOST, '/data/rogo/wt:42')).toBeNull();
    // A digit that is not preceded by a colon is fine.
    expect(vscodeRemoteDeepLink(HOST, '/data/rogo/wt-42')).not.toBeNull();
  });

  it('refuses a slash in the host — it would be eaten as the split point', () => {
    expect(vscodeRemoteDeepLink('host/evil', WT)).toBeNull();
  });

  it('refuses an empty host', () => {
    expect(vscodeRemoteDeepLink('', WT)).toBeNull();
  });

  it('accepts an explicit user@host, for a box nobody has a config entry for', () => {
    expect(vscodeRemoteDeepLink('johann@mac01.tail1bf17.ts.net', WT)).toBe(
      `vscode://vscode-remote/ssh-remote+johann@mac01.tail1bf17.ts.net${WT}`,
    );
  });

  it('does NOT require a GitHub repo — a path is a path', () => {
    // The rule that must not be copied from claudeWebDeepLink. Copying it would
    // null the link for the `file://` sample-repo fixture — exactly the
    // environment the e2e runs in — and the test would then assert null forever
    // and pass for the wrong reason.
    const fixtureWorktree = '/data/rogo/fixtures/sample-repo/worktrees/cr-abc123-johann';
    expect(vscodeRemoteDeepLink(HOST, fixtureWorktree)).toBe(
      `vscode://vscode-remote/ssh-remote+${HOST}${fixtureWorktree}`,
    );
  });
});
