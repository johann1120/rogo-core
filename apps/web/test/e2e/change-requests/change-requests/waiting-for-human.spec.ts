import { expect, test } from '@playwright/test';

import { apiDelete, apiGet, apiPost, psqlQuery } from '../../_helpers/api';
import { type DemoRepo, setupDemoRepo } from '../../_helpers/demoRepo';
import { documentOverflow } from '../../_helpers/pageHeight';
import { API_URL } from '../../_helpers/stack';
import { waitForCrStatus, waitForOpenTicket } from '../../_helpers/waitFor';

// Phase 9 — the Waiting-for-human actions on the CR detail page, on a REAL CR.
//
// Git-derived done-ness delivers a human verdict by committing a file into the
// CR's worktree, so a ticket row inserted by hand (no worktree, no step folder)
// can no longer be resolved. Instead this drives the real pipeline: a demo
// repo, `integration_review` assigned to the seeded `human` agent at
// repository scope, and the all-Null pipeline runs the CR up to the
// integration review, where it parks on the human ticket. The integration
// review is where a person decides on a change request, on every environment.
// Integrate then resolves through the real endpoint and the CR runs on to
// `completed`.

interface Agent {
  id: string;
  type: string;
}

async function humanAgentId(): Promise<string> {
  const { data } = await apiGet<{ data: Agent[] }>('/api/agents?limit=100');
  const agent = data.find((a) => a.type === 'human');
  if (!agent) throw new Error('human agent not seeded');
  return agent.id;
}

async function assignToHuman(repoId: string, activityType: string, agentId: string): Promise<void> {
  const res = await fetch(`${API_URL}/api/activity-assignments`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ activityType, agentId, scopeLevel: 'repository', scopeId: repoId }),
  });
  if (!res.ok) throw new Error(`assign ${activityType}→human → ${String(res.status)}`);
}

// One CR for the file, in order: the last test resolves the ticket.
test.describe.configure({ mode: 'serial', timeout: 180_000 });

test.describe('/change-requests/:id — Waiting-for-human panel', () => {
  let repo: DemoRepo;
  let crId = '';
  let ticketId = '';

  test.beforeAll(async () => {
    repo = await setupDemoRepo('wfh');
    await assignToHuman(repo.id, 'integration_review', await humanAgentId());
    // Made with its intake result (`/dev/change-requests`): from stage 2's
    // chunk 4c that is the only CR that starts.
    const created = await apiPost<{ data: { id: string } }>('/api/dev/change-requests', {
      repositoryId: repo.id,
      title: 'waiting-for-human demo',
      requirements: '# waiting-for-human demo\n',
    });
    crId = created.data.id;
    await apiPost(`/api/change-requests/${crId}/start`, {});
    ticketId = (await waitForOpenTicket(crId, 'integration_review', { timeoutMs: 150_000 })).id;
  });

  test.afterAll(async () => {
    if (crId !== '') await apiDelete(`/api/change-requests/${crId}`);
    await repo.cleanup();
  });

  test('renders the parked step with the actions it owes a human reviewer', async ({ page }) => {
    await page.goto(`/change-requests/${crId}`);
    // The parked step is pre-selected; its card carries the ticket's actions.
    await expect(page.getByRole('complementary', { name: 'Detail' })).toContainText(
      'Integration Review',
    );
    // The card opens on its Summary tab, and the ticket's ask and actions are there.
    const card = page.getByTestId('step-card');
    await expect(card.getByTestId('step-tab-summary')).toHaveAttribute('aria-current', 'true');
    const panel = card.getByTestId('step-summary').getByTestId('waiting-for-you');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Waiting for you');
    // The integration review's person → Integrate / Decline buttons (no session, no editor path).
    await expect(panel.getByRole('button', { name: 'Integrate', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Decline', exact: true })).toBeVisible();
  });

  test('an awaiting-human park reads as "waiting for you", not a worktree blocker', async ({
    page,
  }) => {
    await page.goto(`/change-requests/${crId}`);
    // The CR row is parked, but an open ticket means it is waiting on the
    // human — the operator-blocker banner and its Resume would both be lies.
    // Scope to the CR status chip: the banner below it says "Waiting for you"
    // (loose match ambiguous) AND the git-derived step-state chip
    // (`data-testid="step-state"`) renders the SAME exact text, so `exact`
    // alone is strict-mode-ambiguous too. The `<Pill>` is the status chip.
    await expect(
      page.locator('[data-slot="pill"]').getByText('waiting for you', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Fix it in the worktree')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeHidden();
  });

  // high-level-design 8.1: the Null design carries a high-level design, in the header's More menu.
  test('opens the design’s high-level design from the header’s More menu', async ({ page }) => {
    await page.goto(`/change-requests/${crId}`);
    await page.getByTestId('cr-more-actions').click();
    await page.getByRole('menuitem', { name: 'High-level design' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('’s high-level design');
    const design = dialog.getByRole('article', { name: 'High-level design' });
    await expect(design).toBeVisible();
    await expect(design.getByTestId('hld-profile')).toBeVisible();
    // Either Null scenario's headline: the full design's or the minimal one's.
    await expect(design).toContainText(/second arithmetic operation|summary line is reworded/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
  });

  test('the session bar fits collapsed and stays visible when expanded', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/change-requests/${crId}?view=pipeline`);
    const bar = page.getByTestId('session-peek');
    await expect(bar).toBeInViewport();
    expect(await documentOverflow(page)).toBeLessThanOrEqual(1);
    const collapsed = await bar.boundingBox();
    expect(collapsed).not.toBeNull();
    expect(collapsed?.y).toBeGreaterThanOrEqual(0);
    expect((collapsed?.y ?? 900) + (collapsed?.height ?? 900)).toBeLessThanOrEqual(901);
    await page.getByTestId('session-peek-toggle').click();
    expect(await documentOverflow(page)).toBeGreaterThan(1);
    await expect(bar).toBeInViewport();
    const bounds = await bar.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds?.y).toBeGreaterThanOrEqual(0);
    expect((bounds?.y ?? 900) + (bounds?.height ?? 900)).toBeLessThanOrEqual(901);
  });

  test('clicking Integrate resolves the ticket through the real resolve endpoint', async ({
    page,
  }) => {
    await page.goto(`/change-requests/${crId}`);
    await page.getByRole('button', { name: 'Integrate', exact: true }).click();
    // The verdict file is committed into the step folder and the ticket is
    // resolved before the workflow is signalled…
    await expect
      .poll(
        () =>
          psqlQuery(
            `SELECT status FROM agent_execution.interactive_tickets WHERE id = '${ticketId}'`,
          ).rows[0]?.['_0'],
        { timeout: 20_000 },
      )
      .toBe('resolved');
    // …and the signal wakes the step: the closer runs and the CR completes.
    await waitForCrStatus(crId, 'completed', { timeoutMs: 120_000 });
  });
});
