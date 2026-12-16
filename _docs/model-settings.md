# Model settings — strategy

How Rogo sets what a model is run with (temperature, top_p, thinking, effort…), and why.
Decided 2026-10-02 (operator). Built in `_plans/llm-provider-design/implementation-plan.md`,
Phase 5b.

## The goal: more providers, each configured exactly

Rogo will add providers. Each must be configurable exactly as that provider allows, no more and
no less. Adding a provider is a row on an existing kind, or one new kind declaring exactly what
its providers take.

## The principle: max capability

Every setting a provider takes for a model is settable in Rogo, and reaches the request.
Nothing is stored that is not sent: a setting a provider does not take, or a harness cannot
carry, is refused when it is saved, never silently dropped.

## Where a setting lives

```
provider ──1:n── model entry ──1:n── agent
```

| Level | Holds | Example |
|---|---|---|
| Provider | Transport: URL, key (env), account, headers | OpenRouter, Splash on mac01 |
| Model entry | The model as this provider serves it: sampling, thinking, levels, window | `splash/incoai/Qwen3.8-27B-Splash` |
| Agent | How hard it works on a run: effort, fallback entries, caps | `dsh-headless-splash-…-high` |

Sampling belongs on the entry: vendors publish it per model, and per thinking mode.

## Kinds declare, models narrow

- A **provider kind** declares every setting its providers take, typed — not a free-form blob.
  A kind with one provider declares that provider's set.
- When two providers of one kind start taking different settings, the kind splits.
- A **model** narrows its kind's set where the provider publishes what each model takes
  (OpenRouter's catalogue: `supported_parameters`).
- The entry dialog shows exactly those fields.

## Every harness delivers

- One-shot calls (`ProviderCompletion`) send the entry's settings in the request.
- dsh runs: Rogo's `run.yml` carries them, and dsh's pi-ai adapter passes them to pi-ai
  (`onPayload`). The adapter is patched in `harness-runtimes/dsh` until dsh ships it.
- Claude Code owns its model access; it takes Rogo's effort and nothing else.

## OpenRouter presets

A preset's parameters are applied by OpenRouter, so they reach the model without dsh. But one
preset gives its whole fallback chain one parameter set, and a request's own fields override
it. Where models in a chain want different settings, use plain entries and Rogo's own fallback
chain (Phase 4b) instead.

## What the providers take today (measured 2026-10-02; Ollama from its v0.35.0 source)

| Provider | Takes per request | Refuses | Server-wide default |
|---|---|---|---|
| Splash (mac01), Chat Completions | `temperature`, `top_p`, `top_k`, `seed`, `stop`, `max_tokens`, `reasoning_effort` (`none`…`max`) | `min_p`, `presence_penalty`, `frequency_penalty` (400) | effort only (`--default-reasoning-effort`) |
| Splash, Responses (`/v1/responses`) | `temperature`, `top_p`, `top_k`, `seed`, `stop` (≤ 4), `max_output_tokens`, `reasoning: { effort }` (`none`…`max`; absent = thinking on) | ignores `min_p`, the penalties, `max_tokens`, top-level `reasoning_effort` | — |
| Splash, Anthropic Messages (`/v1/messages`, URL without `/v1`) | `temperature`, `top_p`, `top_k`, `seed`, `stop_sequences`, `max_tokens` (required), `thinking: { type: disabled \| adaptive }` + `output_config: { effort }` (`low`…`max`; absent thinking = off) | ignores `budget_tokens`, `stop`, `reasoning_effort`; 400 on `output_config.effort` `minimal` / `none` | — |
| Ollama (OpenAI endpoint) | `temperature`, `top_p`, `seed`, `stop`, `max_tokens`, `frequency_penalty`, `presence_penalty`, `reasoning_effort` (`none` = off; `minimal` → `low`, `xhigh` → `max`; absent = thinking on) | drops `top_k`, `min_p`, `max_completion_tokens` silently; `temperature` / `top_p` default to 1.0 when absent | window: `num_ctx` (Modelfile, else `OLLAMA_CONTEXT_LENGTH`) |
| OpenRouter | per model, from its catalogue; presets add their parameters | — | per model, some published |
| Alibaba Model Studio | sampling, `enable_thinking`, `thinking_budget`, `preserve_thinking` | — | — |

## What the vendors recommend (agentic use, thinking on)

| Model | temperature | top_p | top_k | Notes |
|---|---|---|---|---|
| Qwen3.8-27B (Splash, OpenRouter) | 1.0 | 0.95 | 20 | effort default `xhigh`; lower effort does not always save time on agentic tasks |
| Qwen3.8-Flash | 1.0 | 0.95 | 20 | from the Flash-Next card; `thinking_budget` default 4000 |
| Qwen3-Coder-Next | 1.0 | 0.95 | 40 | no thinking mode |
| DeepSeek-V4-Flash(-0731) | 1.0 | 0.95 | — | effort `low`/`high`/`max`; thinking ignores temperature |
| DeepSeek-V3.2 | 1.0 | 0.95 | — | retired on DeepSeek's own API |

Sources: the Hugging Face model cards (`Qwen/Qwen3.8-27B`, `Qwen/Qwen3.8-Flash-Next`,
`Qwen/Qwen3-Coder-Next`, `deepseek-ai/DeepSeek-V4-Flash-0731`, `deepseek-ai/DeepSeek-V3.2`),
`incoai/splash` DEVELOPMENT.md, `api-docs.deepseek.com`, OpenRouter's `/api/v1/models`.
