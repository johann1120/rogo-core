// The exporter (_plans/one-cr-store.md, 9.1): the CR folder written from the store. It reads the
// change request's outbox — one entry per revision of a CR folder document — and writes each
// entry's revision, its exact bytes as the store holds them, into the worktree. It never reads the
// worktree back: the store is the source, the folder its export, and git never holds it
// (_plans/cr-lands-as-one-commit.md 1.3).
//
//   delivery     the entries of the delivering attempt only (its step folder, its own files and the
//                documents rendered beside it), each path at its newest revision, written; the
//                caller marks them exported (`acknowledge`). A delivery no attempt owns takes only
//                its own paths' owner-less entries. Before it returns, any owner-less entry a crash
//                left unmarked is written again when it is still its path's newest revision
//                (`recover`).
//   written      a write the worktree needs at once: the revision's bytes now. An owner-less entry
//                is marked once written; an attempt's entry waits for that attempt's delivery.
//   materialize  the whole folder, cleared and written again from the store (each path's newest
//                revision, before `asOf` when given; an empty one is a removal) — where git no
//                longer restores it.
//
// The caller holds the worktree's delivery chain (`serialisedByWorktree`): one writer at a time.

import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { getGitService, type IGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  REQUEST_FILES_DIR,
  REQUEST_FILES_INNER,
  REQUEST_FILES_SET,
} from '../../core/deliverables/layout.js';
import type { CrExport } from '../../core/domain/cr-store/export.js';
import type {
  CrDeliveryExport,
  CrDeliveryExportInput,
  CrFilesInput,
  CrMaterializeInput,
  CrWrittenInput,
  ICrFolderExport,
} from '../../core/ports/CrFolderExport.port.js';
import { getCrStore, type ICrStore } from '../../core/ports/CrStore.port.js';
import {
  getProducedDocumentRepository,
  type IProducedDocumentRepository,
  type ProducedDocumentRevision,
} from '../../core/ports/ProducedDocumentRepository.port.js';
import { getWorkspace, type IWorkspace } from '../../core/ports/Workspace.port.js';
import { flattened, unpacked } from '../../core/request-files/unpack.js';

const CR_FOLDER_PATH = /^(_rogo\/change-requests\/CR-[^/]+)\/(.+)$/;

export interface CrFolderExportDeps {
  readonly store: () => Pick<ICrStore, 'outbox' | 'read'>;
  readonly documents: () => Pick<
    IProducedDocumentRepository,
    'revision' | 'latest' | 'revisionMetadata'
  >;
  readonly workspace: () => IWorkspace;
  readonly git: () => Pick<IGitService, 'writeFile'>;
  readonly now: () => Date;
}

const DEFAULT_DEPS: CrFolderExportDeps = {
  store: getCrStore,
  documents: getProducedDocumentRepository,
  workspace: getWorkspace,
  git: getGitService,
  now: () => new Date(),
};

export class CrFolderExport implements ICrFolderExport {
  private readonly deps: CrFolderExportDeps;

