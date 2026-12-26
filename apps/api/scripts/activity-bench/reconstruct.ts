import { constants, promises as disk } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  historicalImage,
  recoveredDocument,
} from '../../src/run-insights/core/activity-replay/historical-image.js';
import { refSchema } from '../../src/run-insights/core/activity-replay/manifest.js';
import { workspaceSelection } from '../../src/run-insights/core/activity-replay/preparation.js';
import { safeFacts } from '../../src/run-insights/core/domain/safe-facts.js';
import { privateDir } from '../../src/run-insights/infrastructure/bench/activity-replay/private-dir.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import {
  archive,
  captureWorkspaceFromPack,
  restoreWorkspace,
} from '../../src/shared/infrastructure/git/workspace.js';
import { type Saved, selectionFor } from './prepare.js';

const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const receipt = z.strictObject({
  format: z.literal('offline-image@1'),
  case: refSchema,
  caseDigest: checksum,
  inputDigest: checksum,
  git: z.record(z.string(), z.unknown()),
});
const offline = z.object({
  format: z.literal('offline-activity-input@1'),
  live: z.literal(false),
  documents: z.array(recoveredDocument),
  selection: z.object({ record: z.uuid(), attempt: z.int().positive(), head: z.string() }),
  records: z.array(z.object({ id: z.uuid() })),
  gaps: z.array(z.string()),
});
const write = { flag: 'wx', mode: 0o600 } as const;

async function read(fs: typeof disk, dir: string, name: string) {
  const file = await fs.open(
    path.join(dir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw new Error('Expected a private reconstruction file');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function load(fs: typeof disk, dir: string, id: string) {
  await privateDir(dir, false);
  const metadata = await read(fs, dir, 'manifest.json');
  if (sha256(metadata) !== id) throw new Error('Reconstruction manifest checksum mismatch');
  const meta = receipt.parse(JSON.parse(metadata.toString()));
  const input = await read(fs, dir, 'input.json');
  if (sha256(input) !== meta.inputDigest) throw new Error('Reconstruction input checksum mismatch');
  const facts = offline.parse(JSON.parse(input.toString()));
  const pack = await read(fs, dir, 'objects.pack');
  const git = archive.parse({ ...meta.git, pack: pack.toString('base64') });
  if (
    sha256(pack) !== git.digest ||
    git.head !== facts.selection.head ||
    facts.records.some((r) => r.id === facts.selection.record)
  )
    throw new Error('Inconsistent historical image');
  return {
    metadata,
    input,
    git,
    facts,
    summary: {
      image: id,
      case: meta.case,
      ...facts.selection,
      tree: git.tree,
      bytes: metadata.length + pack.length + input.length,
      records: facts.records.length,
      documents: facts.documents.length,
      gaps: facts.gaps,
      live: false,
    },
  };
}

async function unpack(fs: typeof disk, image: Awaited<ReturnType<typeof load>>, output: string) {
  const { metadata, input, git, facts } = image;
  await fs.writeFile(path.join(output, 'manifest.json'), metadata, write);
  await fs.writeFile(path.join(output, 'input.json'), input, write);
  for (const d of facts.documents) {
    const file = path.join(output, 'documents', d.file);
    await fs.mkdir(path.dirname(file), { mode: 0o700, recursive: true });
    await fs.writeFile(file, d.content, write);
    if (sha256(await fs.readFile(file)) !== sha256(d.content))
      throw new Error('Reconstructed document changed');
  }
  await restoreWorkspace(git, path.join(output, 'git'));
}

async function entries(root: string, create: boolean) {
  await privateDir(root, false);
  const dir = path.join(root, 'reconstructions');
  await privateDir(dir, create);
  return dir;
}

export async function reconstruct(
  root: string,
  saved: Saved,
  record: string,
  attempt: number,
  fs: typeof disk = disk,
) {
  const { source, manifest, row, gaps } = selectionFor(saved, record, attempt);
  const facts = historicalImage(source, row, [...gaps]);
  const input = canonicalJson(safeFacts(facts));
  if (input !== canonicalJson(facts)) throw new Error('Sensitive reconstruction fields');
  const { pack, ...git } = await captureWorkspaceFromPack(
    saved.pack,
    workspaceSelection(source, row),
  );
  const metadata = canonicalJson(
    receipt.parse({
      format: 'offline-image@1',
      case: manifest.ref,
      caseDigest: sha256(canonicalJson(manifest)),
      inputDigest: sha256(input),
      git,
    }),
  );
  const id = sha256(metadata);
  const dir = await entries(root, true);
  const pending = await fs.mkdtemp(path.join(dir, '.pending-'));
  const final = path.join(dir, id);
  try {
    await fs.writeFile(path.join(pending, 'objects.pack'), Buffer.from(pack, 'base64'), write);
    await fs.writeFile(path.join(pending, 'input.json'), input, write);
    await fs.writeFile(path.join(pending, 'manifest.json'), metadata, write);
    const image = await load(fs, pending, id);
    const trial = await fs.mkdtemp(path.join(pending, '.verify-'));
    try {
      await unpack(fs, image, trial);
    } finally {
      await fs.rm(trial, { recursive: true, force: true });
    }
    try {
      await fs.rename(pending, final);
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOTEMPTY' || error.code === 'EEXIST')
        )
      )
        throw error;
      const existing = await load(fs, final, id);
      return existing.summary;
    }
    return image.summary;
  } finally {
    await fs.rm(pending, { recursive: true, force: true });
  }
}

export async function restoreImage(root: string, id: string, fs: typeof disk = disk) {
  const dir = await entries(root, false);
  const image = await load(fs, path.join(dir, checksum.parse(id)), id);
  const restored = path.join(root, 'restored');
  await privateDir(restored);
  const output = await fs.mkdtemp(path.join(restored, 'offline-'));
  try {
    await unpack(fs, image, output);
    return { ...image.summary, output };
  } catch (error) {
    await fs.rm(output, { recursive: true, force: true });
    throw error;
  }
}
