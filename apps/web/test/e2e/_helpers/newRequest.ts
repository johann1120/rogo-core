import { expect, type Locator, type Page } from '@playwright/test';
import { firstLine, splitLines } from '@rogo/api-schemas/primitives';

import { apiDelete, apiGet, apiPost } from './api';

// Product files one work item with a confirmed area/file selection and starts its intake.
export const CUSTOMER = 'Test Customer';
export const PROJECT = 'Test Project';

interface TenantsResponse {
  data: { clients: { customers: { id: string; name: string }[] }[] };
}

export async function customerId(): Promise<string> {
  const { data } = await apiGet<TenantsResponse>('/api/tenants');
  const found = data.clients.flatMap((c) => c.customers).find((c) => c.name === CUSTOMER);
  if (found === undefined) throw new Error(`no customer named ${CUSTOMER}`);
  return found.id;
}

// The customer, picked in the header, on whatever page is open.
export async function pickCustomer(page: Page): Promise<void> {
  const current = page.getByRole('button', { name: new RegExp(`^Customer: ${CUSTOMER}`) });
  if (await current.isVisible()) return;
  await page.getByRole('button', { name: /^Customer: / }).click();
  await page.getByRole('option', { name: CUSTOMER, exact: true }).click();
  await expect(current).toBeVisible();
}

// Open the full shared Request draft directly from the selected product.
export async function openNewRequest(page: Page): Promise<Locator> {
  await page.goto('/delivery');
  await pickCustomer(page);
  await page.getByRole('link', { name: 'Create work', exact: true }).click();
  await page.waitForURL('**/change-requests/new');
  await expect(
    page.getByRole('dialog', { name: 'Create product work item', exact: true }),
  ).toBeVisible();
  const pane = page.getByRole('region', { name: 'New Request', exact: true });
  await expect(pane).toBeVisible();
  return pane;
}
export async function fillNewRequest(_page: Page, pane: Locator, text: string): Promise<void> {
  const title = firstLine(text);
  const description = splitLines(text).slice(1).join('\n').trim() || title;
  await pane.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await pane.getByLabel("What's needed", { exact: true }).fill(description);
  const project = pane.getByRole('button', { name: 'Project', exact: true });
  await expect(project).toContainText(PROJECT);
}
// After creation, follow the saved work item's link to its automatically-started intake.
export async function createAndOpenIntake(page: Page, pane: Locator): Promise<string> {
  await pane.getByRole('button', { name: /^Create request/ }).click();
  const review = page.getByRole('dialog', { name: 'Review product areas', exact: true });
  await expect(review).toBeVisible();
  await expect(review.getByText('Uncategorized', { exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (reply) =>
      reply.request().method() === 'POST' &&
      /\/api\/product\/products\/[^/]+\/work-items$/.test(new URL(reply.url()).pathname),
  );
  await review.getByRole('button', { name: 'Create work item', exact: true }).click();
  const created = await response;
  expect(created.ok()).toBe(true);
  const { data: item } = (await created.json()) as {
    data: { displayNumber: string; title: string };
  };
  await page.waitForURL(
    (url) => url.pathname === '/work-items' && url.searchParams.get('item') === item.displayNumber,
  );
  await expect(
    page.getByRole('region', { name: `${item.displayNumber} ${item.title}`, exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: /^Intake 1\b/ }).click();
  await page.waitForURL(/\/work-items\/RQ-\d+\/intake\/1$/);
  return item.displayNumber;
}

interface WorkItemRow {
  id: string;
}

interface IntakeRow {
  id: string;
  status: string;
}

// Remove the work items a run filed (their titles carry its stamp), closing
// any intake still open on one first. Best-effort: a leftover is noise in the
// list, never a failure of the run.
export async function removeWorkItems(stamp: string): Promise<void> {
  const customer = await customerId();
  const mine = await apiGet<{ data: WorkItemRow[] }>(
    `/api/work-items?customerId=${customer}&status=todo,in_progress,done,canceled&q=${encodeURIComponent(stamp)}`,
  );
  const settled = async (work: Promise<unknown>): Promise<void> => {
    try {
      await work;
    } catch {
      // best-effort cleanup
    }
  };
  for (const item of mine.data) {
    const intakes = await apiGet<{ data: IntakeRow[] }>(
      `/api/cr-intake/intakes?customerId=${customer}&workItemId=${item.id}`,
    ).catch(() => ({ data: [] as IntakeRow[] }));
    for (const intake of intakes.data) {
      if (['approved', 'closed', 'cancelled', 'failed'].includes(intake.status)) continue;
      await settled(
        apiPost(`/api/cr-intake/intakes/${intake.id}/cancel`, { customerId: customer }),
      );
    }
    await settled(apiDelete(`/api/work-items/${item.id}?customerId=${customer}`));
  }
}
