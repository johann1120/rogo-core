// The Admin section's pages, in tab order. Their URLs stay top-level
// (`/agents`, not `/admin/agents`): the system-status fixes, the e2e specs and
// `revalidatePath` all name them, and the `(admin)` route group shares the tab
// bar without moving a single URL. A plain module, not the client tab bar, so
// the server header can read it too.
export const ADMIN_TABS = [
  { href: '/org', label: 'Org' },
  { href: '/activities', label: 'Activities' },
  { href: '/agents', label: 'Agents' },
  { href: '/providers', label: 'Providers' },
  // The model each place that calls one directly asks (_plans/jev/jev-pilots-implementation.md 2.12).
  { href: '/model-uses', label: 'Model uses' },
  { href: '/subscriptions', label: 'Subscriptions' },
  { href: '/systems', label: 'Systems' },
  // Every declared setting, per scope (_plans/settings-registry/settings-registry.md, 4.2).
  { href: '/settings', label: 'Settings' },
] as const;

export const ADMIN_PATHS: readonly string[] = ADMIN_TABS.map((tab) => tab.href);
