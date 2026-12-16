// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { RequirementRefs } from './RequirementRefs';

afterEach(cleanup);

describe('RequirementRefs', () => {
  it('renders nothing for no ids', () => {
    const { container } = render(<RequirementRefs ids={[]} />);
    expect(container.textContent).toBe('');
  });

  it('renders one chip per id, inert without a snapshot', () => {
    render(<RequirementRefs ids={['R1', 'R2']} />);
    const refs = screen.getByTestId('requirement-refs');
    expect(refs.textContent).toBe('R1R2');
    expect(refs.querySelectorAll('button')).toHaveLength(0);
  });

  it('tolerates the same id twice', () => {
    render(<RequirementRefs ids={['R1', 'R1']} />);
    expect(screen.getByTestId('requirement-refs').textContent).toBe('R1R1');
  });
});
