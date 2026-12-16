# Known facts — what a refuted claim teaches the next change request

**Status**: implemented · **Updated**: November 4, 2026

A claim a document refuted becomes a **known fact**: the document's own words, where they are,
and the functional area they belong to. A person accepts or declines it on the change request
page. Every later change request in that area is told it, before and after it is written into the
target repository's `_rogo/facts/<area>.md`, and a `doc_fact` claim is checked against it. A fact
whose own source stops saying it is flagged for retirement.

Built under `_plans/design-review-rework/verified-review-cycle.md`, Phase 10. The case it answers
(`research-ideas.md` §C5, class K): CR-14 and CR-15 both claimed that a failed migration re-applies
on the next container start. `_docs/deploy.md`, "A failed migration", says it refuses with P3009
until it is resolved by hand. One fact cost three findings across two change requests.

---

## The fact

| Part | What it is |
|---|---|
| Identity | repository + functional area + **fact key**. The key is the source document's name and a digest of its path and its normalised words (`factKeyOf`): whitespace collapsed, `*` `` ` `` `_` dropped, lower-cased. The same words at the same document are one fact, however many claims they refute and wherever in the document they moved. |
| `statement` | What later change requests are told. Proposed as the quote without its heading lines; the person may correct it when accepting. |
| `source` | `{ path, line?, section?, quote }`: the document, the line the quote starts on, the section the claim named, and the words the refutation read there (a bounded read is cut back to its last whole sentence). |
| `functionalArea` | The code map's first area for the claim's **subject** path (`claimedAreasOf`). A path only the root's catch-all default covers (`unclaimed` — the root's `shared` claims no code) has none, and then the change request's primary area is used. The person may move it when accepting. |
| `origin` | The change request, step and claim it came from, and what the claim said. |
| `status` | `proposed` · `accepted` · `declined` · `retirement_flagged` · `retired`. |
| `retirement` | The verifier's flag: when, on which change request, why, and the evidence. |
| `handoff` | The write into the target repository (below). |

## Where it is stored, and who writes it

The **governance** domain owns it: what a target repository knows about itself is governance's,
beside its code map, documents and decisions. It has its own schema and table,
`governance.known_facts` (`apps/api/prisma/schema.prisma`, `KnownFact`; migration
`20261104150000_known_facts`). Plain ids, no foreign keys into other schemas: a fact belongs to the
repository and outlives the change request that proposed or wrote it.

| Layer | File |
|---|---|
| Wire shapes | `packages/api-schemas/src/governance/known-facts.ts` |
| Port | `apps/api/src/governance/core/ports/KnownFacts.port.ts` (`IKnownFactStore`) |
| Store | `governance/infrastructure/data/prisma/PrismaKnownFactStore.ts`; fake `core/ports/__fakes__/InMemoryKnownFactStore.ts` |
| Transitions | `governance/core/known-facts/transitions.ts` (pure) |
| Service | `governance/core/known-facts/service.ts` (`KnownFactsService`; `knownFacts()` in `index.ts`) |
| Engine port | `governance/core/known-facts/engine-port.ts` (`EnginePorts.knownFacts`) |
| Routes | `governance/features/known-facts/known-facts.routes.ts` |
| CR page | `apps/web/src/change-requests/components/cr-detail/KnownFacts.tsx` |

Every write is one pure transition applied to the version of the row it was read at
(`IKnownFactStore.replace`). A writer that lost to another reads again and decides again. The
store refuses a second row with the same identity.

The code map is not the model here. It is written by the current change request's coder
(`code-map-driven-governance/on-approval.ts`). A fact is accepted on one change request and written
by a later one, so the store holds it until then.

## Transitions — who may run each

| Transition | Who | From → to |
|---|---|---|
| propose | Rogo (a refutation) | none → `proposed`; `retired` → `proposed`; anything else unchanged |
| accept | a person | `proposed` → `accepted` (statement and area as corrected) |
| decline | a person | `proposed` → `declined`. Never delivered, never proposed again |
| flag retirement | Rogo (the verifier) | `accepted` → `retirement_flagged` |
| retire | a person | `retirement_flagged` → `retired` |
| keep | a person | `retirement_flagged` → `accepted` (the flag cleared) |

A person's transitions are the change request page's (`POST /api/known-facts/:id/decision`,
`/retirement`). A System is refused, as everywhere a person decides. Deciding a fact again the other
way is a 409 that names why. Rogo's transitions never come from a route.

## From a refutation to a proposal (10.1)

A refutation proposes a fact when it is a `doc_fact` refutation, or any refutation whose evidence
is in a document (`.md`, `.mdx`, `.markdown`, `.rst`, `.adoc`, `.txt`), **and** it read words
there. A refutation that found the file absent, or the quote nowhere, has nothing to state.

The submit gate tells every judged submission's checked claims to the engine
(`ComposeContractSessionInput.onClaimsChecked`, through `SubmitJudgement.onJudged`), accepted or
refused. The engine proposes the document-evidenced refutations among them
(`KnownFactsEnginePort.propose`), with the area taken from the worktree's code map. Proposing is
idempotent by identity, so a retried submit proposes nothing new.

## Delivery (10.2)

Accepted facts are delivered the way control documents are. One `reference` document per
functional area (`_rogo/facts/<area>.md`, id `known-facts.<area>`, `functionalAreas: [<area>]`) is
selected by the same axes as every document. A change request meeting the area (its own areas,
their ancestors and their descendants, `meetingIds`) is delivered it; a sibling area never is.

