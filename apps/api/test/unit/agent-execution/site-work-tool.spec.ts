import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type SiteProjectChooser,
  siteWorkTool,
} from '../../../src/agent-execution/core/assist/site-work-tool.js';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  type IOrgDirectory,
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';

const customerId = randomUUID();
const clientId = randomUUID();
const productId = randomUUID();
const kiosk = randomUUID();
const simulator = randomUUID();
const area = (projectId: string) => ({ repositoryId: projectId, functionalAreaId: 'ui' });

beforeEach(() => {
  registerOrgDirectory({
    customer: vi.fn(() => Promise.resolve({ id: customerId, clientId })),
  } as unknown as IOrgDirectory);
});
afterEach(() => {
  resetOrgDirectory();
});

function mount(choose: SiteProjectChooser) {
  const handler = vi.fn((input: Record<string, unknown>) => Promise.resolve(input));
  const tool = siteWorkTool(
    { name: 'product_work_create', description: '', inputSchema: {}, handler },
    customerId,
    productId,
    choose,
  );
  const call = (raw: Record<string, unknown>) =>
    tool.handler(raw, {} as Parameters<SessionToolDefinition['handler']>[1]);
  return { tool, handler, call };
}

const bug = {
  opId: 'hide-compare',
  areaIds: [],
  draft: {
    kind: 'bug',
    title: 'Comparison screen still offers Compare Options',
    description: 'The button stays.',
    expected: 'It is hidden.',
  },
};

describe('the site conversation files work under the projects Rogo chooses', () => {
  it('offers the model no project fields', () => {
    const { tool } = mount(() => Promise.resolve([]));
    expect(Object.keys(tool.inputSchema)).not.toContain('projectId');
    expect(Object.keys(tool.inputSchema)).not.toContain('parts');
  });

  it('files one project as the request and its draft, with its functional areas', async () => {
    const choose = vi.fn<SiteProjectChooser>(() =>
      Promise.resolve([{ projectId: kiosk, functionalAreas: [area(kiosk)] }]),
    );
    const { call } = mount(choose);
    const sent = (await call({ ...bug, projectId: simulator })) as Record<string, unknown>;
    expect(choose).toHaveBeenCalledWith({
      kind: 'bug',
      title: bug.draft.title,
      description: bug.draft.description,
    });
    expect(sent).toMatchObject({
      productId,
      projectId: kiosk,
      draft: { customerId, clientId, projectIds: [kiosk], functionalAreas: [area(kiosk)] },
    });
    expect(sent).not.toHaveProperty('parts');
  });

  it('files one part per chosen project, the first owning the request', async () => {
    const { call } = mount(() =>
      Promise.resolve([
        { projectId: kiosk, functionalAreas: [area(kiosk)] },
        { projectId: simulator, functionalAreas: [area(simulator)] },
      ]),
    );
    const sent = (await call(bug)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      projectId: kiosk,
      draft: { projectIds: [kiosk] },
      parts: [
        { projectId: kiosk, title: bug.draft.title, functionalAreas: [area(kiosk)], after: [] },
        {
          projectId: simulator,
          title: bug.draft.title,
          functionalAreas: [area(simulator)],
          after: [],
        },
      ],
    });
  });

  it('tells the model when no project fits, filing nothing', async () => {
    const { call, handler } = mount(() => Promise.resolve([]));
    await expect(call(bug)).rejects.toThrow(/INVALID/);
    expect(handler).not.toHaveBeenCalled();
  });
});
