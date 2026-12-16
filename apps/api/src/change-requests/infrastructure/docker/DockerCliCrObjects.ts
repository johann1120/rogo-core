import { observeProcessPromise } from '../../../platform/core/ports/RuntimeOperations.port.js';
// CrDockerObjects over the docker CLI (box-disk-maintenance 5.8): `execFile`,
// no shell, against whatever daemon `docker` reaches — in the worker, the
// host's socket. Lists by `--filter label=k=v`, reads each object's labels and
// creation time with `inspect`, removes one object at a time.
//
// Idempotent removal: Docker's "no such …" / "not found" for an object that is
// already gone is success. A refusal (a volume in use, an image a container
// still holds) throws, for the caller to log and retry next pass. Nothing is
// forced beyond a container's own stop: `rm -f -v` takes a container and its
// anonymous volumes; an image goes by each of its tags (`image rm` without
// `-f`), so an image something else still uses stays.
//
// The arguments are fixed verbs plus ids Docker itself listed; nothing a
// person typed reaches the command line.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { getLogger } from '../../../logger.js';
import type {
  CrDockerKind,
  CrDockerObject,
  CrDockerObjects,
} from '../../core/ports/CrDockerObjects.port.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 32 * 1024 * 1024;

// Docker's words for an object that does not exist.
const GONE_RE = /no such (container|image|volume|network|object)|not found/i;

export interface DockerCliCrObjectsOptions {
  // The CLI binary; `docker` on PATH by default.
  binary?: string;
  // Per command.
  timeoutMs?: number;
  // `available()`'s own, shorter, deadline.
  probeTimeoutMs?: number;
}

class DockerCliError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly stderr: string,
    readonly stdout: string,
  ) {
    super(`docker ${args.join(' ')}: ${stderr.trim() || 'failed'}`);
    this.name = 'DockerCliError';
  }
}

// What one `inspect` entry says, per kind — only the fields read here.
interface InspectEntry {
  Id?: string;
  Name?: string;
  Created?: string;
  CreatedAt?: string;
  Labels?: Record<string, string> | null;
  RepoTags?: string[] | null;
  Config?: { Labels?: Record<string, string> | null } | null;
}

const LIST_ARGS = new Map<CrDockerKind, readonly string[]>([
  ['container', ['ps', '--all', '--quiet', '--no-trunc']],
  ['image', ['image', 'ls', '--quiet', '--no-trunc']],
  ['volume', ['volume', 'ls', '--quiet']],
  ['network', ['network', 'ls', '--quiet', '--no-trunc']],
]);

// `container inspect`, `image inspect`, …
const inspectArgs = (kind: CrDockerKind): string[] => [kind, 'inspect'];

// Whether `labels` holds every `wanted` pair.
function carries(labels: Readonly<Record<string, string>>, wanted: [string, string][]): boolean {
  const held = new Map(Object.entries(labels));
  return wanted.every(([k, v]) => held.get(k) === v);
}

function toDate(text: string | undefined): Date | null {
  if (text === undefined || text === '') return null;
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
}

