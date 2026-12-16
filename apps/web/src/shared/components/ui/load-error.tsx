import { errorMessage } from '@rogo/api-schemas/primitives';
import type { ComponentProps } from 'react';

import { Banner } from '@/shared/components/ui/banner';

// The one "this page could not load" block (failures-always-visible 3.3): a
// read that failed is an error on screen, with why — never a 404, never an
// empty list, never "add a client". A 404 is still `notFound()`, and an
// expired session still redirects to sign-in; this is everything else.
function LoadError({
  what,
  error,
  ...props
}: {
  // What could not load: "this change request", "the dashboard".
  readonly what: string;
  readonly error: unknown;
} & Omit<ComponentProps<'div'>, 'children'>) {
  return (
    <Banner tone="destructive" role="alert" data-testid="load-error" {...props}>
      <p className="font-medium">{`Could not load ${what}.`}</p>
      <p>{loadErrorMessage(error)}</p>
    </Banner>
  );
}

// The reason a read failed, as one line: a thrown string is a reason too; nothing else is.
function loadErrorMessage(error: unknown): string {
  return (
    errorMessage(error, typeof error === 'string' ? error : '') || 'The server did not answer.'
  );
}

export { LoadError, loadErrorMessage };
