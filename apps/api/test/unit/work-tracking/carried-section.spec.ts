// What a start carries, written into `requirements.md`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a, "What a start carries"): each note
// first, then what each predecessor changed, where its documents are and its PR; a predecessor
// in another repository told by its brief; nothing carried, the brief unchanged; the same input,
// the same file.

import { describe, expect, it } from 'vitest';
import {
  CARRIED_HEADING,
  renderCarried,
  renderRequirements,
} from '../../../src/change-requests/core/pipeline/carried-section.js';
import type {
  Carried,
  CarriedChangeRequest,
  CarriedEntry,
} from '../../../src/work-tracking/core/domain/carried.js';

function cr(overrides: Partial<CarriedChangeRequest> = {}): CarriedChangeRequest {
  return {
    displayNumber: 'CR-9',
    repositoryName: 'rogo-mvp',
    title: 'Record who started it',
    prUrl: 'https://github.com/shyfox/rogo-mvp/pull/9',
    mergeSha: 'a'.repeat(40),
    changed: [
      { functionalAreaId: 'work-items', files: 3 },
      { functionalAreaId: 'sign-in', files: 1 },
    ],
    sameRepository: true,
    documentsPath: '_rogo/change-requests/CR-9-record-who-started-it',
    brief: 'Every start records who started it.',
    ...overrides,
  };
}

const fromCr9: CarriedEntry = {
  from: { kind: 'change_request', id: 'c9', displayNumber: 'CR-9', title: 'Record who started it' },
  note: 'Read what CR-9 changed and adapt the start route.',
  changeRequests: [cr()],
};

const carried: Carried = [
  fromCr9,
  {
    from: { kind: 'work_item', id: 'b7', displayNumber: 'B-7', title: 'Login fails' },
    note: null,
    changeRequests: [
      cr({
        displayNumber: 'CR-4',
        repositoryName: 'rogo-admin',
        title: 'Fix the login',
        sameRepository: false,
        documentsPath: null,
        prUrl: null,
        mergeSha: null,
        changed: [],
        brief: 'The login works again.',
      }),
    ],
  },
];

const BRIEF = '# Start through the chain\n\nEvery start goes through the chain.\n';

describe('renderCarried', () => {
  it('is empty when nothing was carried, and the brief stays as it is', () => {
    expect(renderCarried([])).toBe('');
    expect(renderRequirements(BRIEF, [])).toBe(BRIEF);
  });

  it('puts every note first, before what any predecessor changed', () => {
    const section = renderCarried(carried);
    expect(section.startsWith(`${CARRIED_HEADING}\n`)).toBe(true);
    const notes = section.indexOf('Notes to this change request:');
    const note = section.indexOf('- From CR-9: Read what CR-9 changed and adapt the start route.');
    const firstPredecessor = section.indexOf('### CR-9: Record who started it');
    expect(notes).toBeGreaterThan(0);
    expect(note).toBeGreaterThan(notes);
    expect(firstPredecessor).toBeGreaterThan(note);
    // A predecessor with no note gets no note line.
    expect(section).not.toContain('- From B-7');
    expect(section).toContain('### B-7: Login fails');
  });

  it('lists no notes when there are none, and skips a blank one', () => {
    expect(renderCarried([{ ...fromCr9, note: '   ' }])).not.toContain(
      'Notes to this change request:',
    );
    expect(renderCarried([{ ...fromCr9, note: null }])).not.toContain('Notes');
  });

  it('writes, per change request, what it changed, its documents, its PR and its merge', () => {
    const section = renderCarried(carried);
    expect(section).toContain('#### CR-9: Record who started it (this repository)');
    expect(section).toContain(
      'Changed, by functional area: work-items (3 files), sign-in (1 file).',
    );
    expect(section).toContain('Its documents: `_rogo/change-requests/CR-9-record-who-started-it`.');
    expect(section).toContain('Its PR: https://github.com/shyfox/rogo-mvp/pull/9');
    expect(section).toContain(`Merged as \`${'a'.repeat(40)}\`.`);
    expect(section).toContain(
      '<details><summary>Its brief</summary>\n\nEvery start records who started it.\n\n</details>',
    );
  });

  it('tells a predecessor in another repository by its repository and its brief', () => {
    const section = renderCarried(carried);
    const other = section.slice(section.indexOf('#### CR-4'));
    expect(other).toContain('#### CR-4: Fix the login (`rogo-admin`)');
    expect(other).toContain('Changed: nothing recorded.');
    expect(other).toContain(
      'Its repository is not in your checkout: its brief below is what you have of it.',
    );
    expect(other).not.toContain('Its documents');
    expect(other).not.toContain('Its PR');
    expect(other).not.toContain('Merged as');
    expect(other).toContain('The login works again.');
    // The same-repository one does not say so.
    const same = section.slice(section.indexOf('#### CR-9'), section.indexOf('### B-7'));
    expect(same).not.toContain('not in your checkout');
  });

  it('says so when a predecessor changed nothing through Rogo', () => {
    const none: Carried = [
      {
        from: { kind: 'work_item', id: 'b8', displayNumber: 'B-8', title: 'Done by hand' },
        note: 'It was fixed by hand.',
        changeRequests: [],
      },
    ];
    expect(renderCarried(none)).toContain(
      '### B-8: Done by hand\n\nIt changed nothing through Rogo.',
    );
  });
});

describe('renderRequirements', () => {
  it('puts the section after the brief', () => {
    const file = renderRequirements(BRIEF, carried);
    expect(file.startsWith(`${BRIEF.trimEnd()}\n\n${CARRIED_HEADING}\n`)).toBe(true);
    expect(file.endsWith('</details>\n')).toBe(true);
  });

  it('is idempotent: the same brief and the same carried render the same file', () => {
    const first = renderRequirements(BRIEF, carried);
    const again = renderRequirements(BRIEF, structuredClone(carried));
    expect(again).toBe(first);
    // A brief with trailing blank lines renders the same file too.
    expect(renderRequirements(`${BRIEF}\n\n`, carried)).toBe(first);
  });
});
