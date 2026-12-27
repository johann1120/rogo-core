// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FastCell } from './FastCell';

const { setAgentFastAction, refresh } = vi.hoisted(() => ({
  setAgentFastAction: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('./actions', () => ({ setAgentFastAction }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  setAgentFastAction.mockReset();
  refresh.mockClear();
});

const ID = '00000000-0000-4000-8000-000000000049';

describe('FastCell', () => {
  it('is off for an agent that states nothing, and saves a tick', async () => {
    setAgentFastAction.mockResolvedValue({ error: null });
    render(<FastCell agent={{ id: ID }} use="main" />);
    const box = screen.getByRole<HTMLInputElement>('checkbox');
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    expect(setAgentFastAction).toHaveBeenCalledWith(ID, true);
  });

  it('shows why the api refused, and stays usable', async () => {
    setAgentFastAction.mockResolvedValue({ error: 'An agent with these attributes exists.' });
    render(<FastCell agent={{ id: ID, fast: true }} use="main" />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(await screen.findByText('An agent with these attributes exists.')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(false);
  });

  it('says when only the fallback uses it, and shows a dash when nothing does', () => {
    const { rerender } = render(<FastCell agent={{ id: ID }} use="fallback" />);
    expect(screen.getByText('Fallback only')).toBeTruthy();
    rerender(<FastCell agent={{ id: ID }} use="none" />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('—')).toBeTruthy();
  });
});
