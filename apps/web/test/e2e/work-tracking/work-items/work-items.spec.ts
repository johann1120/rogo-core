// Work Items smoke (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3, "Tests"): pick the customer in the header; add an Initiative, then
// an Epic from its "Add epic"; add a Request; filter by type; set the
// Request's status from its row; edit the Request in the pane, save, then
// delete it; reload, and the customer (and the list's filters) are
// remembered. A Bug's proposed fix (_plans/work-item-kind-fields.md, 2.5):
// written on create, there after a reload, edited, and the edit there when
// the Bug is opened again. Driven by role and label, as a person would.
//
// Every title carries this run's stamp, so the run finds its own work items
// among whatever earlier runs left, and removes them when it is done.

import { expect, type Locator, type Page, test } from '@playwright/test';

import { apiDelete, apiGet } from '../../_helpers/api';
import { customerId, pickCustomer } from '../../_helpers/newRequest';

const RUN = String(Date.now());
const INITIATIVE = `Audit trail ${RUN}`;
const EPIC = `Evidence events ${RUN}`;
const REQUEST = `Reopen a change request ${RUN}`;
const RENAMED = `Reopen a canceled change request ${RUN}`;
const BUG = `Facts are lost when the worker restarts ${RUN}`;
const FIX = 'Flush the outbox before the worker exits.';
const EDITED_FIX = 'Drain the outbox on SIGTERM, then exit.';

interface ListResponse {
  data: { id: string }[];
}

// The row whose title link is this title.
function rowOf(page: Page, title: string): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: title, exact: true }) });
}

async function displayNumberOf(row: Locator): Promise<string> {
  const label = await row.getAttribute('aria-label');
  const number = label?.split(' ')[0];
  if (number === undefined || number === '') throw new Error('the row has no number');
  return number;
}

// A single-project picker left empty takes the first project there is.
async function ensureProject(pane: Locator, page: Page): Promise<void> {
  const empty = pane.getByText('Choose a project', { exact: true });
  if (!(await empty.isVisible())) return;
  await empty.click();
  await page.getByRole('option', { name: /Test Project/ }).click();
}

