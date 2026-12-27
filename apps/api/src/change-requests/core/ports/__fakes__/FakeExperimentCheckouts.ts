import path from 'node:path';

import {
  assertExperimentName,
  type ExperimentCheckouts,
  type ExperimentPin,
  type ExperimentPlace,
  type WrittenFile,
} from '../ExperimentCheckouts.port.js';

interface FakeCheckout {
  readonly pinned: ReadonlyMap<string, string>;
  readonly files: Map<string, string>;
}

export class FakeExperimentCheckouts implements ExperimentCheckouts {
  readonly opened: { place: ExperimentPlace; pin: ExperimentPin }[] = [];
  readonly removed: string[] = [];
  private readonly taken: { at: string; file: string; time: number }[] = [];
  private readonly commits = new Map<string, ReadonlyMap<string, string>>();
  private readonly checkouts = new Map<string, FakeCheckout>();

  constructor(private readonly base = '/fake/data/worktrees/experiments') {}

  addCommit(pin: ExperimentPin, files: Readonly<Record<string, string>>): void {
    this.commits.set(keyOf(pin), new Map(Object.entries(files)));
  }

  fileAt(place: ExperimentPlace, file: string): string | null {
    return this.readAt(this.pathOf(place), file);
  }

  readAt(checkout: string, file: string): string | null {
    return this.checkouts.get(checkout)?.files.get(file) ?? null;
  }

  pathOf(place: ExperimentPlace): string {
    return path.join(
      this.base,
      assertExperimentName(place.owner),
      assertExperimentName(place.seat),
      assertExperimentName(place.folder),
    );
  }

  open(place: ExperimentPlace, pin: ExperimentPin): Promise<void> {
    const at = this.pathOf(place);
    const pinned = this.commits.get(keyOf(pin));
    if (pinned === undefined)
      return Promise.reject(new Error(`no commit ${pin.sha} of ${pin.repositoryId}`));
    this.opened.push({ place, pin });
    this.checkouts.set(at, { pinned, files: new Map(pinned) });
    return Promise.resolve();
  }

  write(place: ExperimentPlace, file: string, content: string): Promise<WrittenFile> {
    const checkout = this.checkoutOf(place);
    const before = checkout.pinned.get(file);
    checkout.files.set(file, content);
    return Promise.resolve(
      before === undefined
        ? { replaced: false, diff: null }
        : { replaced: true, diff: `-${before}\n+${content}` },
    );
  }

  reset(place: ExperimentPlace, file?: string): Promise<void> {
    const checkout = this.checkoutOf(place);
    if (file === undefined) {
      checkout.files.clear();
      for (const [name, content] of checkout.pinned) checkout.files.set(name, content);
      return Promise.resolve();
    }
    const before = checkout.pinned.get(file);
    if (before === undefined) checkout.files.delete(file);
    else checkout.files.set(file, before);
    return Promise.resolve();
  }

  pictures(place: ExperimentPlace, since: number): Promise<string[]> {
    const at = this.pathOf(place);
    return Promise.resolve(
      this.taken
        .filter((picture) => picture.at === at && picture.time >= since)
        .toSorted((a, b) => b.time - a.time)
        .map((picture) => path.join(at, picture.file)),
    );
  }

  folderOf(owner: string): Promise<string> {
    return Promise.resolve(path.join(this.base, assertExperimentName(owner)));
  }

  takePicture(checkout: string, file: string, time = Date.now()): void {
    this.taken.push({ at: checkout, file, time });
  }

  forgetPictures(): void {
    this.taken.length = 0;
  }

  remove(owner: string): Promise<void> {
    const root = `${path.join(this.base, assertExperimentName(owner))}${path.sep}`;
    this.removed.push(owner);
    for (const at of this.checkouts.keys()) if (at.startsWith(root)) this.checkouts.delete(at);
    return Promise.resolve();
  }

  owners(): Promise<string[]> {
    const names = [...this.checkouts.keys()].map(
      (at) => path.relative(this.base, at).split(path.sep)[0] ?? '',
    );
    return Promise.resolve([...new Set(names)].toSorted((a, b) => a.localeCompare(b)));
  }

  private checkoutOf(place: ExperimentPlace): FakeCheckout {
    const found = this.checkouts.get(this.pathOf(place));
    if (found === undefined) throw new Error(`${this.pathOf(place)} is not open`);
    return found;
  }
}

function keyOf(pin: ExperimentPin): string {
  return `${pin.repositoryId}@${pin.sha}`;
}
