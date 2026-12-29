// The IntakeCheckouts port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): every repository of a work item checked out read-only at a pinned
// commit, side by side under one root that holds nothing else. Run against
// the fake (IntakeCheckouts.fake.spec.ts) and against ReadOnlyCheckouts over
// real git in temp dirs (test/integration/intake-checkouts.int.spec.ts), both
// in `pnpm check`.
//
// Intake ids are fresh per case; after each case everything is swept.

import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { IntakeCheckouts } from '../../src/change-requests/core/cr-intake/ports/IntakeCheckouts.port.js';

export interface IntakeCheckoutsContractHarness {
  port: IntakeCheckouts;
  // A repository whose default branch has one commit, with `README.md` and
  // `src/` at its top; its id.
  addRepository(name: string): Promise<string>;
  // A commit adding `file` at the top lands on the default branch; its sha.
  land(repositoryId: string, file: string): Promise<string>;
  // What is checked out at `dir`: its commit and the names at its top, `.git`
  // aside; null when nothing is.
  checkoutAt(dir: string): Promise<{ sha: string; files: string[] } | null>;
  // Whether anything at or under `dir` can be written: a file changed, or a
  // file made in a folder.
  writable(dir: string): Promise<boolean>;
  // The names directly under `dir`, sorted; empty when there is no such folder.
  entries(dir: string): Promise<string[]>;
  teardown?(): Promise<void>;
}

const sorted = (names: readonly string[]): string[] => names.toSorted((a, b) => a.localeCompare(b));

