// The user a component spec drives (`@testing-library/user-event`), set up once for every spec:
// with `delay: null`, so typing and clicking do not wait a macrotask between events. Each wait
// re-rendered the component under test for nothing, and a spec that types into a large form spent
// most of its time there (_plans/check-speed-and-test-grooming.md). A spec that needs something
// else (fake timers' `advanceTimers`, a real delay) passes its own options; they win.

import userEvent from '@testing-library/user-event';

type Options = Parameters<typeof userEvent.setup>[0];

/** `userEvent.setup` with no delay between events, unless `options` says otherwise. */
export function setupUser(options: Options = {}): ReturnType<typeof userEvent.setup> {
  return userEvent.setup({ delay: null, ...options });
}
