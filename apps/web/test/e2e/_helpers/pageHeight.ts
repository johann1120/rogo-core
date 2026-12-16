import type { Locator, Page } from '@playwright/test';

import { psqlExec, psqlQuery } from './api';
import { seedDraftProjections } from './crState';

/** Fonts can change wrapping; require 500ms of steady document height after them. */
export async function waitForSteadyHeight(page: Page): Promise<void> {
  await page.locator('main > :last-child').waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    const root = document.documentElement;
    let height = root.scrollHeight;
    let steadySince = performance.now();
    const started = steadySince;
    while (performance.now() - started < 10_000) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      if (root.scrollHeight !== height) {
        height = root.scrollHeight;
        steadySince = performance.now();
      }
      if (performance.now() - steadySince >= 500) return;
    }
    throw new Error('Document height did not settle within 10s');
  });
}

export function fittedPage(page: Page): Locator {
  return page.locator('main > [data-slot="fitted-page"]');
}

export function fittedRegion(page: Page): Locator {
  return fittedPage(page).locator('[data-fitted-region]');
}

export async function documentOverflow(page: Page): Promise<number> {
  await waitForSteadyHeight(page);
  return page.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
  );
}

/** Document coordinates, so the reading is also useful after scrolling. */
export async function bottomEdge(page: Page, element: Locator): Promise<number> {
  await waitForSteadyHeight(page);
  return element.evaluate((node) => node.getBoundingClientRect().bottom + window.scrollY);
}

/** Positive space below flow content is unexplained layout overflow. */
export async function flowPageGap(page: Page): Promise<number> {
  await waitForSteadyHeight(page);
  return page.locator('main').evaluate((main) => {
    const last = main.lastElementChild;
    if (last === null) throw new Error('Main has no content');
    const contentBottom = last.getBoundingClientRect().bottom + window.scrollY;
    return (
      document.documentElement.scrollHeight -
      (contentBottom + Number.parseFloat(getComputedStyle(main).paddingBottom))
    );
  });
}

export async function elementHeight(page: Page, element: Locator): Promise<number> {
  await waitForSteadyHeight(page);
  return element.evaluate((node) => node.getBoundingClientRect().height);
}

export async function elementOverflow(page: Page, element: Locator): Promise<number> {
  await waitForSteadyHeight(page);
  return element.evaluate((node) => node.scrollHeight - node.clientHeight);
}

// Drafts without a work item are ready and appear in the default pipeline.
// This range is separate from workflow-graph (990_301) and long-content (990_600+).
export function seedInFlightRows(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error('The page-height fixture requires 1–100 rows');
  }
  psqlExec(
    `INSERT INTO change_requests.change_requests (id, repository_id, title, status, cr_number, slug, target_branch, metadata, created_at, updated_at)
    SELECT gen_random_uuid(), r.id, 'page-height ' || n, 'draft', 990500 + n,
      'page-height-' || n, 'develop', '{}', now() + n * interval '1 millisecond', now()
    FROM (SELECT id FROM organization.repositories WHERE name = 'sample-repo' ORDER BY created_at LIMIT 1) r,
      generate_series(0, ${String(count - 1)}) n`.replaceAll('\n', ' '),
  );
  seedDraftProjections(
    psqlQuery(
      'SELECT id FROM change_requests.change_requests WHERE cr_number BETWEEN 990500 AND 990599',
    ).rows.map((row) => {
      const id = row['_0'];
      if (id === undefined) throw new Error('The page-height fixture has no CR ID');
      return id;
    }),
  );
}

export function deleteSeededRows(): void {
  psqlExec('DELETE FROM change_requests.change_requests WHERE cr_number BETWEEN 990500 AND 990599');
}
