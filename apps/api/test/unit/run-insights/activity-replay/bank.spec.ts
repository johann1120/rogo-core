import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Bank } from '../../../../scripts/activity-bench/bank.js';

it('publishes immutable versions, excludes secrets, refuses traversal and catches equal length changes', async () => {
  await exerciseBank(disk);
});
async function exerciseBank(fs: typeof disk) {
  const parent = await fs.realpath(tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'bench-test-'));
  try {
    const bank = new Bank(root);
    const row = { password: 'value', status: 'good' };
    const { ref } = await bank.save('scenario', 'sample', row);
    expect(await bank.get('scenario', ref)).toEqual({ password: '[redacted]', status: 'good' });
    await expect(bank.save('scenario', 'sample', row, 1)).rejects.toThrow();
    await expect(bank.get('scenario', '../sample@1')).rejects.toThrow();
    await bank.save('scenario', 'sample', row);
    expect(await bank.list('scenario')).toEqual(['sample@1', 'sample@2']);
    const file = path.join(root, 'scenario-sample@1', 'value.json');
    const value = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, value.replace('good', 'evil'));
    await expect(bank.get('scenario', ref)).rejects.toThrow('Checksum');
    await fs.unlink(file);
    await expect(bank.get('scenario', ref)).rejects.toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
