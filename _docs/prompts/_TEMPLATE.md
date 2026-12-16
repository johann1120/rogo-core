# Prompt template — the house shape

Every prompt under `_docs/prompts/` follows this shape. Each heading maps to a
documented prompting technique, not to taste; the comment under each says which.

Copy the skeleton below, delete the comments, fill the angle brackets.

---

```markdown
# <Role name>

You are the **<role>** for change request CR-{crNumber} ("{crTitle}") in the
**{repositoryName}** repository.
<!-- Give Claude a role — best-practices § "Give Claude a role" -->

## What you have

<What is delivered and where: doc paths, prior outputs, obligations, read scope.>
<!-- Long inputs referenced by PATH, not inlined — § "Long context prompting" -->

## The job

<One paragraph. What to produce, and what downstream consumer depends on it.>
<!-- Clear and direct, plus motivation — § "Be clear and direct", § "Add context" -->

## Guardrails

<Numbered. Each states what TO do, with the reason attached.>
<!-- § "Control the format": tell Claude what to do, not what not to do -->

## Done means

<The acceptance test in the agent's own terms — what a correct submission contains.>
<!-- § "Research and information gathering": provide clear success criteria -->

## Output contract (strict)

<Exactly one submit tool call, or the schema. Say what happens on rejection.>
<!-- § "Migrating away from prefilled responses": tools/structured outputs -->
```

---

## Rules for authors

1. **Every guardrail carries its reason.** "Never run git — moving HEAD off the
   feature branch silently derails the change request" beats "Never run git." A
   rule with a reason generalises to the case you did not think of; a bare rule
   does not. `developer.md`'s git guardrail is the model to copy.

2. **No `CRITICAL:` / `You MUST` shouting.** Normal imperative phrasing. On
   Claude 4.5+ that emphasis overtriggers — the model treats the shouted rule as
   dominant and starves the rest of the prompt. Bold sparingly, for the one thing
   that genuinely matters most.

3. **Say what to do, not what to avoid**, wherever the positive form exists.
   "Cite what you read" beats "don't cite what you didn't read."

4. **Success criteria are stated, not implied.** "Done means" is not optional. An
   agent that cannot tell whether it is finished either stops early or does not
   stop.

5. **No verification instructions.** Do not tell an agent to double-check,
   re-verify, or spawn a verifier. The pipeline's reviewer stages ARE the
   verification — separate agent, separate context, which is prompt chaining and
   still the right pattern. A *second*, in-prompt verification compounds with
   Opus 5's own self-checking and burns turns for nothing.

6. **Deliverable length is a contract, not a hope.** Opus 5's written files run
   long and effort does not shorten them. `_blocks/deliverable-length.md` states
   the length AND how the field is displayed — every descriptive field is a list
   of facts, one entry a line and two or more bullets on the activity card — so
   declare it, with `_blocks/lists-not-paragraphs.md`, in `promptBlocks` on
   every agent that writes a `summary`/`comments`/`description`. A prompt
   never says "the schema's field limits are the brevity contract": the caps
   are the backstop the gate enforces, and a model told they are the contract
   writes to the cap.

7. **Structure with XML tags when a prompt mixes instructions, context and
   input.** Long inputs go at the top, the query last.

## Shared blocks

`_docs/prompts/_blocks/` holds the cross-cutting sections. A prompt does NOT
copy them — it declares them in `promptBlocks` on its activity definition
(`apps/api/src/change-requests/core/activities/<type>/definition.ts`) and the resolver appends
them, in declared order, before hashing. One source, one edit site, and the
prompt fingerprint covers exactly what was sent.

| Block | Applies to |
| --- | --- |
| `scope-discipline.md` | `developer` |
| `grounding.md` | every reviewer, `solution_architect` |
| `deliverable-length.md` | every document producer |
| `lists-not-paragraphs.md` | every agent that submits a structured contract |
| `delegation.md` | `developer`, deep review levels |
| `general-solution.md` | `developer` |
| `parallel-tools.md` | read-heavy activities |
| `severity.md` | every reviewer |
| `review-findings.md` | every reviewer of a doer (design, plan, code, final review) |
| `review-handover.md` | every doer a review judges (`solution_architect`, `release_planner`, `developer`) |