test.describe('/work-items', () => {
  test.afterAll(async () => {
    const id = await customerId();
    const mine = await apiGet<ListResponse>(
      `/api/work-items?customerId=${id}&status=todo,in_progress,done,canceled&q=${RUN}`,
    );
    for (const item of mine.data) {
      await apiDelete(`/api/work-items/${item.id}?customerId=${id}`);
    }
  });

  test('plan, filter, change and delete work, and come back to it', async ({ page }) => {
    await page.goto('/work-items');

    // 1. The customer, picked in the header.
    await pickCustomer(page);
    await expect(page.getByRole('heading', { name: 'Work items', exact: true })).toBeVisible();

    // 2. An Initiative from New…
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Initiative/ }).click();
    const newInitiative = page.getByRole('region', { name: 'New initiative' });
    await newInitiative.getByRole('textbox', { name: 'Title' }).fill(INITIATIVE);
    await newInitiative
      .getByLabel('Outcome', { exact: true })
      .fill('Every change leaves evidence.');
    await newInitiative.getByRole('button', { name: /^Create initiative/ }).click();
    const initiative = rowOf(page, INITIATIVE);
    await expect(initiative).toBeVisible();
    const initiativeNumber = await displayNumberOf(initiative);

    // …then an Epic from its "Add epic", the Initiative pane's main action, top right.
    await page
      .getByRole('region', { name: `${initiativeNumber} ${INITIATIVE}` })
      .getByRole('button', { name: 'Add epic', exact: true })
      .click();
    const newEpic = page.getByRole('region', { name: 'New epic' });
    await newEpic.getByRole('textbox', { name: 'Title' }).fill(EPIC);
    await newEpic.getByLabel('Goal', { exact: true }).fill('The pipeline records what it did.');
    if (await newEpic.getByText('Choose projects', { exact: true }).isVisible()) {
      await newEpic.getByText('Choose projects', { exact: true }).click();
      await page.getByRole('option', { name: /Test Project/ }).click();
      await page.keyboard.press('Escape');
    }
    await newEpic.getByRole('button', { name: /^Create epic/ }).click();
    const epic = rowOf(page, EPIC);
    await expect(epic).toBeVisible();
    await expect(epic).toHaveAttribute('aria-level', '3');

    // 3. A Request.
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Request/ }).click();
    const newRequest = page.getByRole('region', { name: 'New request' });
    await newRequest.getByRole('textbox', { name: 'Title' }).fill(REQUEST);
    await newRequest
      .getByLabel("What's needed", { exact: true })
      .fill('An operator who cancels by mistake can bring it back.');
    await ensureProject(newRequest, page);
    await newRequest.getByRole('button', { name: /^Create request/ }).click();
    const request = rowOf(page, REQUEST);
    await expect(request).toBeVisible();
    const requestNumber = await displayNumberOf(request);

    // 4. Filtered by type: the Request stays, the Initiative goes.
    await page.getByRole('button', { name: 'Type', exact: true }).click();
    await page.getByRole('option', { name: /^Request/ }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Type: Request' })).toBeVisible();
    await expect(rowOf(page, INITIATIVE)).toHaveCount(0);
    await expect(request).toBeVisible();

    // 5. Its status, from its row.
    await request.getByRole('button', { name: 'To Do' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'In Progress' }).click();
    await expect(request.getByRole('button', { name: 'In Progress' })).toBeVisible();

    // 6. Edited in the pane and saved…
    await request.getByRole('link', { name: REQUEST }).click();
    const pane = page.getByRole('region', { name: `${requestNumber} ${REQUEST}` });
    await pane.getByRole('textbox', { name: 'Title' }).fill(RENAMED);
    await pane.getByRole('button', { name: /^Save/ }).click();
    await expect(rowOf(page, RENAMED)).toBeVisible();

    // …then deleted.
    const saved = page.getByRole('region', { name: `${requestNumber} ${RENAMED}` });
    await saved.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: /^Delete request/ }).click();
    await page.getByRole('button', { name: `Delete ${requestNumber}`, exact: true }).click();
    await expect(rowOf(page, RENAMED)).toHaveCount(0);
    await expect(saved).toHaveCount(0);

    // 7. After a reload the customer is the one picked, and the list opens on
    //    the filters it was left with.
    await page.reload();
    await expect(page.getByRole('button', { name: /^Customer: Test Customer/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Type: Request' })).toBeVisible();
  });

  test('a Bug keeps its proposed fix through a reload and an edit', async ({ page }) => {
    await page.goto('/work-items');
    await pickCustomer(page);
    await expect(page.getByRole('heading', { name: 'Work items', exact: true })).toBeVisible();

    // 1. A Bug, its proposed fix added from behind its "+ Proposed fix" fold.
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Bug/ }).click();
    const newBug = page.getByRole('region', { name: 'New bug' });
    await newBug.getByRole('textbox', { name: 'Title' }).fill(BUG);
    await newBug
      .getByLabel('What happened', { exact: true })
      .fill('After a restart the facts never reach the audit record.');
    await newBug
      .getByLabel('What should happen', { exact: true })
      .fill('Every fact reaches the audit record once.');
    await newBug.getByRole('button', { name: 'Proposed fix', exact: true }).click();
    await newBug.getByLabel('Proposed fix', { exact: true }).fill(FIX);
    await ensureProject(newBug, page);
    await newBug.getByRole('button', { name: /^Create bug/ }).click();
    const bug = rowOf(page, BUG);
    await expect(bug).toBeVisible();
    const bugNumber = await displayNumberOf(bug);

    // 2. After a reload the open Bug shows it, unfolded, and an edit of it is saved.
    await page.reload();
    const pane = page.getByRole('region', { name: `${bugNumber} ${BUG}` });
    const proposedFix = pane.getByLabel('Proposed fix', { exact: true });
    await expect(proposedFix).toHaveValue(FIX);
    await proposedFix.fill(EDITED_FIX);
    await pane.getByRole('button', { name: /^Save/ }).click();
    await expect(pane.getByText('Saved', { exact: true })).toBeVisible();

    // 3. Closed, the page reloaded, and the Bug opened again: the edit is what it says.
    await pane.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(pane).toHaveCount(0);
    await page.reload();
    await rowOf(page, BUG).getByRole('link', { name: BUG }).click();
    await expect(
      page
        .getByRole('region', { name: `${bugNumber} ${BUG}` })
        .getByLabel('Proposed fix', { exact: true }),
    ).toHaveValue(EDITED_FIX);
  });
});
