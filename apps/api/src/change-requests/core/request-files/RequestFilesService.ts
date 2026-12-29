import {
  CR_TERMINAL_STATUSES,
  type CrStatus,
  type CrView,
  type CrViewFile,
} from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type RecordedActor } from '../../../shared/core/domain/actor.js';
import {
  type AttachmentOwner,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { getWorkItemChangeRequests } from '../../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { writeThroughStore } from '../cr-store-facts/write.js';
import { crDocsDirRel, REQUIREMENTS_MD, requirementsPathRel } from '../deliverables/layout.js';
import { serialisedByWorktree } from '../deliverables/produce.js';
import { CrProjectionUnavailableError } from '../pipeline/read-cr-state-view.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrDocumentRetention } from '../ports/CrDocumentRetention.port.js';
import { getCrFolderExport } from '../ports/CrFolderExport.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import {
  type ChangeRequestFolder,
  type FilesRefreshed,
  NoRequestFilesError,
  type RequestFiles,
  type RunningWithoutFiles,
} from '../ports/RequestFiles.port.js';
import { getWorkspace } from '../ports/Workspace.port.js';
import { statusOf } from '../state/status.js';
import { validatedCrProjection } from '../state/validated-projection.js';
import { renderFiles, withFiles } from './section.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

type Decided = Pick<CrView, 'files'>;

const requirementsIn = (cr: ChangeRequestFolder): string =>
  requirementsPathRel(cr.crNumber, cr.slug);

export class RequestFilesService implements RequestFiles {
  async recordAtStart(changeRequestId: string, by: RecordedActor): Promise<void> {
    const read = await getCrStore().read(changeRequestId);
    if (read === null) return;
    const started = (read.view.runs ?? []).length > 0;
    if (started && read.view.files !== undefined) return;
    const item = await workItemFilesOf(changeRequestId);
    if (item === null) return;
    await this.record(changeRequestId, item, read.view, by);
  }

  async refresh(changeRequestId: string, by: RecordedActor): Promise<FilesRefreshed> {
    const standing = await standingOf(changeRequestId);
    if (standing === 'unreadable') throw new CrProjectionUnavailableError(changeRequestId);
    if (standing === 'ended') {
      throw new NoRequestFilesError('ENDED', 'It has ended: no step is left to read its files.');
    }
    if (standing === 'not_started') {
      throw new NoRequestFilesError(
        'NOT_STARTED',
        'It has not started: its start takes the request’s files as they are then.',
      );
    }
    const item = await workItemFilesOf(changeRequestId);
    if (item === null) {
      throw new NoRequestFilesError(
        'NO_WORK_ITEM',
        'It belongs to no request, so it has no files.',
      );
    }
    const read = await getCrStore().read(changeRequestId);
    const before = read?.view.files?.files ?? [];
    if (read !== null) await this.record(changeRequestId, item, read.view, by);
    return {
      files: item.files.map(({ id, filename }) => ({ id, filename })),
      added: namesNotIn(item.files, before),
      removed: namesNotIn(before, item.files),
    };
  }

  async place(cr: ChangeRequestFolder): Promise<void> {
    const worktreePath = cr.worktreePath;
    if (worktreePath === null) return;
    const recorded = await recordedFiles(cr.id);
    if (recorded === null) return;
    const crDocsDir = crDocsDirRel(cr.crNumber, cr.slug);
    const path = requirementsIn(cr);
    const onDisk = await getWorkspace().open({ worktreePath, crDocsDir }).read(REQUIREMENTS_MD);
    const kept = await getProducedDocumentRepository().latest(cr.id, path);
    const before = onDisk ?? kept?.content ?? null;
    if (before !== null) {
      const content = withFiles(before, renderFiles(crDocsDir, recorded));
      if (content !== before) {
        await getCrDocumentRetention().write({
          changeRequestId: cr.id,
          activityRecordId: null,
          worktreePath,
          path,
          content,
        });
      }
    }
    await serialisedByWorktree(worktreePath, () =>
      getCrFolderExport().writeFiles({ changeRequestId: cr.id, worktreePath, crDocsDir }),
    );
  }

