import { randomUUID } from 'node:crypto';
import { constants, promises as disk } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { getCrStore } from '../../../../change-requests/core/ports/CrStore.port.js';
import type { Env } from '../../../../env.js';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import {
  type AttemptStartEvidence,
  attemptCapture,
  attemptStartSchema,
  boundarySchema,
  type CaptureParents,
  type StartKey,
  startKey,
} from '../../../core/activity-replay/attempt-start.js';
import { privateDir } from './private-dir.js';

async function location(root: string, key: StartKey, create: boolean) {
  const { cr, record, attempt } = startKey.parse(key);
  const starts = path.join(root, 'starts');
  const dir = path.join(starts, cr);
  for (const p of [root, starts, dir]) await privateDir(p, create);
  return path.join(dir, `${record}.${String(attempt)}.json`);
}

export async function publish(
  root: string,
  evidence: AttemptStartEvidence,
  fs: Pick<typeof disk, 'writeFile' | 'link' | 'rm'> = disk,
) {
  const { cr, record, attempt } = evidence;
  const target = await location(root, { cr, record, attempt }, true);
  const pending = path.join(root, 'starts', cr, `.${randomUUID()}`);
  const digest = sha256(canonicalJson(evidence));
  try {
    await fs.writeFile(pending, JSON.stringify({ digest, evidence }), { mode: 0o600, flag: 'wx' });
    await fs.link(pending, target);
  } finally {
    await fs.rm(pending, { force: true });
  }
}

const envelope = z.strictObject({ digest: z.string(), evidence: attemptStartSchema });
export async function readAttemptStart(
  root: string,
  key: StartKey,
  fs: Pick<typeof disk, 'open'> = disk,
) {
  try {
    const file = await fs.open(
      await location(root, key, false),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        stat.nlink !== 1 ||
        (stat.mode & 0o077) !== 0
      )
        throw new Error('Unsafe attempt evidence');
      const { digest, evidence } = envelope.parse(JSON.parse(await file.readFile('utf8')));
      if (
        digest !== sha256(canonicalJson(evidence)) ||
        evidence.cr !== key.cr ||
        evidence.record !== key.record ||
        evidence.attempt !== key.attempt
      )
        throw new Error('Mismatched attempt evidence');
      return evidence;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

type CaptureEnv = Pick<Env, 'NODE_ENV' | 'ROGO_REPLAY_CAPTURE_CR' | 'DATA_DIR' | 'ROGO_STACK'>;
export function captureTarget(env: CaptureEnv) {
  const cr = z.uuid().safeParse(env.ROGO_REPLAY_CAPTURE_CR).data;
  if (
    !cr ||
    env.NODE_ENV !== 'development' ||
    !['rogo-core-local', 'rogo-core-develop'].includes(env.ROGO_STACK) ||
    !path.isAbsolute(env.DATA_DIR)
  )
    return;
  const root = path.join(env.DATA_DIR, 'activity-replay');
  return { cr, root };
}

export function developmentAttemptCapture(
  env: Pick<Env, 'NODE_ENV' | 'ROGO_REPLAY_CAPTURE_CR' | 'DATA_DIR' | 'ROGO_STACK'>,
  loadParents?: CaptureParents,
  captureWorkspace?: (dir: string) => Promise<unknown>,
) {
  const target = captureTarget(env);
  if (!target) return;
  const { cr, root } = target;
  return attemptCapture(
    cr,
    getCrStore,
    (evidence) => publish(root, evidence),
    loadParents,
    captureWorkspace,
  );
}

export async function saveBoundary(
  root: string,
  raw: z.infer<typeof boundarySchema>,
  fs: typeof disk = disk,
) {
  const value = boundarySchema.parse(raw);
  const prefix = await location(
    root,
    { cr: value.cr, record: value.record, attempt: value.attempt },
    false,
  );
  const dir = `${prefix}.requests`;
  await privateDir(dir);
  const body = canonicalJson(value);
  const name = `${randomUUID()}-${sha256(body)}.json`;
  await fs.writeFile(path.join(dir, name), body, { mode: 0o600, flag: 'wx' });
}

export async function readBoundary(root: string, key: StartKey, fs: typeof disk = disk) {
  const dir = `${await location(root, key, false)}.requests`;
  try {
    await privateDir(dir, false);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const entries = await fs.readdir(dir);
  return Promise.all(
    entries
      .toSorted((a, b) => a.localeCompare(b))
      .map(async (name) => {
        if (!/^[a-f0-9-]{36}-[a-f0-9]{64}\.json$/.test(name))
          throw new Error('Invalid request evidence name');
        const file = await fs.open(
          path.join(dir, name),
          constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
        );
        try {
          const stat = await file.stat();
          if (
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.uid !== process.getuid?.() ||
            (stat.mode & 0o077) !== 0 ||
            stat.size > 16_384
          )
            throw new Error('Unsafe request evidence');
          const body = await file.readFile('utf8');
          const value = boundarySchema.parse(JSON.parse(body));
          if (
            !name.endsWith(`-${sha256(body)}.json`) ||
            value.cr !== key.cr ||
            value.record !== key.record ||
            value.attempt !== key.attempt
          )
            throw new Error('Mismatched request evidence');
          return value;
        } finally {
          await file.close();
        }
      }),
  );
}
