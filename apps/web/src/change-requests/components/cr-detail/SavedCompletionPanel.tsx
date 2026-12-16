import { renderSavedCompletion, savedCompletionOf } from '@rogo/api-schemas';

import { Disclosure } from '@/shared/components/ui/disclosure';

export function SavedCompletionPanel({
  output,
  referenced,
}: {
  readonly output: unknown;
  readonly referenced?: ReadonlyMap<string, unknown>;
}) {
  const text = renderSavedCompletion(savedCompletionOf(output, referenced));
  if (text === '') return null;
  return (
    <section aria-label="Completion" className="mt-3 rounded border p-3 text-sm">
      <Disclosure summary={<h3 className="inline font-medium">Completion</h3>}>
        <p className="mt-2 whitespace-pre-line break-words">{text}</p>
      </Disclosure>
    </section>
  );
}
