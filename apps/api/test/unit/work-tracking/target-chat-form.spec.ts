// The form target (_plans/target-chat-and-attachments.md, 4.1, 4.3): a descriptor is checked for
// its size, its keys and its selects; a proposal is a strict partial patch of the current
// descriptor — a select outside its options, an oversized text, a field the descriptor no longer
// has, a null for a required field are refused, never cut — and the target describes its fields
// and keeps the values a proposal saw.

import {
  FORM_MAX_DESCRIPTOR_BYTES,
  FORM_MAX_FIELDS,
  type FormDescriptor,
  formDescriptorSchema,
  formRefSchema,
  wireframeFenceErrors,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { MOCKUP_GUIDE } from '../../../src/work-tracking/core/domain/mockup.js';
import {
  buildFormTarget,
  describeForm,
  formProposalSchema,
  formTarget,
  WIREFRAME_GUIDE,
} from '../../../src/work-tracking/core/target-chat/targets/form.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';

const DESCRIPTOR: FormDescriptor = formDescriptorSchema.parse({
  version: 2,
  purpose: 'A bug a person files against the product.',
  fields: [
    { key: 'title', label: 'Title', kind: 'text', required: true, maxLength: 80 },
    { key: 'description', label: 'What happened', kind: 'markdown', hint: 'Steps, then result' },
    { key: 'severity', label: 'Severity', kind: 'select', options: ['low', 'high'] },
    { key: 'steps', label: 'Steps', kind: 'list', maxLength: 3 },
    { key: 'labels', label: 'Labels', kind: 'tags' },
  ],
});

const field = (n: number, extra: Record<string, unknown> = {}) => ({
  key: `f${String(n)}`,
  label: `Field ${String(n)}`,
  kind: 'text',
  ...extra,
});

describe('formDescriptorSchema', () => {
  it('takes a descriptor of every kind', () => {
    expect(DESCRIPTOR.fields.map((f) => f.kind)).toEqual([
      'text',
      'markdown',
      'select',
      'list',
      'tags',
    ]);
  });

  it(`refuses more than ${String(FORM_MAX_FIELDS)} fields`, () => {
    const fields = Array.from({ length: FORM_MAX_FIELDS + 1 }, (_, n) => field(n));
    expect(formDescriptorSchema.safeParse({ version: 1, purpose: 'Big', fields }).success).toBe(
      false,
    );
    expect(
      formDescriptorSchema.safeParse({ version: 1, purpose: 'Big', fields: fields.slice(1) })
        .success,
    ).toBe(true);
  });

  it(`refuses a descriptor over ${String(FORM_MAX_DESCRIPTOR_BYTES)} bytes`, () => {
    const fields = Array.from({ length: 45 }, (_, n) => field(n, { hint: 'h'.repeat(500) }));
    const descriptor = { version: 1, purpose: 'Wordy', fields };
    expect(JSON.stringify(descriptor).length).toBeGreaterThan(FORM_MAX_DESCRIPTOR_BYTES);
    const parsed = formDescriptorSchema.safeParse(descriptor);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain('at most');
  });

  it('refuses two fields with one key', () => {
    const parsed = formDescriptorSchema.safeParse({
      version: 1,
      purpose: 'Twice',
      fields: [field(1), field(1, { label: 'Again' })],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe('Each field has its own key.');
  });

  it('refuses a select that names no options', () => {
    const parsed = formDescriptorSchema.safeParse({
      version: 1,
      purpose: 'Pick',
      fields: [field(1, { kind: 'select' })],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['fields', 0, 'options']);
  });

  it('refuses a key that is not an identifier', () => {
    expect(
      formDescriptorSchema.safeParse({
        version: 1,
        purpose: 'Keys',
        fields: [field(1, { key: '__proto__.x' })],
      }).success,
    ).toBe(false);
  });
});

describe('formProposalSchema', () => {
  const schema = formProposalSchema(DESCRIPTOR);
  const fits = (changes: unknown) => schema.safeParse(changes).success;

  it('takes a partial patch of the fields in their kinds', () => {
    expect(fits({ title: 'Login loops' })).toBe(true);
    expect(fits({ severity: 'high', steps: ['Sign in', 'Wait'], labels: ['sso'] })).toBe(true);
    expect(fits({ description: null, severity: null, labels: null })).toBe(true);
    expect(fits({})).toBe(true);
  });

  it('refuses a markdown text whose wireframe fence does not draw, saying why', () => {
    // The guide's own example is a fence that draws. It starts on the line that opens the fence: the
    // guide's first line names the fence mid-sentence, and from there a line reading
    // "```wireframe fence holding …" would open a fence of its own (the shared fence rule).
    const example = WIREFRAME_GUIDE.slice(WIREFRAME_GUIDE.indexOf('\n```wireframe') + 1);
    expect(wireframeFenceErrors(example)).toEqual([]);
    expect(fits({ description: `Move the intro.\n\n${example}` })).toBe(true);
    const parsed = schema.safeParse({ description: '```wireframe\n+---+\n| ? |\n```' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe('wireframe 1: its body is not JSON');
    // A text field is not markdown: a fence there is only text.
    expect(fits({ title: '```wireframe' })).toBe(true);
  });

  it('refuses a select value outside its options', () => {
    expect(fits({ severity: 'critical' })).toBe(false);
    expect(fits({ severity: '' })).toBe(false);
  });

  it('refuses an oversized text rather than cutting it', () => {
    const long = 'x'.repeat(81);
    const parsed = schema.safeParse({ title: long });
    expect(parsed.success).toBe(false);
    // A text with no limit of its own is held to the default.
    expect(fits({ description: 'x'.repeat(20_000) })).toBe(true);
    expect(fits({ description: 'x'.repeat(20_001) })).toBe(false);
  });

  it('takes list and tags as arrays of strings, at most maxLength items', () => {
    expect(fits({ steps: 'one step' })).toBe(false);
    expect(fits({ steps: [1] })).toBe(false);
    expect(fits({ steps: ['a', 'b', 'c'] })).toBe(true);
    expect(fits({ steps: ['a', 'b', 'c', 'd'] })).toBe(false);
    expect(fits({ labels: Array.from({ length: 50 }, (_, n) => `l${String(n)}`) })).toBe(true);
    expect(fits({ labels: Array.from({ length: 51 }, (_, n) => `l${String(n)}`) })).toBe(false);
    expect(fits({ labels: ['x'.repeat(2001)] })).toBe(false);
  });

  it('refuses a text field given an array, and a list given a string', () => {
    expect(fits({ title: ['Login'] })).toBe(false);
    expect(fits({ labels: 'sso' })).toBe(false);
  });

  it('refuses null for a required field', () => {
    expect(fits({ title: null })).toBe(false);
  });

  it('refuses a field the current descriptor does not have', () => {
    expect(fits({ color: 'red' })).toBe(false);
    const next = formDescriptorSchema.parse({
      ...DESCRIPTOR,
      version: 3,
      fields: DESCRIPTOR.fields.filter((f) => f.key !== 'severity'),
    });
    expect(formProposalSchema(next).safeParse({ severity: 'high' }).success).toBe(false);
  });

  it('takes nothing while there is no descriptor', () => {
    expect(formProposalSchema(null).safeParse({ title: 'x' }).success).toBe(false);
    expect(formProposalSchema(null).safeParse({}).success).toBe(true);
  });
});

describe('the form target', () => {
  const ref = { customerId: CUSTOMER, formId: 'new-bug' };
  const state = { title: 'Login loops', description: null, labels: ['sso'] };

  it('is its customer, takes the form ref and refuses another', async () => {
    await expect(formTarget.customerOf(ref)).resolves.toBe(CUSTOMER);
    expect(formRefSchema.safeParse({ customerId: 'not-a-uuid', formId: 'x' }).success).toBe(false);
    expect(formTarget.refSchema.safeParse(ref).success).toBe(true);
    expect(formTarget.type).toBe('form');
    expect(formTarget.activityType).toBe('target_chat');
    expect(formTarget.allowedActivities).toEqual(['target_chat']);
  });

  it('takes values as strings, string arrays or null', () => {
    expect(formTarget.stateSchema.safeParse(state).success).toBe(true);
    expect(formTarget.stateSchema.safeParse({ title: 3 }).success).toBe(false);
  });

  it('describes its purpose and every field by key, kind and limits', async () => {
    const described = await formTarget.describe({
      ref,
      customerId: CUSTOMER,
      state,
      descriptor: DESCRIPTOR,
    });
    expect(described.title).toBe('the form new-bug');
    expect(described.context).toContain('A bug a person files against the product.');
    expect(described.context).toContain('- `title` “Title” (text, required, at most 80)');
    expect(described.context).toContain(
      '- `description` “What happened” (markdown) — Steps, then result',
    );
    expect(described.context).toContain('- `severity` “Severity” (select, one of: low | high)');
    expect(described.context).toContain('- `steps` “Steps” (list, at most 3)');
    expect(described.context).toContain('- `labels` “Labels” (tags)');
    // A form with a markdown field is told how to sketch a screen; one without is not.
    expect(described.context).toContain(WIREFRAME_GUIDE);
    expect(
      describeForm({
        ...DESCRIPTOR,
        fields: DESCRIPTOR.fields.filter((f) => f.kind !== 'markdown'),
      }),
    ).not.toContain('```wireframe');
    expect(describeForm(null)).toBe('The form has no fields yet.');
  });

  it('takes a title of its own and tools of its own when built for a feature', async () => {
    const target = buildFormTarget({
      type: 'work_item',
      title: (ctx) => `a draft of ${ctx.ref.formId}`,
      tools: () => [
        {
          name: 'lookup',
          description: 'x',
          inputSchema: {},
          handler: () => Promise.resolve(null),
        },
      ],
    });
    const ctx = { ref, customerId: CUSTOMER, state, descriptor: DESCRIPTOR };
    await expect(target.describe(ctx)).resolves.toMatchObject({ title: 'a draft of new-bug' });
    const tools = target.tools({
      ref,
      customerId: CUSTOMER,
      state: () => state,
      descriptor: () => DESCRIPTOR,
    });
    expect(tools.map((t) => t.name)).toEqual(['lookup']);
    expect(
      formTarget.tools({ ref, customerId: CUSTOMER, state: () => state, descriptor: () => null }),
    ).toEqual([]);
  });

  it('builds its proposal schema from the context’s descriptor', () => {
    const schema = formTarget.proposalSchema({
      ref,
      customerId: CUSTOMER,
      state,
      descriptor: DESCRIPTOR,
    });
    expect(schema.safeParse({ severity: 'low' }).success).toBe(true);
    expect(schema.safeParse({ severity: 'urgent' }).success).toBe(false);
  });

  it('keeps the values the proposed fields had, null for one left unset', () => {
    expect(formTarget.seen(state, ['title', 'labels', 'severity'])).toEqual({
      title: 'Login loops',
      labels: ['sso'],
      severity: null,
    });
  });

  it('mounts no code as the plain form target, and a feature’s repositories when built with them (chats-read-code 2.1)', async () => {
    expect('repositoriesOf' in formTarget).toBe(false);
    const target = buildFormTarget({
      type: 'work_item',
      repositoriesOf: () => Promise.resolve([{ repositoryId: 'repo-1' }]),
    });
    await expect(
      target.repositoriesOf?.(
        {
          ref: { customerId: CUSTOMER, formId: 'new-bug' },
          customerId: CUSTOMER,
          state: {},
          descriptor: null,
        },
        EVERYONE,
      ),
    ).resolves.toEqual([{ repositoryId: 'repo-1' }]);
  });
});

describe('per-target screen guides', () => {
  it('selects the mockup guide for work_item and preserves wireframes for form and merge_conflict', async () => {
    const context = {
      ref: { customerId: CUSTOMER, formId: 'draft' },
      customerId: CUSTOMER,
      state: {},
      descriptor: DESCRIPTOR,
    };
    for (const target of [formTarget, buildFormTarget({ type: 'merge_conflict' })]) {
      expect((await target.describe(context)).context).toContain(WIREFRAME_GUIDE);
    }
    const workItem = buildFormTarget({ type: 'work_item', guide: MOCKUP_GUIDE });
    expect((await workItem.describe(context)).context).toContain(MOCKUP_GUIDE);
    expect((await workItem.describe(context)).context).not.toContain(WIREFRAME_GUIDE);
  });
});
