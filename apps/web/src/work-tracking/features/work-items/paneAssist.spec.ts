// The work item pane as a form for the assistant (_plans/target-chat-and-attachments.md, 6.3):
// each kind's descriptor passes the api's form schema, names the kind's own text and choices and
// "Done when" as a list; the draft's state carries what the tools need; an accepted list joins back
// to the draft's lines.

import { formDescriptorSchema, formValuesSchema, workItemKindSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { emptyDraft } from './draft';
import { paneApply, paneDescriptor, paneState } from './paneAssist';

const DEFAULTS = {
  clientId: '00000000-0000-4000-8000-000000000001',
  customerId: '00000000-0000-4000-8000-000000000002',
  reporter: 'ada@example.com',
  projectIds: ['00000000-0000-4000-8000-0000000000a1'],
};

describe('paneDescriptor', () => {
  it.each(workItemKindSchema.options)('is a valid form for a %s, one version per kind', (kind) => {
    const descriptor = paneDescriptor(kind);
    expect(formDescriptorSchema.safeParse(descriptor).success).toBe(true);
    expect(descriptor.fields[0]).toMatchObject({ key: 'title', required: true });
  });

  it('gives each kind its own version', () => {
    const versions = workItemKindSchema.options.map((k) => paneDescriptor(k).version);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('names a Bug’s text, its severity and Done when as a list', () => {
    const keys = paneDescriptor('bug').fields.map((f) => `${f.key}:${f.kind}`);
    expect(keys).toEqual([
      'title:text',
      'description:markdown',
      'expected:markdown',
      'steps:markdown',
      'evidence:markdown',
      'proposedFix:markdown',
      'guidance:markdown',
      'acceptanceCriteria:list',
      'severity:select',
      'mockup:mockup',
    ]);
  });

  it('gives an Initiative no Done when', () => {
    expect(paneDescriptor('initiative').fields.map((f) => f.key)).not.toContain(
      'acceptanceCriteria',
    );
  });
});

describe('paneState and paneApply', () => {
  it('reads the draft, Done when as lines, with what the tools need beside it', () => {
    const draft = {
      ...emptyDraft('request', DEFAULTS),
      title: 'Pause from the list',
      acceptanceCriteria: 'It pauses\n\n It resumes ',
    };
    const state = paneState(draft, null);
    expect(formValuesSchema.safeParse(state).success).toBe(true);
    expect(state).toMatchObject({
      title: 'Pause from the list',
      description: null,
      acceptanceCriteria: ['It pauses', 'It resumes'],
      kind: 'request',
      clientId: DEFAULTS.clientId,
      projectIds: DEFAULTS.projectIds,
      workItemId: null,
    });
  });

  it('turns an accepted list back into lines and a cleared text into empty', () => {
    expect(paneApply({ acceptanceCriteria: ['One', 'Two'], why: null, title: 'T' })).toEqual({
      acceptanceCriteria: 'One\nTwo',
      why: '',
      title: 'T',
    });
  });
});
