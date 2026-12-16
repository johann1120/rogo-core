import { describe, expect, it } from 'vitest';

import { StderrTail } from '../../../src/agent-execution/infrastructure/agents/harnesses/stderr-tail.js';

describe('StderrTail', () => {
  it('keeps lines across chunks, the unfinished one included', () => {
    const tail = new StderrTail();
    tail.write('first li');
    tail.write(Buffer.from('ne\r\nsecond\n\nthi'));
    expect(tail.text()).toBe('first line\nsecond\nthi');
  });

  it('keeps only the last lines', () => {
    const tail = new StderrTail(2, 1024);
    tail.write('a\nb\nc\nd\n');
    expect(tail.text()).toBe('c\nd');
  });

  it('keeps only the last bytes, and the end of a line longer than the cap', () => {
    const tail = new StderrTail(50, 8);
    tail.write('aaaa\nbbbb\ncccc\n');
    expect(tail.text()).toBe('bbbb\ncccc');
    tail.write(`${'x'.repeat(20)}END\n`);
    expect(tail.text()).toBe('xxxxxEND');
  });

  it('bounds an unfinished line that never ends', () => {
    const tail = new StderrTail(50, 8);
    tail.write('y'.repeat(30));
    expect(tail.text()).toBe('yyyyyyyy');
  });
});