`resolveDocumentsForActivity` builds it from the store for the run's repository, the
`DocumentRunPosition` every host passes, before the file lands. Once the file lands, the store's
copy replaces it, and the store answers for every fact it holds. A fact written into the file by
hand, under a key the store does not know, is kept. A reference document binds nothing, so no
obligation is owed. The committed superset's digest stays the one it was committed with.

The deterministic `doc_fact` check reads the facts as data (`ClaimInputs.knownFacts`, by the
facts document's path). A claim whose subject is `_rogo/facts/<area>.md` is checked against the
facts — the one its `symbol` names by key, else any — whether or not the file exists in the
worktree. The engine puts the run's facts on its gate context (`KNOWN_FACTS_KEY`), so the submit
tool's judgement and the delivery's re-judgement check the same facts. The completion workspace
resolves them the same way.

The facts document tells the doers how to rely on a fact: as a `doc_fact` claim with the facts
file as its subject, the fact's key as its symbol and the words relied on as `expected`. A claim
that contradicts the fact is refuted, with the fact's words and source as the evidence.

The reading claim verifier is given them too (`ClaimVerifierRequest.knownFacts`). The completion
workspace's `verifyClaims` attaches the run's delivered facts on the areas each claim's subject
meets (`factsForSubjects`: the documents' area rule over the subject's claimed areas). Every caller
of the verifier asks through it: the claim check, a reviewer's challenge, and a panel's disagreed
claims. The prompt (`claim-verifier@3`) lists them before the questions as a person's acceptance
of a document's words — context to check at its source, never an answer — and each question names
the facts on its area. A claim's statement and `expected` stay out of the prompt, as before. A
`doc_fact` claim is still settled by the deterministic check and never by reading.

A fact on an area reaches every change request at that area, an ancestor of it or a descendant of
it, as every document does. A fact filed under the root's catch-all `shared` would therefore reach
every change request touching any of `shared`'s many descendants. This is why an unclaimed source
falls back to the primary area and is never filed under the catch-all.

## Retirement (10.3)

Before a run is delivered its facts (`KnownFactsService.forRun`), each fact's quote is checked at
its own source in the run's worktree by the same deterministic `doc_fact` check: the line it was
read at, else its section, else anywhere in the document. A source that no longer holds the quote
contradicts the fact. Rogo then flags the fact for retirement on that change request, and the fact
is not delivered. A source that could not be read settles nothing, and the fact is still delivered.

The flag appears on that change request's page. The person retires the fact or keeps it.

## The handoff to the change request that writes it (10.0)

What the file owes follows the status. An accepted (or flagged) fact belongs in it. A retired fact
that landed must come out of it. Anything else owes nothing.

| Handoff state | Means |
|---|---|
| `none` | nothing is owed to the file |
| `pending` | the file must change: an accepted fact not landed, or a retired one still in it |
| `claimed` | a change request writes it on its branch; `branchHolds` says whether that branch puts it in |
| `persisted` | that change request merged; `inFile` is what the default branch now says |

1. **The write.** An approved design review hands the facts over (`handOffKnownFacts` in the
   engine, beside the decisions and the map proposal it promotes). For every area the change
   request meets that has a fact `pending` or `claimed`, it claims every fact of the area and
   renders `_rogo/facts/<area>.md` from the store and from what the file holds now. The file
   rides in the approval's commit, in the same PR as the code. An area another open change request
   holds is left to that one.
2. **Delivery before the file lands.** Delivery reads the store, so every later run is told the
   fact from the moment it is accepted. Whether and when the file lands makes no difference.
3. **A retry.** The holder's own retry claims again (a no-op) and renders the same bytes: the
   render is deterministic and sorted by key.
4. **Cancellation.** Before every write, `reconcile` asks where each holder stands
   (`known-facts/change-requests.ts`, over `ChangeRequestGateway` and `BaseMoves`). A holder that
   failed, was cancelled or is gone releases its facts: they are `pending` again, and the next
   change request that touches the area claims them (`claims` counts each claim) and writes the
   file again.
5. **The acknowledgement.** A holder that merged — its closer's merge, or a commit on the default
   branch naming it — acknowledges its facts: `persisted`, with the merge's SHA, `inFile` as its
   branch wrote it. If the store moved while the branch was open (a fact retired, or kept), the
   fact is `pending` again for the next write. Acknowledging twice changes nothing.

A change request that completed with its pull request still open keeps its claim. A pull request
closed unmerged on the host also keeps it, until the change request is cancelled.

## Where to look

- `pnpm review:bench -- --check known-facts`: the facts from the first class-K finding's design,
  accepted as proposed (or moved to `ROGO_BENCH_FACT_AREA`), then every later design's claims on
  those facts' sources checked against the facts its change request is delivered by area, with
  each fact's standing (`apps/api/scripts/review-bench/checks/known-facts.ts`).
- Log lines: `known_facts.proposed`, `known_facts.decided`, `known_facts.retirement_flagged`,
  `known_facts.retirement_decided`, `known_facts.handed_off`, `known_facts.handoff_reconciled`.
  The failures are `known_facts.run_unread`, `known_facts.propose_failed`,
  `known_facts.handoff_failed` and `documents.known_facts_unread`. A store that cannot be read or
  written leaves the run as it was.
- Specs: `apps/api/test/unit/governance/known-facts-*.spec.ts`,
  `test/port-contracts/KnownFactStore.*` (the store's contract, on its fake),
  `test/integration/known-facts-routes.int.spec.ts`.
