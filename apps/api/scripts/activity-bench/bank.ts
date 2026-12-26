import { promises as disk } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  manifest,
  nameSchema,
  objects,
  refSchema,
  type Source,
  sourceSchema,
} from '../../src/run-insights/core/activity-replay/manifest.js';
import { safeFacts } from '../../src/run-insights/core/domain/safe-facts.js';
import { privateDir } from '../../src/run-insights/infrastructure/bench/activity-replay/private-dir.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import { verifyPack } from '../../src/shared/infrastructure/git/workspace.js';

type Kind = 'case' | 'scenario' | 'plan' | 'run';
async function read(dir: string, file: string) {
  const target = path.join(dir, file);
  const stat = await disk.lstat(target);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0)
    throw new Error('Unsafe bank file');
  return disk.readFile(target);
}
export class Bank {
  constructor(readonly root: string) {}
  async list(kind: Kind) {
    await privateDir(this.root);
    const entries = await disk.readdir(this.root, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && e.name.startsWith(`${kind}-`))
      .map((e) => e.name.slice(kind.length + 1))
      .filter((ref) => refSchema.safeParse(ref).success)
      .toSorted((a, b) => a.localeCompare(b));
  }
  private async publish(
    kind: Kind,
    name: string,
    build: (ref: string) => Record<string, Buffer>,
    version?: number,
  ) {
    nameSchema.parse(name);
    const existing = await this.list(kind);
    const versions = existing
      .filter((r) => r.startsWith(`${name}@`))
      .map((r) => Number(r.split('@')[1]));
    const ref = refSchema.parse(`${name}@${String(version ?? Math.max(0, ...versions) + 1)}`);
    const target = path.join(this.root, `${kind}-${ref}`);
    const temp = await disk.mkdtemp(path.join(this.root, '.pending-'));
    try {
      const files = build(ref);
      const ledger = new Map<string, string>();
      for (const [file, data] of Object.entries(files)) {
        if (!/^[a-z]+\.(?:json|pack)$/.test(file)) throw new Error('Invalid filename');
        await disk.writeFile(path.join(temp, file), data, { flag: 'wx', mode: 0o600 });
        ledger.set(file, sha256(data));
        if (sha256(await read(temp, file)) !== ledger.get(file))
          throw new Error('Incomplete write');
      }
      await disk.writeFile(
        path.join(temp, 'checksums'),
        canonicalJson(Object.fromEntries(ledger)),
        {
          mode: 0o600,
          flag: 'wx',
        },
      );
      await disk.rename(temp, target);
      return {
        ref,
        bytes: Object.values(files).reduce((n, b) => n + b.length, 0),
        free: await this.free(),
      };
    } finally {
      await disk.rm(temp, { recursive: true, force: true });
    }
  }
  async free() {
    const space = await disk.statfs(this.root);
    return space.bavail * space.bsize;
  }
  private async load(kind: Kind, ref: string) {
    const dir = path.join(this.root, `${kind}-${refSchema.parse(ref)}`);
    const refs = await this.list(kind);
    if (!refs.includes(ref)) throw new Error('Unknown bank version');
    await privateDir(dir);
    const checksums = await read(dir, 'checksums');
    const ledger = z.record(z.string(), z.string()).parse(JSON.parse(checksums.toString()));
    const file = async (key: string) => {
      const data = await read(dir, key);
      if (sha256(data) !== new Map(Object.entries(ledger)).get(key))
        throw new Error(`Checksum mismatch in ${key}`);
      return data;
    };
    const buffer = await file('value.json');
    const value: unknown = JSON.parse(buffer.toString());
    return { value, file };
  }
  save(kind: Exclude<Kind, 'case'>, name: string, value: unknown, version?: number) {
    return this.publish(
      kind,
      name,
      (ref) => ({
        'value.json': Buffer.from(canonicalJson({ ref, kind, format: 1, value: safeFacts(value) })),
      }),
      version,
    );
  }
  async get(kind: Exclude<Kind, 'case'>, ref: string) {
    const entry = await this.load(kind, ref);
    return z
      .object({
        kind: z.literal(kind),
        format: z.literal(1),
        ref: z.literal(ref),
        value: z.unknown(),
      })
      .parse(entry.value).value;
  }
  async capture(instance: string, name: string, raw: Source, pack: Buffer, version?: number) {
    const source = sourceSchema.parse(safeFacts(raw));
    const missing = await verifyPack(pack, objects(source));
    return this.publish(
      'case',
      name,
      (ref) => ({
        'value.json': Buffer.from(canonicalJson(manifest(instance, ref, source, missing))),
        'source.json': Buffer.from(canonicalJson(source)),
        'objects.pack': pack,
      }),
      version,
    );
  }
  async open(ref: string) {
    const { value, file } = await this.load('case', ref);
    const raw = await file('source.json');
    const source = sourceSchema.parse(JSON.parse(raw.toString()));
    const pack = await file('objects.pack');
    const missing = await verifyPack(pack, objects(source));
    const expected = manifest(
      z.object({ instance: z.string() }).parse(value).instance,
      ref,
      source,
      missing,
    );
    if (canonicalJson(value) !== canonicalJson(expected))
      throw new Error('Inconsistent case manifest');
    return { source, pack, manifest: expected };
  }
}