  async release(changeRequestId: string): Promise<void> {
    await getAttachments().unlink(ownerOf(changeRequestId));
  }

  async lacking(
    workItemId: string,
    fileIds: readonly string[],
    viewer: Viewer,
  ): Promise<RunningWithoutFiles[]> {
    if (fileIds.length === 0) return [];
    const links = await getWorkItemChangeRequests().ofWorkItem(workItemId, viewer);
    const found = await Promise.all(
      links.map(async ({ changeRequestId }) => {
        if ((await standingOf(changeRequestId)) !== 'running') return null;
        const recorded = await recordedFiles(changeRequestId);
        const held = new Set(recorded?.map((file) => file.id));
        const missing = fileIds.filter((id) => !held.has(id));
        const cr = await getChangeRequestService().findById(changeRequestId);
        return missing.length === 0 || cr === null
          ? null
          : { changeRequestId, number: cr.crNumber, fileIds: missing };
      }),
    );
    return found.filter((one) => one !== null);
  }

  private async record(
    changeRequestId: string,
    item: { readonly customerId: string; readonly files: CrViewFile[] },
    view: Decided,
    by: RecordedActor,
  ): Promise<void> {
    const before = view.files?.files ?? [];
    if (item.files.length === 0 && view.files === undefined) return;
    if (view.files !== undefined && sameSet(item.files, before)) return;
    const owner = ownerOf(changeRequestId);
    const gone = before.filter((file) => !item.files.some((now) => now.id === file.id));
    if (gone.length > 0) {
      await getAttachments().unlink(
        owner,
        gone.map((file) => file.id),
      );
    }
    await getAttachments().link(
      item.customerId,
      owner,
      item.files.map((file) => file.id),
    );
    const files = { files: item.files, by: actorId(by), at: new Date().toISOString() };
    await writeThroughStore(getCrStore(), changeRequestId, () => ({
      change: { kind: 'filesRecorded', files },
      opId: `files:${changeRequestId}`,
    }));
    getLogger().info(
      { changeRequestId, files: item.files.length, removed: gone.length },
      'request_files.recorded',
    );
  }
}

const ENDED: ReadonlySet<CrStatus> = new Set(CR_TERMINAL_STATUSES);

const ownerOf = (changeRequestId: string): AttachmentOwner => ({
  kind: 'change_request',
  id: changeRequestId,
});

const sameSet = (a: readonly CrViewFile[], b: readonly CrViewFile[]): boolean =>
  a.map((file) => file.id).join(',') === b.map((file) => file.id).join(',');

function namesNotIn(files: readonly CrViewFile[], others: readonly CrViewFile[]): string[] {
  const held = new Set(others.map((file) => file.id));
  return files.filter((file) => !held.has(file.id)).map((file) => file.filename);
}

export async function recordedFiles(changeRequestId: string): Promise<CrViewFile[] | null> {
  const read = await getCrStore().read(changeRequestId);
  return read?.view.files?.files ?? null;
}

async function standingOf(
  changeRequestId: string,
): Promise<'unreadable' | 'not_started' | 'running' | 'ended'> {
  const projection = await getCrStateReader().read(changeRequestId);
  if (projection === null) return 'unreadable';
  if (ENDED.has(statusOf(validatedCrProjection(changeRequestId, projection)))) return 'ended';
  const read = await getCrStore().read(changeRequestId);
  return (read?.view.currentRunId ?? null) === null ? 'not_started' : 'running';
}

async function workItemFilesOf(
  changeRequestId: string,
): Promise<{ customerId: string; files: CrViewFile[] } | null> {
  const items = await getWorkItemChangeRequests().workItemsOf([changeRequestId], ROGO);
  const linked = items.get(changeRequestId);
  if (linked === undefined) return null;
  const item = await getWorkItemReader().get(linked.customerId, linked.id, ROGO);
  if (item === null) return null;
  const files = item.attachments.map(({ id, filename, contentType, bytes, sha256 }) => ({
    id,
    filename,
    contentType,
    bytes,
    sha256,
  }));
  return { customerId: linked.customerId, files };
}
