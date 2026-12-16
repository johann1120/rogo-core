// The last lines a harness child wrote to stderr (failure-logging-and-diagnosis 4.1): kept so a
// process that dies says why — its exit line carries them — while the per-line stderr stays at
// debug. Bounded by line count and by bytes; a line longer than the byte cap keeps its end.

const DEFAULT_MAX_LINES = 50;
const DEFAULT_MAX_BYTES = 8 * 1024;

export class StderrTail {
  private readonly lines: string[] = [];
  private bytes = 0;
  // A chunk need not end on a newline; the unfinished line waits here for the rest.
  private partial = '';

  constructor(
    private readonly maxLines = DEFAULT_MAX_LINES,
    private readonly maxBytes = DEFAULT_MAX_BYTES,
  ) {}

  write(chunk: string | Buffer): void {
    const text = this.partial + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    const parts = text.split('\n');
    this.partial = parts.pop() ?? '';
    if (Buffer.byteLength(this.partial) > this.maxBytes) {
      this.add(this.partial);
      this.partial = '';
    }
    for (const line of parts) this.add(line);
  }

  // The tail as one string, oldest line first, an unfinished last line included.
  text(): string {
    const all = this.partial === '' ? this.lines : [...this.lines, this.partial];
    return all.join('\n');
  }

  private add(raw: string): void {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line === '') return;
    const kept =
      Buffer.byteLength(line) > this.maxBytes
        ? Buffer.from(line).subarray(-this.maxBytes).toString('utf8')
        : line;
    this.lines.push(kept);
    this.bytes += Buffer.byteLength(kept);
    while (this.lines.length > this.maxLines || this.bytes > this.maxBytes) {
      const dropped = this.lines.shift();
      if (dropped === undefined) break;
      this.bytes -= Buffer.byteLength(dropped);
    }
  }
}
