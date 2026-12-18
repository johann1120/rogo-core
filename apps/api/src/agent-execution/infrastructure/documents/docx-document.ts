import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  type ParagraphChild,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { Block, Inline } from './markdown-blocks.js';

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

const ORDERED = 'ordered';

function run(inline: Inline, link: boolean): TextRun {
  if (inline.lineBreak) return new TextRun({ text: '', break: 1 });
  return new TextRun({
    text: inline.text,
    bold: inline.bold ?? false,
    italics: inline.italic ?? false,
    ...(inline.code === true && { font: 'Consolas' }),
    ...(link && { style: 'Hyperlink' }),
  });
}

function children(inlines: readonly Inline[]): ParagraphChild[] {
  return inlines.map((inline) =>
    inline.link === undefined
      ? run(inline, false)
      : new ExternalHyperlink({ link: inline.link, children: [run(inline, true)] }),
  );
}

function tableRow(cells: readonly Inline[][], header: boolean): TableRow {
  return new TableRow({
    tableHeader: header,
    children: cells.map(
      (cell) =>
        new TableCell({
          children: [
            new Paragraph({
              children: children(header ? cell.map((inline) => ({ ...inline, bold: true })) : cell),
            }),
          ],
        }),
    ),
  });
}

function table(block: Extract<Block, { kind: 'table' }>): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [tableRow(block.header, true), ...block.rows.map((cells) => tableRow(cells, false))],
  });
}

function paragraphs(block: Block): (Paragraph | Table)[] {
  switch (block.kind) {
    case 'heading': {
      return [
        new Paragraph({
          heading: HEADINGS[Math.min(5, Math.max(0, block.level - 1))] ?? HeadingLevel.HEADING_6,
          children: children(block.inlines),
        }),
      ];
    }
    case 'paragraph': {
      return [new Paragraph({ children: children(block.inlines) })];
    }
    case 'quote': {
      return [
        new Paragraph({ indent: { left: 480 }, children: children(block.inlines), style: 'Quote' }),
      ];
    }
    case 'list': {
      return block.items.map(
        (item) =>
          new Paragraph({
            children: children(item.inlines),
            ...(block.ordered
              ? { numbering: { reference: ORDERED, level: Math.min(item.depth, 8) } }
              : { bullet: { level: Math.min(item.depth, 8) } }),
          }),
      );
    }
    case 'table': {
      return [table(block), new Paragraph({ children: [] })];
    }
    case 'code': {
      return block.text
        .split('\n')
        .map(
          (line) => new Paragraph({ children: [new TextRun({ text: line, font: 'Consolas' })] }),
        );
    }
    case 'rule': {
      return [
        new Paragraph({
          border: { bottom: { style: 'single', size: 6, color: 'D3D8CF', space: 1 } },
          children: [],
        }),
      ];
    }
  }
}

export async function docxDocument(blocks: readonly Block[], title: string): Promise<Buffer> {
  const document = new Document({
    title,
    creator: 'Rogo',
    numbering: {
      config: [
        {
          reference: ORDERED,
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${String(level + 1)}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: blocks.flatMap((block) => paragraphs(block)) }],
  });
  return Packer.toBuffer(document);
}
