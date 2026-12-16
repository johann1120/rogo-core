// Ollama's own API, beside the OpenAI-compatible one a run speaks
// (_plans/llm-provider-design/design.md, D1; implementation plan 6.3). The
// provider's URL is the OpenAI-compatible base (`http://host:11434/v1`); its
// native calls are at the host root.
//
// The window is `num_ctx`, which `/api/show` lists in its `parameters` text
// (one padded `name value` per line) when the model's Modelfile sets it. Not
// `model_info.<arch>.context_length`: that is the trained maximum, and Ollama's
// OpenAI endpoint serves `num_ctx` and truncates past it without a word. A
// model that sets none is served the server's `OLLAMA_CONTEXT_LENGTH`, which
// no call shows, so its window is typed by hand on the entry.
//
// Lives in the discovery layer rather than `infrastructure/providers/ollama/`:
// a layer reaches another only through a port.

// The host root of an Ollama provider's URL: without a trailing `/v1`.
export function ollamaRoot(baseURL: string): string {
  let root = baseURL;
  while (root.endsWith('/')) root = root.slice(0, -1);
  return root.endsWith('/v1') ? root.slice(0, -'/v1'.length) : root;
}

// `num_ctx` from `/api/show`'s `parameters` text, or null when it states none.
export function numCtxOf(parameters: unknown): number | null {
  if (typeof parameters !== 'string') return null;
  for (const line of parameters.split('\n')) {
    const [name, value] = line.trim().split(/\s+/, 2);
    if (name !== 'num_ctx' || value === undefined) continue;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}
