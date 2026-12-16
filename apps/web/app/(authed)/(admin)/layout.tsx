import type { ReactNode } from 'react';

import { AdminTabs } from '@/shared/components/admin/AdminTabs';

// The Admin section: Org, Activities, Agents, Providers, Subscriptions and
// Systems behind one header link, switched by the tab bar. A route group, so
// no URL changes.
export default function AdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="flex flex-col gap-4">
      <AdminTabs />
      {children}
    </div>
  );
}
