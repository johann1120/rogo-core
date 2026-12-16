// @vitest-environment jsdom

// `product › project`, the product named only when the customer has several;
// a project the customer no longer has reads "removed project" (decision 12).

import type { ChoiceProduct } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { OrgPath, OrgPaths } from './OrgPath';

afterEach(cleanup);

const PLATFORM: ChoiceProduct = {
  id: 'prod-platform',
  name: 'Rogo Platform',
  projects: [
    { id: 'pj-pipeline', name: 'Pipeline', repositories: [{ id: 'r1', name: 'rogo-mvp' }] },
    { id: 'pj-admin', name: 'Admin', repositories: [{ id: 'r2', name: 'rogo-admin' }] },
  ],
};
const SITE: ChoiceProduct = {
  id: 'prod-site',
  name: 'Website',
  projects: [{ id: 'pj-landing', name: 'Landing', repositories: [] }],
};

describe('OrgPath', () => {
  it('names the project alone when the customer has one product', () => {
    const { container } = render(<OrgPath products={[PLATFORM]} projectId="pj-pipeline" />);
    expect(container.textContent).toBe('Pipeline');
    // The full path is still there on hover.
    expect(screen.getByTitle('Rogo Platform › Pipeline')).toBeTruthy();
  });

  it('names the product first when the customer has several', () => {
    const { container } = render(<OrgPath products={[PLATFORM, SITE]} projectId="pj-landing" />);
    expect(container.textContent).toBe('Website›Landing');
    expect(screen.getByText('›').getAttribute('aria-hidden')).toBe('true');
  });

  it('reads "removed project" for a project the customer no longer has', () => {
    render(<OrgPath products={[PLATFORM, SITE]} projectId="pj-gone" />);
    const removed = screen.getByText('removed project');
    expect(removed.className).toContain('text-warning');
    expect(removed.getAttribute('title')).toMatch(/until you remove it/);
  });
});

describe('OrgPaths', () => {
  it('shows every path', () => {
    render(<OrgPaths products={[PLATFORM, SITE]} projectIds={['pj-pipeline', 'pj-landing']} />);
    expect(screen.getByTitle('Rogo Platform › Pipeline')).toBeTruthy();
    expect(screen.getByTitle('Website › Landing')).toBeTruthy();
  });

  it('shows a dash for none', () => {
    const { container } = render(<OrgPaths products={[PLATFORM]} projectIds={[]} />);
    expect(container.textContent).toBe('—');
  });

  it('compact: the first path and +n, every path on hover', () => {
    const { container } = render(
      <OrgPaths
        compact
        products={[PLATFORM, SITE]}
        projectIds={['pj-pipeline', 'pj-landing', 'pj-gone']}
      />,
    );
    expect(container.textContent).toBe('Rogo Platform›Pipeline+2');
    expect(
      screen.getByTitle('Rogo Platform › Pipeline, Website › Landing, removed project'),
    ).toBeTruthy();
  });

  it('compact with one project has no count', () => {
    const { container } = render(
      <OrgPaths compact products={[PLATFORM]} projectIds={['pj-admin']} />,
    );
    expect(container.textContent).toBe('Admin');
  });
});
