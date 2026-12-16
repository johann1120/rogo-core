// @vitest-environment jsdom

// The turn cap on the Agents roster (_plans/agent-run-caps-as-settings.md, 3.3): the cap the
// agent's runs are held to at global scope, in its setting's unit, linked to that setting's field
// on /settings; nothing for an agent with no cap.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { settingFieldId } from '../../(platform)/settings/settingsModel';
import { TurnCapNote } from './TurnCapNote';

afterEach(() => {
  cleanup();
});

describe('TurnCapNote', () => {
  it('links a headless Claude Code cap to its global setting field', () => {
    render(<TurnCapNote maxTurns={1000} setting="harnesses.headless.maxTurns" />);
    const link = screen.getByRole('link', { name: '≤ 1000 model turns' });
    expect(link.getAttribute('href')).toBe(
      '/settings#setting-global-all-harnesses-headless-maxTurns',
    );
    expect(link.getAttribute('href')).toBe(
      `/settings#${settingFieldId('harnesses.headless.maxTurns', { level: 'global', id: null })}`,
    );
  });

  it('words a tool-call cap as tool calls', () => {
    render(<TurnCapNote maxTurns={250} setting="sessions.maxToolCalls" />);
    const link = screen.getByRole('link', { name: '≤ 250 tool calls' });
    expect(link.getAttribute('href')).toBe('/settings#setting-global-all-sessions-maxToolCalls');
  });

  it('shows nothing for an agent with no cap', () => {
    const { container } = render(<TurnCapNote maxTurns={null} setting={null} />);
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('link')).toBeNull();
  });
});
