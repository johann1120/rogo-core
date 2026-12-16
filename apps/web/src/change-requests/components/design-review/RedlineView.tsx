// The redline renderer (req §19) — and, on revision 1, the plain document
// renderer: the server sends every span as `equal` when there is nothing to
// diff against, so there is no second "first review" renderer to keep in sync.
//
// It renders EXACTLY the spans the server computed and never diffs anything
// itself (conventions.md). `<ins>`/`<del>` are used as the semantic elements
// they are, so a screen reader announces an insertion as an insertion instead
// of reading a coloured background it cannot see.

import { MermaidBlock } from './MermaidBlock';
import { ChangedBanner, PreviousText } from './RedlineChrome';
import type { CodeRedlineBlock, RedlineBlock, RedlineSpan, TableRedlineBlock } from './reviewTypes';

export function RedlineView({ blocks }: { readonly blocks: readonly RedlineBlock[] }) {
  return (
    <div className="flex flex-col gap-3" data-testid="redline">
      {blocks.map((block, index) => (
        // Blocks have no id of their own; position in the section IS their
        // identity, and the list is replaced wholesale on every hydrate.
        // biome-ignore lint/suspicious/noArrayIndexKey: positional identity, replaced wholesale
        <BlockView key={index} block={block} />
      ))}
    </div>
  );
}

function BlockView({ block }: { readonly block: RedlineBlock }) {
  switch (block.kind) {
    case 'prose': {
      return <ProseBlock spans={block.spans} />;
    }
    case 'code': {
      return <CodeBlock block={block} />;
    }
    case 'mermaid': {
      return <MermaidBlock block={block} />;
    }
    default: {
      return <TableBlock block={block} />;
    }
  }
}

function ProseBlock({ spans }: { readonly spans: readonly RedlineSpan[] }) {
  return (
    <p className="whitespace-pre-wrap text-sm leading-6">
      {spans.map((span, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: spans are positional and replaced wholesale
        <SpanView key={index} span={span} />
      ))}
    </p>
  );
}

function SpanView({ span }: { readonly span: RedlineSpan }) {
  if (span.op === 'insert') {
    return (
      <ins className="rounded-sm bg-success/15 text-success no-underline" data-op="insert">
        {span.text}
      </ins>
    );
  }
  if (span.op === 'delete') {
    return (
      <del className="rounded-sm bg-destructive/15 text-destructive line-through" data-op="delete">
        {span.text}
      </del>
    );
  }
  return <span data-op="equal">{span.text}</span>;
}

// Word-diffing code is noise, so a changed fence shows whole with a banner and
// the old text one disclosure away.
function CodeBlock({ block }: { readonly block: CodeRedlineBlock }) {
  return (
    <div className="flex flex-col gap-2">
      {block.changed && (
        <ChangedBanner label={block.lang === '' ? 'Code block changed' : `${block.lang} changed`} />
      )}
      <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-5">
        {block.text}
      </pre>
      {block.changed && block.prevText !== null && (
        <PreviousText label="Previous version" text={block.prevText} />
      )}
    </div>
  );
}

function TableBlock({ block }: { readonly block: TableRedlineBlock }) {
  const rows = parseMarkdownTable(block.text);
  const header = rows.at(0);
  if (header === undefined) return null;
  return (
    <div className="flex flex-col gap-2">
      {block.changed && <ChangedBanner label="Table changed" />}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {header.map((cell) => (
                <th
                  key={cell}
                  scope="col"
                  className="border-b border-border px-2 py-1 text-left font-medium text-muted-foreground"
                >
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(1).map((row) => (
              <tr key={row.join('|')}>
                {row.map((cell, cellIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: column position is the cell's identity
                  <td key={cellIndex} className="border-b border-border px-2 py-1 align-top">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// A markdown pipe table, as the server's block splitter hands it over: leading
// and trailing pipes, and a `---` divider row that carries no data.
export function parseMarkdownTable(text: string): string[][] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .map((line) => (line.endsWith('|') ? line.slice(1, -1) : line.slice(1)))
    .map((row) => row.split('|').map((cell) => cell.trim()))
    .filter((cells) => !cells.every((cell) => /^:?-{3,}:?$/.test(cell)));
}
