// The CR assistant's old opener (conversation-windows-and-detail-level 4.1), kept as an address:
// "Ask about this CR" is the Ask framework's `cr` start now (_plans/intake-reruns-and-ask-about-
// intake.md, 4.7), opened at `/conversations/assist/cr/<crId>`. A bookmark or an open window of
// the old address lands there.

import { redirect } from 'next/navigation';

import { askOpenerPath } from '@/agent-execution/components/assist/askRef';

interface PageProps {
  readonly params: Promise<{ readonly crId: string }>;
}

export default async function CrAssistOpenerRedirect({ params }: PageProps) {
  const { crId } = await params;
  redirect(askOpenerPath({ kind: 'cr', subjectId: crId }));
}
