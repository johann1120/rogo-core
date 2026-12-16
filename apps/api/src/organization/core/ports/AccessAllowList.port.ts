import type { AccessApplication } from './AccessTokens.port.js';

export interface AccessAllowList {
  add(application: AccessApplication, email: string): Promise<void>;
  remove(application: AccessApplication, email: string): Promise<void>;
  has(application: AccessApplication, email: string): Promise<boolean>;
  revokeSessions(application: AccessApplication, email: string): Promise<void>;
}

export class AccessAllowListError extends Error {
  constructor(
    readonly code: 'UNAVAILABLE' | 'REFUSED',
    readonly reason: string,
    options?: { cause?: unknown },
  ) {
    super(code, options);
  }
}

let _impl: AccessAllowList | undefined;

export function registerAccessAllowList(impl: AccessAllowList): void {
  _impl = impl;
}

export function getAccessAllowList(): AccessAllowList {
  if (!_impl) throw new Error('AccessAllowList not wired');
  return _impl;
}

export function resetAccessAllowList(): void {
  _impl = undefined;
}
