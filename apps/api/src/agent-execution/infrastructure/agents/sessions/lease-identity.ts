// Who this process is, as a session lease names its holder (_plans/mvp-rework/01-session-resume.md,
// Decisions 1 and 7): `<api|worker>:<hostname>:<bootId>:<runId>`. The boot id is new on every
// process start, so a boot tells its own leases from an older boot's of the same driver on the
// same host — those belong to a process that is gone. The run id tells two drives of one process
// apart.

import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

import {
  holderOf,
  type LeaseHolder,
  type SessionDriver,
} from '../../../core/domain/session-lease.js';

// A holder part may not carry the separator.
function part(text: string): string {
  const cleaned = text.replaceAll(':', '-').trim();
  return cleaned === '' ? 'unknown' : cleaned.slice(0, 60);
}

const BOOT_ID = randomUUID().slice(0, 8);

export interface ProcessLeaseIdentity {
  readonly hostname: string;
  readonly bootId: string;
}

export function processLeaseIdentity(): ProcessLeaseIdentity {
  return { hostname: part(hostname()), bootId: BOOT_ID };
}

// A holder string for one drive of this process.
export function leaseHolderFor(
  driver: SessionDriver,
  identity: ProcessLeaseIdentity = processLeaseIdentity(),
  runId: string = randomUUID().slice(0, 8),
): string {
  const holder: LeaseHolder = {
    driver,
    hostname: identity.hostname,
    bootId: identity.bootId,
    runId: part(runId),
  };
  return holderOf(holder);
}
