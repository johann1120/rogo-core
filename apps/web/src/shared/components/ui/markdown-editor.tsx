'use client';

// The one definition of a markdown text field: `Textarea` plus a formatting
// toolbar, the usual shortcuts (⌘B / ⌘I / ⌘K), list continuation on Enter, and
// a Write|Preview toggle. Still a plain textarea underneath — the value is and
// stays markdown source, so nothing downstream has to know this exists.
//
// `variant="inline"` is a long text field inside a form (the work item pane):
// at rest it reads as plain text in a light box that grows with its text; the
// toolbar appears under the text only while focus is inside (CSS
// `focus-within`, no state), so a click into the text never moves it. In
// Preview the toolbar stays, being the only way back to Write.
//
// With `attachments`, a pasted or dropped file is uploaded (`usePasteDrop`): an
// image is written into the text at the caret as `![name](attachment:<id>)`,
// which Preview shows; every file is handed to `onAdded` for the owner's tray.
// Without it the field takes no files, as before.

import { type AttachmentWire, isAttachmentImage } from '@rogo/api-schemas';
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@/shared/components/ui/button';
import { Markdown } from '@/shared/components/ui/markdown';
import { Textarea } from '@/shared/components/ui/textarea';
import {
  continueList,
  insertLink,
  type Selection,
  toggleOrdered,
  togglePrefix,
  toggleWrap,
} from '@/shared/lib/markdownEditing';
import { cn } from '@/shared/lib/utils';
import { AttachmentTray } from '@/work-tracking/components/attachments/AttachmentTray';
import { attachmentMarkdown } from '@/work-tracking/components/attachments/attachmentsClient';
import { usePasteDrop } from '@/work-tracking/components/attachments/usePasteDrop';

type Transform = (sel: Selection) => Selection;

const ACTIONS: readonly {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly className?: string;
  readonly apply: Transform;
}[] = [
  {
    id: 'bold',
    label: 'B',
    title: 'Bold (⌘B)',
    className: 'font-bold',
    apply: (s) => toggleWrap(s, '**'),
  },
  {
    id: 'italic',
    label: 'I',
    title: 'Italic (⌘I)',
    className: 'font-serif italic',
    apply: (s) => toggleWrap(s, '_'),
  },
  {
    id: 'code',
    label: '<>',
    title: 'Code',
    className: 'font-mono',
    apply: (s) => toggleWrap(s, '`'),
  },
  { id: 'heading', label: 'H', title: 'Heading', apply: (s) => togglePrefix(s, '## ') },
  { id: 'bullet', label: '•', title: 'Bulleted list', apply: (s) => togglePrefix(s, '- ') },
  { id: 'ordered', label: '1.', title: 'Numbered list', apply: toggleOrdered },
  { id: 'quote', label: '❝', title: 'Quote', apply: (s) => togglePrefix(s, '> ') },
  { id: 'link', label: '🔗', title: 'Link (⌘K)', apply: insertLink },
];

const SHORTCUTS: Record<string, Transform> = {
  b: (s) => toggleWrap(s, '**'),
  i: (s) => toggleWrap(s, '_'),
  k: insertLink,
};

// `line` at `at`, on a line of its own, and the caret after it.
function insertOnItsOwnLine(
  text: string,
  at: number,
  line: string,
): { value: string; caret: number } {
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before === '' || before.endsWith('\n') ? '' : '\n';
  const tail = after.startsWith('\n') || after === '' ? '' : '\n';
  const inserted = `${lead}${line}${tail}`;
  return { value: `${before}${inserted}${after}`, caret: before.length + inserted.length };
}

type MarkdownEditorProps = Readonly<Omit<ComponentProps<'textarea'>, 'onChange' | 'value'>> & {
  readonly value: string;
  readonly onChange: (next: string) => void;
  // Read-only hides the formatting toolbar but keeps Write|Preview.
  readonly readOnly?: boolean;
  readonly toolbarEnd?: ReactNode;
  readonly variant?: 'default' | 'inline';
  // Paste and drop files into the text: stored under `customerId`, each handed to `onAdded`.
  readonly attachments?: {
    readonly customerId: string | null;
    readonly onAdded: (file: AttachmentWire) => void;
  };
};

// Paste and drop into the text (`attachments`): an image goes in at the caret, every file to the
// owner. Off — no `attachments`, or read-only — it takes nothing.
function useEditorFiles({
  attachments,
  readOnly,
  value,
  onChange,
  textareaRef,
  pendingRef,
}: {
  readonly attachments: MarkdownEditorProps['attachments'];
  readonly readOnly: boolean;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly pendingRef: RefObject<{ start: number; end: number } | null>;
}) {
  // The text as last rendered: an upload settles after the person typed on.
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  });
  const drop = usePasteDrop({
    customerId: attachments?.customerId ?? null,
    disabled: attachments === undefined || readOnly,
    onAdded: (stored) => {
      attachments?.onAdded(stored);
      if (!isAttachmentImage(stored.contentType)) return;
      const text = latest.current;
      const next = insertOnItsOwnLine(
        text,
        textareaRef.current?.selectionEnd ?? text.length,
        attachmentMarkdown(stored),
      );
      pendingRef.current = { start: next.caret, end: next.caret };
      onChange(next.value);
    },
  });
  return {
    ...drop,
    bind: attachments === undefined ? {} : drop.bind,
    // The editor's own data-dragging, its outline while files are over it.
    dragProps: drop.dragging ? { 'data-dragging': '' } : {},
  };
}

