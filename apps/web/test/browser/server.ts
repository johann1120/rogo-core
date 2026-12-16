// A server page's tree, rendered as the server would before it reaches the browser: every async
// (server) component in it awaited, so what is left for the spec to render is client markup. A
// sync component is left to React — it may be a client component, and calls hooks.

import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';

type AsyncComponent = (props: unknown) => Promise<ReactNode>;

function isAsyncComponent(type: unknown): type is AsyncComponent {
  return typeof type === 'function' && type.constructor.name === 'AsyncFunction';
}

export async function serverRender(node: ReactNode | Promise<ReactNode>): Promise<ReactNode> {
  const awaited = await node;
  if (Array.isArray(awaited))
    return Promise.all(awaited.map((child) => serverRender(child as ReactNode)));
  if (!isValidElement(awaited)) return awaited;
  const element = awaited as ReactElement<{ children?: ReactNode }>;
  if (isAsyncComponent(element.type)) {
    const rendered = await serverRender(element.type(element.props));
    // The key it had in its list stays with what it rendered.
    return element.key !== null && isValidElement(rendered)
      ? cloneElement(rendered, { key: element.key })
      : rendered;
  }
  const { children } = element.props;
  if (children === undefined) return element;
  // Spread, as JSX passed them: an array given as one child would read as a list needing keys.
  return Array.isArray(children)
    ? cloneElement(
        element,
        undefined,
        ...(await Promise.all(children.map((child) => serverRender(child as ReactNode)))),
      )
    : cloneElement(element, undefined, await serverRender(children));
}
