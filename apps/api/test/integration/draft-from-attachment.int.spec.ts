// New request's draft from an attached file (intake detailed design Phase 5;
// _plans/target-chat-and-attachments.md, 2.4), end to end over the fakes: the file is an
// attachment already stored, `POST /api/intake/draft-from-attachment` drafts from a text file
// only when asked, says why for one it cannot read, never loses the file to a failed draft, and
// finds no file of another customer. What `POST /api/intake/artifact` did, over attachments.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  registerHeadlessRunnerOverride,
  resetHeadlessRunners,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';

import { assignAskAgent } from '../_helpers/ask-agent.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');

let h: TestHarness;

beforeEach(() => {
  h = buildTestApp();
  assignAskAgent(h.store);
});

afterEach(() => {
  resetHeadlessRunners();
  resetAllPorts();
});

async function stored(filename: string, contentType: string, content: Buffer): Promise<string> {
  const file = await getAttachments().upload(person('ada@example.com'), {
    customerId: TEST_IDS.customerId,
    filename,
    contentType,
    content,
  });
  return file.id;
}

const draftFrom = (attachmentId: string, draft = true, customerId: string = TEST_IDS.customerId) =>
  request(h.app)
    .post('/api/intake/draft-from-attachment')
    .set(PERSON)
    .send({ customerId, attachmentId, draft });

describe('POST /api/intake/draft-from-attachment', () => {
  it('drafts a request from a text file', async () => {
    registerHeadlessRunnerOverride({
      run: () =>
        Promise.resolve({ ...noRun(), finalText: '  Export crashes on an order with no id.  ' }),
    });
    const id = await stored('error.log', 'text/plain', Buffer.from('TypeError at export.ts:44'));
    const res = await draftFrom(id);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      attachmentId: id,
      filename: 'error.log',
      request: 'Export crashes on an order with no id.',
    });
  });

  it('keeps the file and says so when the draft cannot be made', async () => {
    registerHeadlessRunnerOverride({
      run: () => Promise.reject(new Error('the model is down')),
    });
    const id = await stored('error.log', 'text/plain', Buffer.from('TypeError'));
    const res = await draftFrom(id);
    expect(res.status).toBe(200);
    expect(res.body.data.request).toBeUndefined();
    expect(res.body.data.note).toContain('could not draft');
    expect(await getAttachments().get(id)).not.toBeNull();
  });

  it('a screenshot is not drafted from, and says why', async () => {
    const id = await stored('shot.png', 'image/png', PNG);
    const res = await draftFrom(id);
    expect(res.status).toBe(200);
    expect(res.body.data.request).toBeUndefined();
    expect(res.body.data.note).toContain('cannot read');
  });

  // draft:false is the form's "the request is already written" case: no model round trip, and no
  // note apologising for a draft nobody asked for.
  it('draft:false answers without drafting', async () => {
    const id = await stored('error.log', 'text/plain', Buffer.from('AssertionError'));
    const res = await draftFrom(id, false);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ attachmentId: id, filename: 'error.log' });
  });

  it('finds no file of another customer, and refuses a malformed body', async () => {
    const id = await stored('error.log', 'text/plain', Buffer.from('x'));
    const other = await draftFrom(id, true, '00000000-0000-4000-8000-00000000cc01');
    expect(other.status).toBe(404);
    const bad = await request(h.app)
      .post('/api/intake/draft-from-attachment')
      .set(PERSON)
      .send({ attachmentId: id });
    expect(bad.status).toBe(400);
  });
});
