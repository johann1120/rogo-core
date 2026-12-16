// DeploymentSnapshotReader on the file system (_plans/deploy-instances.md, 3.2): the snapshot
// rogo-admin's agent writes into the instance folder (`_<instance>/admin/deployment.json`), which
// compose binds read-only into the api at `/run/rogo/admin` — a directory, because the admin
// replaces the file atomically (temp file + `mv`) and a single-file bind would pin the old one.
// The path is ROGO_DEPLOYMENT_FILE.
//
// Read, never fetched: there is no network here and no address of the admin anywhere (Security
// boundary). The file is validated as snapshot `version: 1` and cached by its identity (inode,
// mtime, size), so an unchanged file is stat'ed, not re-read, and an atomic replace is picked up
// on the next request.

/* eslint-disable security/detect-non-literal-fs-filename -- the path is ROGO_DEPLOYMENT_FILE, operator configuration */

import { readFile, stat } from 'node:fs/promises';

import { schemaIssueLines } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import type { DeploymentSnapshotReader } from '../../../../core/deployment/DeploymentSnapshotReader.port.js';
import type {
  DeploymentSnapshot,
  SnapshotRead,
  SnapshotRow,
} from '../../../../core/deployment/snapshot.js';

// 200 rows plus the running ones is tens of KB; anything near this is not a snapshot.
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const iso = z.iso.datetime({ offset: true });
const label = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

const rowSchema = z.object({
  build_id: z.string().min(1).max(128),
  sha,
  subject: z.string().max(1000).nullable(),
  // Added to version 1 after it shipped: a snapshot written before the admin carried it reads as
  // having none.
  summary: z.string().max(200).nullable().optional(),
  built_at: iso,
  position: z.number().int().nonnegative().nullable(),
  eligible: z.boolean(),
  latest_eligible: z.boolean(),
  instances: z.array(label).max(100),
});

// Snapshot format version 1 (3.1). Keys the format does not name are ignored, so the admin can
// add one without breaking an older api; a change to a named key is a new version.
const snapshotSchema = z.object({
  version: z.literal(1),
  written_at: iso,
  instance: z.object({
    id: z.string().min(1).max(128),
    name: label,
    role: label,
    track: label,
  }),
  deployed: z.object({ sha: sha.nullable(), at: iso.nullable() }),
  update: z.object({
    state: z.enum(['current', 'update_available', 'divergent', 'unknown']),
    target: rowSchema.nullable(),
  }),
  images: z.array(rowSchema).max(1000),
});

type FileRow = z.infer<typeof rowSchema>;

function toRow(row: FileRow): SnapshotRow {
  return {
    buildId: row.build_id,
    sha: row.sha,
    subject: row.subject,
    summary: row.summary ?? null,
    builtAt: row.built_at,
    position: row.position,
    eligible: row.eligible,
    latestEligible: row.latest_eligible,
    instances: row.instances,
  };
}

// The file's text as a snapshot, or why it is not one.
export function parseSnapshot(text: string): SnapshotRead {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { kind: 'malformed', detail: `not JSON: ${errorMessage(error)}` };
  }
  const parsed = snapshotSchema.safeParse(json);
  if (!parsed.success) {
    const first = schemaIssueLines(parsed.error, { cap: 1, root: '' })[0];
    return { kind: 'malformed', detail: first ?? 'invalid' };
  }
  const file = parsed.data;
  const snapshot: DeploymentSnapshot = {
    writtenAt: file.written_at,
    instance: { ...file.instance },
    deployed: { ...file.deployed },
    update: {
      state: file.update.state,
      target: file.update.target === null ? null : toRow(file.update.target),
    },
    images: file.images.map((row) => toRow(row)),
  };
  return { kind: 'ok', snapshot };
}

export class FsDeploymentSnapshotReader implements DeploymentSnapshotReader {
  private cached: { readonly identity: string; readonly read: SnapshotRead } | null = null;

  constructor(
    private readonly file: string,
    private readonly maxBytes = MAX_SNAPSHOT_BYTES,
  ) {}

  async read(): Promise<SnapshotRead> {
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(this.file);
    } catch (error) {
      this.cached = null;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
      return { kind: 'unreadable', detail: code ?? errorMessage(error) };
    }
    if (!info.isFile()) return { kind: 'unreadable', detail: 'not a regular file' };
    if (info.size > this.maxBytes) {
      return {
        kind: 'unreadable',
        detail: `${String(info.size)} bytes, over ${String(this.maxBytes)}`,
      };
    }
    const identity = `${String(info.ino)}:${String(info.mtimeMs)}:${String(info.size)}`;
    if (this.cached?.identity === identity) return this.cached.read;

    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Replaced or removed between the stat and the read: as if it were never there; the next
      // request reads the new one.
      if (code === 'ENOENT') return { kind: 'missing' };
      return { kind: 'unreadable', detail: code ?? errorMessage(error) };
    }
    const read = parseSnapshot(text);
    this.cached = { identity, read };
    return read;
  }
}
