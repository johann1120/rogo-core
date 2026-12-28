import type { ToolCallItem } from '@/agent-execution/components/agent-session/projection';
import { Banner } from '@/shared/components/ui/banner';
import { Disclosure } from '@/shared/components/ui/disclosure';

export function RefusedSubmit({ item }: { readonly item: ToolCallItem }) {
  const reason = item.output?.trim() ?? '';
  return (
    <Banner tone="warning" data-testid="refused-submit">
      <p className="font-medium">Rogo refused the analyst’s submit</p>
      {reason === '' ? (
        <p>No reason was given</p>
      ) : (
        <Disclosure summary="Why">
          <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words">{reason}</p>
        </Disclosure>
      )}
    </Banner>
  );
}
