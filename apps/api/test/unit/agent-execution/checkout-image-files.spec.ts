import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONVERSATION_IMAGE_MAX_BYTES } from '../../../src/agent-execution/core/ports/ConversationImageFiles.port.js';
import { CheckoutImageFiles } from '../../../src/agent-execution/infrastructure/data/disk/CheckoutImageFiles.js';

describe('CheckoutImageFiles', () => {
  const mine = randomUUID();
  const other = randomUUID();
  let base: string;
  let files: CheckoutImageFiles;

  beforeAll(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'checkout-images-'));
    files = new CheckoutImageFiles(base);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await mkdir(path.join(base, mine, 'web', 'docs'), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await mkdir(path.join(base, other, 'web'), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await writeFile(path.join(base, mine, 'web', 'docs', 'orders.png'), 'orders');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await writeFile(path.join(base, mine, 'web', 'empty.png'), '');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await writeFile(
      path.join(base, mine, 'web', 'huge.png'),
      Buffer.alloc(CONVERSATION_IMAGE_MAX_BYTES + 1),
    );
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await writeFile(path.join(base, other, 'web', 'secret.png'), 'theirs');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await writeFile(path.join(base, 'outside.png'), 'outside');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under this spec's temp folder.
    await symlink(path.join(base, other, 'web', 'secret.png'), path.join(base, mine, 'link.png'));
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('reads a file inside the conversation’s checkout, by relative or absolute path', async () => {
    expect((await files.read(mine, 'web/docs/orders.png'))?.toString()).toBe('orders');
    const absolute = path.join(base, mine, 'web', 'docs', 'orders.png');
    expect((await files.read(mine, absolute))?.toString()).toBe('orders');
  });

  it.each([
    ['a missing file', 'web/none.png'],
    ['a folder', 'web/docs'],
    ['an empty file', 'web/empty.png'],
    ['a file over the size limit', 'web/huge.png'],
    ['a path that climbs out', '../outside.png'],
    ['another conversation’s file', `../${other}/web/secret.png`],
    ['a link that leaves the checkout', 'link.png'],
    ['an empty path', ''],
  ])('answers nothing for %s', async (_name, asked) => {
    expect(await files.read(mine, asked)).toBeNull();
  });

  it('answers nothing for an absolute path outside, an unknown conversation or a bad id', async () => {
    expect(await files.read(mine, path.join(base, 'outside.png'))).toBeNull();
    expect(await files.read(mine, path.join(base, other, 'web', 'secret.png'))).toBeNull();
    expect(await files.read(randomUUID(), 'web/docs/orders.png')).toBeNull();
    expect(await files.read('..', 'outside.png')).toBeNull();
  });
});
