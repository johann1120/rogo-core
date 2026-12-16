// The two pieces of chrome an atomic (non-word-diffed) block wears: the banner
// that says it moved, and the disclosure holding what it used to say. Shared
// by the code and mermaid blocks so "changed" looks the same in both.

import { Banner } from '@/shared/components/ui/banner';
import { Disclosure } from '@/shared/components/ui/disclosure';

export function ChangedBanner({ label }: { readonly label: string }) {
  return (
    <Banner tone="warning" className="rounded-sm px-2 py-1">
      {label}
    </Banner>
  );
}

export function PreviousText({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <Disclosure className="text-xs" summaryClassName="text-muted-foreground" summary={label}>
      <pre className="mt-2 overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-5 text-muted-foreground">
        {text}
      </pre>
    </Disclosure>
  );
}
