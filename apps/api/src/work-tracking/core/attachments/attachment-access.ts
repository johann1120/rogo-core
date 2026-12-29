import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type { Place } from '../../../shared/core/domain/permission.js';
import type { AttachmentAccess } from '../ports/AttachmentAccess.port.js';
import type { AttachmentOwners } from '../ports/AttachmentOwners.port.js';
import type {
  AttachmentFile,
  AttachmentOwner,
  Attachments,
  LinkedAttachmentFile,
} from '../ports/Attachments.port.js';
import { ownerArgument } from './subject-customers.js';

interface Deps {
  attachments: () => Pick<Attachments, 'getMany' | 'ofOwner' | 'ownersOf'>;
  owners: () => AttachmentOwners;
  subjects: () => { placeOf(name: string, id: string): Promise<Place | null> };
}

function readerOf(viewer: Viewer): PersonActor | undefined {
  return viewer.kind === 'person' && viewer.sub !== null
    ? { kind: 'person', sub: viewer.sub }
    : undefined;
}

export class AttachmentAccessService implements AttachmentAccess {
  constructor(private readonly deps: Deps) {}

  async readable(
    customerId: string,
    ids: readonly string[],
    viewer: Viewer,
  ): Promise<AttachmentFile[]> {
    const files = await this.deps.attachments().getMany(ids);
    const checked = await Promise.all(
      files.map(async (file) => ((await this.mayRead(customerId, file, viewer)) ? [file] : [])),
    );
    const byId = new Map(checked.flat().map((file) => [file.id, file]));
    return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
  }

  async ofOwner(
    customerId: string,
    owner: AttachmentOwner,
    viewer: Viewer,
  ): Promise<LinkedAttachmentFile[] | null> {
    if (!(await this.ownedBy(customerId, owner, viewer))) return null;
    if (!(await this.sees(viewer, customerId, ownerArgument(owner.kind), owner.id))) return null;
    const files = await this.deps.attachments().ofOwner(owner);
    return files.some((file) => file.customerId !== customerId) ? null : files;
  }

  private async mayRead(
    customerId: string,
    file: AttachmentFile,
    viewer: Viewer,
  ): Promise<boolean> {
    if (file.customerId !== customerId) return false;
    const owners = await this.deps.attachments().ownersOf(file.id);
    const owned = await Promise.all(owners.map((owner) => this.ownedBy(customerId, owner, viewer)));
    return !owned.includes(false) && (await this.sees(viewer, customerId, 'fileId', file.id));
  }

  private async ownedBy(
    customerId: string,
    owner: AttachmentOwner,
    viewer: Viewer,
  ): Promise<boolean> {
    return (await this.deps.owners().customerOf(owner, readerOf(viewer))) === customerId;
  }

  private async sees(
    viewer: Viewer,
    customerId: string,
    argument: string,
    id: string,
  ): Promise<boolean> {
    const place = await this.deps.subjects().placeOf(argument, id);
    return place?.customerId === customerId && (await viewer.can('work.view', place));
  }
}