  constructor(deps: Partial<CrFolderExportDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  async delivery(input: CrDeliveryExportInput): Promise<CrDeliveryExport> {
    const crId = input.changeRequestId;
    const own = new Set(input.paths);
    const stepPrefix = `${input.stepDir}/`;
    const all = await this.deps
      .store()
      .outbox.exports(crId, { activityRecordId: input.activityRecordId });
    const entries = all.filter(
      (one) =>
        own.has(one.entry.path) ||
        (input.activityRecordId !== null && one.entry.path.startsWith(stepPrefix)),
    );
    const newest = new Map<string, ProducedDocumentRevision>();
    for (const one of entries) {
      const revision = await this.revisionOf(crId, one);
      const kept = newest.get(revision.path);
      if (kept === undefined || kept.sequence < revision.sequence)
        newest.set(revision.path, revision);
    }
    const paths = [...newest.keys()].toSorted((a, b) => a.localeCompare(b));
    for (const path of paths) {
      const revision = newest.get(path);
      if (revision !== undefined) await this.writeOut(input.worktreePath, revision);
    }
    await this.recover(crId, input.worktreePath);
    return {
      paths,
      entries: entries.filter((one) => one.exportedAt === null).map((one) => one.id),
    };
  }

  async materialize(input: CrMaterializeInput): Promise<readonly string[]> {
    const crId = input.changeRequestId;
    const prefix = `${input.crDocsDir}/`;
    const asOf = input.asOf?.getTime();
    const newest = new Map<string, { id: string; sequence: number }>();
    for (const one of await this.deps.documents().revisionMetadata(crId)) {
      if (!one.path.startsWith(prefix)) continue;
      if (asOf !== undefined && one.createdAt.getTime() >= asOf) continue;
      const kept = newest.get(one.path);
      if (kept === undefined || kept.sequence < one.sequence) newest.set(one.path, one);
    }
    if (input.clear !== false) {
      await this.deps
        .workspace()
        .open({ worktreePath: input.worktreePath, crDocsDir: input.crDocsDir })
        .clear();
    }
    const paths = [...newest.keys()].toSorted((a, b) => a.localeCompare(b));
    const written: string[] = [];
    for (const path of paths) {
      const id = newest.get(path)?.id;
      const revision = id === undefined ? null : await this.deps.documents().revision(crId, id);
      // An empty newest revision is a removal (an answer moved aside): nothing to write.
      if (revision !== null && revision.content !== '') {
        await this.writeOut(input.worktreePath, revision);
        written.push(path);
      }
    }
    await this.writeFiles(input);
    return written;
  }

  async writeFiles(input: CrFilesInput): Promise<void> {
    const read = await this.deps.store().read(input.changeRequestId);
    const files = read?.view.files?.files ?? [];
    const workspace = this.deps
      .workspace()
      .open({ worktreePath: input.worktreePath, crDocsDir: input.crDocsDir });
    const placed = await workspace.read(REQUEST_FILES_SET);
    const set = files.map((file) => `${file.id} ${file.sha256}`).join('\n');
    if ((placed ?? '') === set) return;
    const content = flattened(await unpacked(files));
    await workspace.replaceFolder(
      REQUEST_FILES_DIR,
      content.map((file) => ({
        path: `${REQUEST_FILES_INNER}/${file.path}`,
        content: file.content,
      })),
    );
    if (files.length > 0) await workspace.write(REQUEST_FILES_SET, set);
  }

  async acknowledge(changeRequestId: string, entries: readonly string[]): Promise<void> {
    await this.deps.store().outbox.acknowledge(changeRequestId, entries, this.deps.now());
  }

  async written(input: CrWrittenInput): Promise<void> {
    const crId = input.changeRequestId;
    const revision = await this.deps.documents().revision(crId, input.revisionId);
    if (revision === null) {
      throw new Error(`CR ${crId} holds no document revision ${input.revisionId} to export`);
    }
    await this.writeOut(input.worktreePath, revision);
    if (revision.activityRecordId !== null) return;
    const pending = await this.deps
      .store()
      .outbox.exports(crId, { activityRecordId: null, pending: true });
    await this.acknowledge(
      crId,
      pending.filter((one) => one.entry.revisionId === revision.id).map((one) => one.id),
    );
  }

  // Owner-less entries a crash left unmarked between their store write and their export: each
  // path's newest written again when the store still holds it as the path's latest, then every one
  // marked (an older one is carried by the newer).
  private async recover(crId: string, worktreePath: string): Promise<void> {
    const pending = await this.deps
      .store()
      .outbox.exports(crId, { activityRecordId: null, pending: true });
    if (pending.length === 0) return;
    const byPath = new Map<string, CrExport>();
    for (const one of pending) byPath.set(one.entry.path, one);
    for (const [path, one] of byPath) {
      const latest = await this.deps.documents().latest(crId, path);
      if (latest === null || sha256(latest.content) !== one.entry.digest) continue;
      await this.writeOut(worktreePath, await this.revisionOf(crId, one));
    }
    await this.acknowledge(
      crId,
      pending.map((one) => one.id),
    );
  }

  private async revisionOf(crId: string, one: CrExport): Promise<ProducedDocumentRevision> {
    const revision = await this.deps.documents().revision(crId, one.entry.revisionId);
    if (revision === null) {
      throw new Error(
        `CR ${crId}: outbox entry ${one.id} names revision ${one.entry.revisionId}, which the store does not hold`,
      );
    }
    return revision;
  }

  private async writeOut(worktreePath: string, revision: ProducedDocumentRevision): Promise<void> {
    const match = CR_FOLDER_PATH.exec(revision.path);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      await this.deps
        .workspace()
        .open({ worktreePath, crDocsDir: match[1] })
        .write(match[2], revision.content);
      return;
    }
    await this.deps.git().writeFile(worktreePath, revision.path, revision.content);
  }
}
