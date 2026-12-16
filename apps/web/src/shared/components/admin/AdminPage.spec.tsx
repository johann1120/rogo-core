// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Button } from '@/shared/components/ui/button';

import { AdminPage } from './AdminPage';

afterEach(cleanup);

describe('AdminPage', () => {
  it('help mode puts the purpose behind the help button, not on the page', () => {
    render(
      <AdminPage title="Activities" purpose="Who works each activity" purposeAsHelp>
        content
      </AdminPage>,
    );
    expect(screen.queryByText('Who works each activity')).toBeNull();
    expect(screen.getByRole('button', { name: 'About this page' })).toBeTruthy();
  });

  it('explicit false shows the purpose on the page, with no help button', () => {
    render(
      <AdminPage title="Activities" purpose="Who works each activity" purposeAsHelp={false}>
        content
      </AdminPage>,
    );
    expect(screen.getByText('Who works each activity')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'About this page' })).toBeNull();
  });

  it('renders the title, the purpose line, and the primary action slot', () => {
    render(
      <AdminPage title="Activities" purpose="Who works each activity" action={<Button>New</Button>}>
        content
      </AdminPage>,
    );
    expect(screen.getByRole('heading', { name: 'Activities' })).toBeTruthy();
    expect(screen.getByText('Who works each activity')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New' })).toBeTruthy();
    expect(screen.getByText('content')).toBeTruthy();
  });
});