function objectOf(kind: CrDockerKind, entry: InspectEntry): CrDockerObject | null {
  switch (kind) {
    case 'container': {
      if (entry.Id === undefined) return null;
      return {
        kind,
        id: entry.Id,
        name: (entry.Name ?? entry.Id).replace(/^\//, ''),
        labels: entry.Config?.Labels ?? {},
        createdAt: toDate(entry.Created),
      };
    }
    case 'image': {
      if (entry.Id === undefined) return null;
      return {
        kind,
        id: entry.Id,
        name: entry.RepoTags?.[0] ?? entry.Id,
        labels: entry.Config?.Labels ?? {},
        createdAt: toDate(entry.Created),
      };
    }
    case 'volume': {
      if (entry.Name === undefined) return null;
      return {
        kind,
        id: entry.Name,
        name: entry.Name,
        labels: entry.Labels ?? {},
        createdAt: toDate(entry.CreatedAt),
      };
    }
    case 'network': {
      if (entry.Id === undefined) return null;
      return {
        kind,
        id: entry.Id,
        name: entry.Name ?? entry.Id,
        labels: entry.Labels ?? {},
        createdAt: toDate(entry.Created),
      };
    }
  }
}

function parseInspect(stdout: string): InspectEntry[] {
  const trimmed = stdout.trim();
  if (trimmed === '') return [];
  const parsed: unknown = JSON.parse(trimmed);
  return Array.isArray(parsed) ? (parsed as InspectEntry[]) : [];
}

export class DockerCliCrObjects implements CrDockerObjects {
  private readonly binary: string;
  private readonly timeoutMs: number;
  private readonly probeTimeoutMs: number;

  constructor(options: DockerCliCrObjectsOptions = {}) {
    this.binary = options.binary ?? 'docker';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 10_000;
  }

  async available(): Promise<boolean> {
    try {
      const out = await this.docker(
        ['version', '--format', '{{.Server.Version}}'],
        this.probeTimeoutMs,
      );
      return out.trim() !== '';
    } catch (error) {
      // No Docker answering is an answer: the reaper says the flip.
      getLogger().debug({ err: error }, 'cr.reaper.docker.probe_failed');
      return false;
    }
  }

  async list(
    kind: CrDockerKind,
    labels: Readonly<Record<string, string>>,
  ): Promise<CrDockerObject[]> {
    const filters = Object.entries(labels).flatMap(([k, v]) => ['--filter', `label=${k}=${v}`]);
    const listed = await this.docker([...(LIST_ARGS.get(kind) ?? []), ...filters]);
    const ids = [
      ...new Set(
        listed
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== ''),
      ),
    ];
    if (ids.length === 0) return [];
    const entries = await this.inspect(kind, ids);
    const wanted = Object.entries(labels);
    // Docker's filter is trusted only as far as it narrows: every label is
    // checked again on what inspect says.
    return entries
      .map((entry) => objectOf(kind, entry))
      .filter((o): o is CrDockerObject => o !== null)
      .filter((o) => carries(o.labels, wanted));
  }

  async remove(object: Pick<CrDockerObject, 'kind' | 'id' | 'name'>): Promise<void> {
    try {
      switch (object.kind) {
        case 'container': {
          await this.docker(['container', 'rm', '--force', '--volumes', object.id]);
          return;
        }
        case 'volume': {
          await this.docker(['volume', 'rm', object.id]);
          return;
        }
        case 'network': {
          await this.docker(['network', 'rm', object.id]);
          return;
        }
        case 'image': {
          await this.removeImage(object.id);
          return;
        }
      }
    } catch (error) {
      if (isGone(error)) return;
      throw error;
    }
  }

  // By each tag, so the image goes when its last tag does; an untagged one by
  // its id. Never `-f`: a tag `-f` would strip from an image a container still
  // uses is a refusal here instead.
  private async removeImage(id: string): Promise<void> {
    const [entry] = await this.inspect('image', [id]);
    if (entry === undefined) return;
    const tags = (entry.RepoTags ?? []).filter((t) => t !== '' && t !== '<none>:<none>');
    await this.docker(['image', 'rm', ...(tags.length > 0 ? tags : [id])]);
  }

  // `inspect` of many at once; when one of them vanished since the listing
  // (Docker then exits non-zero), each is asked alone and the gone ones drop.
  private async inspect(kind: CrDockerKind, ids: readonly string[]): Promise<InspectEntry[]> {
    try {
      return parseInspect(await this.docker([...inspectArgs(kind), ...ids]));
    } catch (error) {
      if (ids.length === 1) {
        if (isGone(error)) return [];
        throw error;
      }
      const each = await Promise.all(ids.map((id) => this.inspect(kind, [id])));
      return each.flat();
    }
  }

  private async docker(args: readonly string[], timeoutMs = this.timeoutMs): Promise<string> {
    try {
      const { stdout } = await observeProcessPromise('docker.objects', () =>
        execFileAsync(this.binary, [...args], {
          timeout: timeoutMs,
          maxBuffer: MAX_BUFFER,
        }),
      );
      return stdout;
    } catch (error) {
      const e = error as { stderr?: string; stdout?: string; message?: string };
      throw new DockerCliError(args, e.stderr ?? e.message ?? '', e.stdout ?? '');
    }
  }
}

function isGone(error: unknown): boolean {
  return error instanceof DockerCliError && GONE_RE.test(error.stderr);
}
