// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createContext, useContext, useState } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '@/shared/components/ui/button';
import { PageMenu, PageMenuProvider, PageMenuSlot } from './PageMenu';

const PageContext = createContext('outside page');
function Controls() {
  const title = useContext(PageContext),
    [count, setCount] = useState(0);
  return (
    <Button
      onClick={() => {
        setCount(count + 1);
      }}
    >
      {title}: {count}
    </Button>
  );
}
function App({ show = true }: { readonly show?: boolean }) {
  return (
    <PageMenuProvider>
      <header>
        <PageMenuSlot />
      </header>
      <main>
        {show ? (
          <PageContext.Provider value="Delivery">
            <PageMenu>
              <Controls />
            </PageMenu>
          </PageContext.Provider>
        ) : null}
      </main>
    </PageMenuProvider>
  );
}
afterEach(cleanup);
it('renders page controls in the header while retaining their context and state', async () => {
  render(<App />);
  const button = screen.getByRole('button', { name: 'Delivery: 0' });
  expect(button.closest('header')).not.toBeNull();
  expect(button.closest('main')).toBeNull();
  await userEvent.click(button);
  expect(screen.getByRole('button', { name: 'Delivery: 1' })).toBeTruthy();
});
it('removes a page contribution when navigating away', () => {
  const rendered = render(<App />);
  expect(screen.getByRole('button', { name: 'Delivery: 0' })).toBeTruthy();
  rendered.rerender(<App show={false} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(document.querySelector('[data-slot="page-menu"]')?.childNodes).toHaveLength(0);
});
it('hydrates without a DOM lookup or a server/client mismatch', () => {
  const container = document.createElement('div');
  container.innerHTML = renderToString(<App />);
  document.body.append(container);
  expect(container.querySelector('button')).toBeNull();
  const recovered = vi.fn();
  render(<App />, { container, hydrate: true, onRecoverableError: recovered });
  expect(screen.getByRole('button', { name: 'Delivery: 0' }).closest('header')).not.toBeNull();
  expect(recovered).not.toHaveBeenCalled();
});