export function describeIntakeCheckoutsContract(
  name: string,
  setup: () => Promise<IntakeCheckoutsContractHarness>,
): void {
  describe(`IntakeCheckouts contract — ${name}`, () => {
    let h: IntakeCheckoutsContractHarness;

    beforeAll(async () => {
      h = await setup();
    });
    afterEach(async () => {
      await h.port.sweep([]);
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('pins each repository at its default branch head', async () => {
      const api = await h.addRepository('api');
      const web = await h.addRepository('web');
      const head = await h.land(web, 'CHANGELOG.md');

      const pins = await h.port.pin([{ repositoryId: api }, { repositoryId: web }]);

      expect(pins).toHaveLength(2);
      expect(pins[1]).toEqual({ repositoryId: web, sha: head });
      expect(pins[0]?.repositoryId).toBe(api);
      expect(pins[0]?.sha).toMatch(/^[0-9a-f]{40}$/);
    });

    it('checks each repository out at its pin, its files there and none of it writable', async () => {
      const api = await h.addRepository('api');
      const pins = await h.port.pin([{ repositoryId: api }]);
      await h.land(api, 'LATER.md');

      const prepared = await h.port.prepare(randomUUID(), pins);

      const [dir] = prepared.dirs;
      expect(dir).toMatchObject({ repositoryId: api, name: 'api' });
      expect(path.dirname(dir?.path ?? '')).toBe(prepared.root);
      const checkout = await h.checkoutAt(dir?.path ?? '');
      expect(checkout?.sha).toBe(pins[0]?.sha);
      expect(checkout?.files).toEqual(['README.md', 'src']);
      expect(await h.writable(dir?.path ?? '')).toBe(false);
      expect(await h.writable(prepared.root)).toBe(false);
    });

    it('puts two repositories side by side under the root, and nothing else', async () => {
      const api = await h.addRepository('api');
      const web = await h.addRepository('web');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: web }, { repositoryId: api }]);

      const prepared = await h.port.prepare(intakeId, pins);

      expect(prepared.dirs.map((d) => [d.repositoryId, d.name])).toEqual([
        [web, 'web'],
        [api, 'api'],
      ]);
      expect(await h.entries(prepared.root)).toEqual(['api', 'web']);
      expect(path.basename(prepared.root)).toBe(intakeId);
      for (const dir of prepared.dirs) {
        const pin = pins.find((p) => p.repositoryId === dir.repositoryId);
        expect((await h.checkoutAt(dir.path))?.sha).toBe(pin?.sha);
      }
    });

    it('gives two repositories that share a name a folder each', async () => {
      const one = await h.addRepository('api');
      const two = await h.addRepository('api');
      const pins = await h.port.pin([{ repositoryId: one }, { repositoryId: two }]);

      const prepared = await h.port.prepare(randomUUID(), pins);

      const names = prepared.dirs.map((d) => d.name);
      expect(new Set(names).size).toBe(2);
      expect(await h.entries(prepared.root)).toEqual(sorted(names));
    });

    it('prepares again as it was: the same folders, at the same commits', async () => {
      const api = await h.addRepository('api');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: api }]);
      const first = await h.port.prepare(intakeId, pins);

      const again = await h.port.prepare(intakeId, pins);

      expect(again).toEqual(first);
      expect((await h.checkoutAt(again.dirs[0]?.path ?? ''))?.sha).toBe(pins[0]?.sha);
    });

    it('prepares again after a release at the pinned commits, not the moved head', async () => {
      const api = await h.addRepository('api');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: api }]);
      const first = await h.port.prepare(intakeId, pins);
      await h.port.release(intakeId);
      await h.land(api, 'LATER.md');

      const again = await h.port.prepare(intakeId, pins);

      expect(again).toEqual(first);
      const checkout = await h.checkoutAt(again.dirs[0]?.path ?? '');
      expect(checkout?.sha).toBe(pins[0]?.sha);
      expect(checkout?.files).not.toContain('LATER.md');
      expect(await h.writable(again.dirs[0]?.path ?? '')).toBe(false);
    });

    it('removes the folder of a repository no longer given', async () => {
      const api = await h.addRepository('api');
      const web = await h.addRepository('web');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: api }, { repositoryId: web }]);
      await h.port.prepare(intakeId, pins);

      const prepared = await h.port.prepare(
        intakeId,
        pins.filter((p) => p.repositoryId === api),
      );

      expect(await h.entries(prepared.root)).toEqual(['api']);
      expect(await h.checkoutAt(path.join(prepared.root, 'web'))).toBeNull();
    });

    it('says how far each base moved since its pin', async () => {
      const api = await h.addRepository('api');
      const web = await h.addRepository('web');
      const pins = await h.port.pin([{ repositoryId: api }, { repositoryId: web }]);

      expect(await h.port.behind(pins)).toEqual([
        { repositoryId: api, commits: 0 },
        { repositoryId: web, commits: 0 },
      ]);

      await h.land(web, 'ONE.md');
      await h.land(web, 'TWO.md');

      expect(await h.port.behind(pins)).toEqual([
        { repositoryId: api, commits: 0 },
        { repositoryId: web, commits: 2 },
      ]);
    });

    // The work item's attached files (_plans/target-chat-and-attachments.md, 2.5).
    it('writes the attached files under _attachments beside the code, none of it writable', async () => {
      const api = await h.addRepository('api');
      const pins = await h.port.pin([{ repositoryId: api }]);
      const files = [
        { name: 'aaaaaaaa-shot.png', content: Buffer.from('png') },
        { name: 'bbbbbbbb-run.log', content: Buffer.from('log') },
      ];
      const prepared = await h.port.prepare(randomUUID(), pins, files);

      const folder = path.join(prepared.root, '_attachments');
      expect(prepared.files).toEqual(files.map((f) => path.join(folder, f.name)));
      expect(await h.entries(prepared.root)).toEqual(['_attachments', 'api']);
      expect(await h.entries(folder)).toEqual(['aaaaaaaa-shot.png', 'bbbbbbbb-run.log']);
      expect(await h.writable(folder)).toBe(false);
    });

    it('makes the files again when given, keeps them when not, and none for none', async () => {
      const api = await h.addRepository('api');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: api }]);
      const one = { name: 'aaaaaaaa-shot.png', content: Buffer.from('png') };
      const prepared = await h.port.prepare(intakeId, pins, [one]);
      const folder = path.join(prepared.root, '_attachments');

      const two = { name: 'cccccccc-next.png', content: Buffer.from('png') };
      await h.port.prepare(intakeId, pins, [one, two]);
      expect(await h.entries(folder)).toEqual(['aaaaaaaa-shot.png', 'cccccccc-next.png']);

      // Not given — the submit gate's prepare — they stay.
      const kept = await h.port.prepare(intakeId, pins);
      expect(kept.files).toEqual([
        path.join(folder, 'aaaaaaaa-shot.png'),
        path.join(folder, 'cccccccc-next.png'),
      ]);
      expect(await h.entries(folder)).toEqual(['aaaaaaaa-shot.png', 'cccccccc-next.png']);

      const none = await h.port.prepare(intakeId, pins, []);
      expect(none.files).toEqual([]);
      expect(await h.entries(prepared.root)).toEqual(['api']);
    });

    it('writes an unpacked zip as a folder, and makes it again', async () => {
      const api = await h.addRepository('api');
      const pins = await h.port.pin([{ repositoryId: api }]);
      const app = {
        name: 'dddddddd-app',
        content: [
          { path: 'index.html', content: Buffer.from('<p>') },
          { path: 'src/deep/page.js', content: Buffer.from('1') },
        ],
      };
      const intakeId = randomUUID();
      const prepared = await h.port.prepare(intakeId, pins, [app]);
      const folder = path.join(prepared.root, '_attachments', 'dddddddd-app');
      expect(prepared.files).toEqual([folder]);
      expect(await h.entries(folder)).toEqual(['index.html', 'src']);
      expect(await h.writable(folder)).toBe(false);
      await h.port.prepare(intakeId, pins, [app]);
      expect(await h.entries(folder)).toEqual(['index.html', 'src']);
      await h.port.release(intakeId);
      expect(await h.entries(prepared.root)).toEqual([]);
    });

    it('refuses a file name that is not a plain name', async () => {
      const api = await h.addRepository('api');
      const pins = await h.port.pin([{ repositoryId: api }]);
      for (const name of ['../escape', '.hidden', 'a/b']) {
        await expect(
          h.port.prepare(randomUUID(), pins, [{ name, content: Buffer.from('x') }]),
        ).rejects.toThrow();
      }
    });

    it('release removes the root and every checkout under it', async () => {
      const api = await h.addRepository('api');
      const web = await h.addRepository('web');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: api }, { repositoryId: web }]);
      const prepared = await h.port.prepare(intakeId, pins, [
        { name: 'aaaaaaaa-shot.png', content: Buffer.from('png') },
      ]);

      await h.port.release(intakeId);

      expect(await h.entries(prepared.root)).toEqual([]);
      expect(await h.entries(path.join(prepared.root, '_attachments'))).toEqual([]);
      expect(await h.entries(path.dirname(prepared.root))).not.toContain(intakeId);
      for (const dir of prepared.dirs) expect(await h.checkoutAt(dir.path)).toBeNull();
      // Nothing prepared: nothing to do.
      await h.port.release(intakeId);
    });

    it('sweep keeps the open intakes and removes the rest', async () => {
      const api = await h.addRepository('api');
      const pins = await h.port.pin([{ repositoryId: api }]);
      const open = randomUUID();
      const closedOne = randomUUID();
      const closedTwo = randomUUID();
      const kept = await h.port.prepare(open, pins);
      await h.port.prepare(closedOne, pins);
      await h.port.prepare(closedTwo, pins);

      const swept = await h.port.sweep([open, randomUUID()]);

      expect(sorted(swept)).toEqual(sorted([closedOne, closedTwo]));
      expect(await h.entries(path.dirname(kept.root))).toEqual([open]);
      expect((await h.checkoutAt(kept.dirs[0]?.path ?? ''))?.sha).toBe(pins[0]?.sha);
    });

    it('never puts a folder outside the root, whatever the names', async () => {
      const up = await h.addRepository('../../escape');
      const nested = await h.addRepository('acme/api');
      const intakeId = randomUUID();
      const pins = await h.port.pin([{ repositoryId: up }, { repositoryId: nested }]);

      const prepared = await h.port.prepare(intakeId, pins);

      for (const dir of prepared.dirs) {
        expect(path.dirname(dir.path)).toBe(prepared.root);
        expect(dir.name).not.toMatch(/\/|^\.\.?$/);
      }
      expect(await h.entries(prepared.root)).toEqual(sorted(prepared.dirs.map((d) => d.name)));
      expect(await h.entries(path.dirname(prepared.root))).toEqual([intakeId]);

      const dots = await h.addRepository('..');
      const [dotsPin] = await h.port.pin([{ repositoryId: dots }]);
      await expect(h.port.prepare(randomUUID(), dotsPin ? [dotsPin] : [])).rejects.toThrow();
      await expect(h.port.prepare('../outside', pins)).rejects.toThrow();
      await expect(h.port.prepare('a/b', pins)).rejects.toThrow();
      await expect(h.port.release('..')).rejects.toThrow();
      expect(await h.entries(path.dirname(prepared.root))).toEqual([intakeId]);
    });
  });
}