export function MarkdownEditor({
  value,
  onChange,
  readOnly = false,
  className,
  toolbarEnd,
  variant = 'default',
  attachments,
  ...props
}: MarkdownEditorProps) {
  const inline = variant === 'inline';
  const ref = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<{ start: number; end: number } | null>(null);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const files = useEditorFiles({
    attachments,
    readOnly,
    value,
    onChange,
    textareaRef: ref,
    pendingRef: pending,
  });

  // A transform changes both text and selection, but React only owns the text —
  // so the caret is restored after the controlled re-render, not before it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` is the trigger — the caret is restored on the render that carries the new text
  useLayoutEffect(() => {
    const next = pending.current;
    if (!next || !ref.current) return;
    pending.current = null;
    ref.current.focus();
    ref.current.setSelectionRange(next.start, next.end);
  }, [value]);

  const run = useCallback(
    (apply: Transform) => {
      const el = ref.current;
      if (!el || readOnly) return;
      const next = apply({ value, start: el.selectionStart, end: el.selectionEnd });
      pending.current = { start: next.start, end: next.end };
      onChange(next.value);
    },
    [onChange, readOnly, value],
  );

  const toolbar = (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1',
        inline && 'border-t px-1.5 py-1',
        inline && mode === 'write' && 'hidden group-focus-within/md:flex',
      )}
      data-slot="markdown-toolbar"
    >
      {!readOnly && mode === 'write' && (
        <div className="flex items-center gap-0.5 rounded-md border p-0.5">
          {ACTIONS.map((action) => (
            <Button
              key={action.id}
              type="button"
              variant="ghost"
              size="sm"
              aria-label={action.title}
              title={action.title}
              className={cn('h-7 min-w-7 px-1.5 text-xs', action.className)}
              onMouseDown={(e) => {
                // Keep the textarea's selection — a toolbar click must not blur it.
                e.preventDefault();
              }}
              onClick={() => {
                run(action.apply);
              }}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
      <span className="flex-1" />
      {toolbarEnd}
      <div className="flex items-center gap-0.5 rounded-md border p-0.5">
        {(['write', 'preview'] as const).map((tab) => (
          <Button
            key={tab}
            type="button"
            variant={mode === tab ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 px-2 text-xs capitalize"
            aria-pressed={mode === tab}
            onClick={() => {
              setMode(tab);
            }}
          >
            {tab}
          </Button>
        ))}
      </div>
    </div>
  );

  const body =
    mode === 'preview' ? (
      <div
        className={cn(
          inline ? 'px-3 py-2' : 'overflow-y-auto rounded-md border bg-card p-4',
          className,
        )}
        data-testid="markdown-preview"
      >
        {value.trim() ? (
          <Markdown source={value} />
        ) : (
          <p className="text-sm text-muted-foreground">Nothing to preview yet.</p>
        )}
      </div>
    ) : (
      <Textarea
        ref={ref}
        className={cn(
          inline &&
            'field-sizing-content min-h-16 resize-none border-0 bg-transparent focus-visible:ring-0',
          className,
        )}
        value={value}
        readOnly={readOnly}
        {...files.bind}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (readOnly) return;
          if ((e.metaKey || e.ctrlKey) && !e.altKey) {
            const shortcut = SHORTCUTS[e.key.toLowerCase()];
            if (shortcut) {
              e.preventDefault();
              run(shortcut);
              return;
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
            const el = e.currentTarget;
            const next = continueList({
              value,
              start: el.selectionStart,
              end: el.selectionEnd,
            });
            if (next) {
              e.preventDefault();
              pending.current = { start: next.start, end: next.end };
              onChange(next.value);
            }
          }
        }}
        {...props}
      />
    );

  const uploads = <EditorUploads files={files} inline={inline} />;

  if (inline) {
    return (
      <div
        data-slot="markdown-editor"
        data-variant="inline"
        {...files.dragProps}
        className="group/md flex min-w-0 flex-col rounded-md border border-transparent bg-muted/40 transition-colors hover:border-border focus-within:border-ring focus-within:bg-card focus-within:ring-2 focus-within:ring-ring/50 data-dragging:border-dashed data-dragging:border-accent"
      >
        {body}
        {uploads}
        {toolbar}
      </div>
    );
  }

  return (
    <div
      data-slot="markdown-editor"
      {...files.dragProps}
      className="flex min-h-0 flex-1 flex-col gap-2 data-dragging:rounded-md data-dragging:outline-2 data-dragging:outline-dashed data-dragging:outline-accent"
    >
      {toolbar}
      {body}
      {uploads}
    </div>
  );
}

// The uploads still going, and any refused, under the text.
function EditorUploads({
  files,
  inline,
}: {
  readonly files: ReturnType<typeof useEditorFiles>;
  readonly inline: boolean;
}) {
  if (files.uploads.length === 0) return null;
  return (
    <div className={cn(inline && 'px-3 pb-2')}>
      <AttachmentTray files={[]} uploads={files.uploads} onDismiss={files.dismiss} />
    </div>
  );
}
