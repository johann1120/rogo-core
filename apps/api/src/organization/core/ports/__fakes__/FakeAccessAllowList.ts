import { type AccessAllowList, AccessAllowListError } from '../AccessAllowList.port.js';
import type { AccessApplication } from '../AccessTokens.port.js';

type Call = 'add' | 'remove' | 'has' | 'revokeSessions';

export class FakeAccessAllowList implements AccessAllowList {
  private readonly emails = new Map<string, Set<string>>();
  private failures: { call: Call; code: 'UNAVAILABLE' | 'REFUSED'; after: boolean }[] = [];
  readonly revoked: { audience: string; email: string }[] = [];

  failNext(call: Call, code: 'UNAVAILABLE' | 'REFUSED', after = false): void {
    this.failures.push({ call, code, after });
  }

  clearFailures(): void {
    this.failures = [];
  }

  private of({ accessAudience }: AccessApplication): Set<string> {
    const held = this.emails.get(accessAudience) ?? new Set<string>();
    this.emails.set(accessAudience, held);
    return held;
  }

  private async guarded(call: Call, change: () => void): Promise<void> {
    const index = this.failures.findIndex((failure) => failure.call === call);
    const [failure] = index === -1 ? [] : this.failures.splice(index, 1);
    if (failure?.after) change();
    if (failure) throw new AccessAllowListError(failure.code, 'fake');
    change();
  }

  list(application: AccessApplication): string[] {
    return [...this.of(application)].toSorted((a, b) => a.localeCompare(b));
  }

  add(application: AccessApplication, email: string): Promise<void> {
    return this.guarded('add', () => this.of(application).add(email.trim().toLowerCase()));
  }

  remove(application: AccessApplication, email: string): Promise<void> {
    return this.guarded('remove', () => this.of(application).delete(email.trim().toLowerCase()));
  }

  async has(application: AccessApplication, email: string): Promise<boolean> {
    let held = false;
    await this.guarded('has', () => {
      held = this.of(application).has(email.trim().toLowerCase());
    });
    return held;
  }

  revokeSessions(application: AccessApplication, email: string): Promise<void> {
    return this.guarded('revokeSessions', () => {
      this.revoked.push({
        audience: application.accessAudience,
        email: email.trim().toLowerCase(),
      });
    });
  }
}
