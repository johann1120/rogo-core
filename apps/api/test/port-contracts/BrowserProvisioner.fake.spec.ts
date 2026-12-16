import { FakeBrowserProvisioner } from '../../src/change-requests/core/ports/__fakes__/FakeBrowserProvisioner.js';
import { browserProvisionerContract } from './BrowserProvisioner.contract.js';

browserProvisionerContract('FakeBrowserProvisioner', () => {
  const provisioner = new FakeBrowserProvisioner('/fake/browsers').install('1200');
  let n = 0;
  return Promise.resolve({
    provisioner,
    root: '/fake/browsers',
    revision: '1200',
    worktree: (kind) => {
      const worktree = `/fake/worktree-${++n}`;
      const playwright = `${worktree}/node_modules/@playwright/test`;
      if (kind === 'present') provisioner.set(worktree, { playwright, revision: '1200' });
      if (kind === 'absent') {
        provisioner.installed.delete('1200');
        provisioner.set(worktree, { playwright, revision: '1200' });
      }
      if (kind === 'unreadable') provisioner.set(worktree, { playwright, revision: null });
      return Promise.resolve(worktree);
    },
  });
});
