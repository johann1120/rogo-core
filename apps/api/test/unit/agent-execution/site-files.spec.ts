import type { SiteConversationEvent } from '@rogo/site-api';
import { describe, expect, it } from 'vitest';
import { csvProblem, csvRows } from '../../../src/agent-execution/core/assist/csv.js';
import { filesOf, folderName } from '../../../src/agent-execution/core/assist/site-files.js';
import {
  agentFileOwner,
  inConversation,
  messageFileOwner,
} from '../../../src/work-tracking/core/ports/Attachments.port.js';

function made(key: string, version: number, at: string): SiteConversationEvent {
  return {
    type: 'answer',
    seq: version,
    at,
    id: `${key}-${String(version)}`,
    text: key,
    file: {
      id: `${key}-file-${String(version)}`,
      key,
      name: key,
      format: 'csv',
      version,
      bytes: 10,
    },
  };
}

describe('csvRows', () => {
  it('reads quoted fields, doubled quotes, empty cells and both line ends', () => {
    expect(csvRows('a,b\r\n"x, y","say ""hi"""\n,\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['', ''],
    ]);
  });
});

describe('csvProblem', () => {
  it.each([
    ['a,b\n1,2\n', null],
    ['a,b\r\n1,2', null],
    ['"a, b",c\n"say ""hi""",2\n', null],
    ['"multi\nline",x\n1,2\n', null],
  ])('accepts %j', (text, problem) => {
    expect(csvProblem(text)).toBe(problem);
  });

  it.each([
    ['', /empty/],
    ['a,b\n1\n', /row 2 has 1 columns; the first row has 2/],
    ['a,"b\n', /never closed/],
    ['a,b"c\n', /quote inside an unquoted field/],
    ['"a"b,c\n', /quoted field ends before "b"/],
    ['a,b\r1,2', /carriage return/],
  ])('refuses %j', (text, problem) => {
    expect(csvProblem(text)).toMatch(problem);
  });
});

describe('filesOf', () => {
  it('answers the latest version per key, the older ones newest first, newest file first', () => {
    const files = filesOf([
      made('plan', 1, '2026-12-01T10:00:00Z'),
      { type: 'message', seq: 9, at: '2026-12-01T10:01:00Z', id: 'm', text: 'hi' },
      made('rows', 1, '2026-12-01T10:02:00Z'),
      made('plan', 2, '2026-12-01T10:03:00Z'),
      made('plan', 3, '2026-12-01T10:04:00Z'),
    ]);
    expect(files.map((file) => [file.key, file.version])).toEqual([
      ['plan', 3],
      ['rows', 1],
    ]);
    expect(files[0]?.versions.map((version) => version.version)).toEqual([2, 1]);
    expect(files[1]?.versions).toEqual([]);
    expect(filesOf([])).toEqual([]);
  });
});

describe('conversation owners', () => {
  it('names one owner per conversation and file, told apart by kind', () => {
    const conversation = '11111111-1111-4111-8111-111111111111';
    const file = '22222222-2222-4222-8222-222222222222';
    const message = messageFileOwner(conversation, file);
    expect(messageFileOwner(conversation, file)).toEqual(message);
    expect(message.id).not.toBe(agentFileOwner(conversation, file).id);
    expect(inConversation([message], conversation, file)).toBe(true);
    expect(inConversation([agentFileOwner(conversation, file)], conversation, file)).toBe(true);
    expect(inConversation([message], '33333333-3333-4333-8333-333333333333', file)).toBe(false);
    expect(inConversation([{ kind: 'work_item', id: message.id }], conversation, file)).toBe(false);
  });

  it('makes a plain folder name', () => {
    expect(folderName('abcdef12-0000', '../My Notes (1).md')).toBe('abcdef12-My-Notes-1-.md');
    expect(folderName('abcdef12-0000', '...')).toBe('abcdef12-file');
  });
});
