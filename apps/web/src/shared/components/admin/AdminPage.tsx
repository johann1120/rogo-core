import type { ReactNode } from 'react';
import { PageHeader } from '@/shared/components/ui/page-header';
import { PageHelp } from '@/shared/components/ui/page-help';

// The chrome the admin pages use: the page header every page has
// (`PageHeader`: title, purpose below it or behind help with purposeAsHelp,
// and the actions top right), in the
// same frame as every other page. No sub-nav (admin-ui-execution-and-defaults
// Phase 10) — Agents and Profiles were folded into this one page, so there is
// nothing left to switch between.
export function AdminPage({
  title,
  purpose,
  purposeAsHelp = false,
  action,
  children,
}: {
  readonly title: string;
  readonly purpose: string;
  readonly purposeAsHelp?: boolean;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={title}
        {...(purposeAsHelp
          ? { meta: <PageHelp text={purpose} />, wrapTitle: false }
          : { description: purpose })}
        actions={action}
      />
      <div>{children}</div>
    </div>
  );
}
