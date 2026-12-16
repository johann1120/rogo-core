'use client';

// One part of the proposal (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f): its title, its state — **Needs you** while a waiting question
// changes it, **Changed by your answer to Q2** / **by your comment** when the
// latest version changed it — and **Comment**, which goes to the analyst
// pinned to this part. `anchor` is the part's path ('C1.scope', 'understood').

import { type ReactNode, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';
import { Textarea } from '@/shared/components/ui/textarea';
import { cn } from '@/shared/lib/utils';

import type { PartState } from './intake-words';

export interface ProposalPartProps {
  readonly anchor: string;
  readonly title: string;
  readonly state: PartState;
  // Lit while a question hovered or chosen in the conversation changes it.
  readonly lit?: boolean;
  // Absent when the intake is read only.
  readonly onComment?: (anchor: string, text: string) => Promise<void>;
  readonly children: ReactNode;
}

export function partDomId(anchor: string): string {
  return `part-${anchor.replaceAll('.', '-')}`;
}

export function ProposalPart({
  anchor,
  title,
  state,
  lit,
  onComment,
  children,
}: ProposalPartProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const boxId = `${partDomId(anchor)}-comment`;

  const send = async (): Promise<void> => {
    if (onComment === undefined || text.trim() === '') return;
    setSending(true);
    try {
      await onComment(anchor, text.trim());
      setText('');
      setOpen(false);
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      id={partDomId(anchor)}
      aria-label={title}
      className={cn(
        'flex flex-col gap-2 rounded-md p-3 transition-colors',
        lit === true && 'bg-accent/10',
      )}
    >
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {state?.kind === 'needs' && <Pill className="bg-warning/15 text-warning">Needs you</Pill>}
        {state?.kind === 'changed' && (
          <Pill className="bg-info/15 text-info">Changed by {state.by}</Pill>
        )}
        <span className="flex-1" />
        {onComment !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={boxId}
            onClick={() => {
              setOpen((was) => !was);
            }}
          >
            Comment
          </Button>
        )}
      </div>
      {open && (
        <div id={boxId} className="flex flex-col gap-2">
          <Textarea
            aria-label={`Comment on ${title}`}
            placeholder={`What should change in ${title.toLowerCase()}?`}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              Goes to the analyst, pinned to {title}.
            </span>
            <span className="flex-1" />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                setText('');
              }}
            >
              Discard
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={text.trim() === '' || sending}
              onClick={() => {
                void send();
              }}
            >
              Send comment
            </Button>
          </div>
        </div>
      )}
      {children}
    </section>
  );
}
