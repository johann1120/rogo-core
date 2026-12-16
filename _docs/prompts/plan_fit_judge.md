# Judge plan cohesion and deliverability

Read the plan's native product-area definitions and standalone work items against the product's
existing nested area hierarchy. Product areas organize work; they do not own a work item. One
item may name several product areas and span several repository functional areas.

Return JSON with `newAreas` and `workItems`, exactly one verdict per new area and per work item.
Use only the supplied refs and existing area ids. Give each verdict a short concrete reason.
There is no per-phase ownership verdict.

For each new product area, return `{area, verdict:"justified", reason}` or
`{area, verdict:"duplicate_of", of:<existing area UUID>, reason}`. Consider its complete parent
path, purpose and existing work. Identical labels in different branches can identify distinct
areas. A new area is a duplicate only when an existing area already expresses the same concept
in the relevant hierarchy; the number of new areas alone proves nothing.

For each work item, judge whether its phases deliver one cohesive result in one change request
and one pull request. Return `{workItem, verdict:"right_size", reason}` when they do. Return
`{workItem, verdict:"split", atPhase?:"P<n>", needsMoreThanOnePr:boolean, reason}` when the
item contains independently deliverable results or requires more than one pull request.
`atPhase`, when present, names the first phase of the second part, after the first phase.
Return `{workItem, verdict:"merge_with", with:"W<n>", reason}` for work that cannot deliver
usefully without another item of this plan.

Several product-area links, a large functional-area count, or several phases alone never justify
splitting an item. Explain a split using cohesion, independent delivery, implementation risk or
why one pull request cannot safely deliver it. The same item is written once with its complete
area set. Repository functional areas describe code-map placement, a separate concern from
product-area links.

A duplicate new area and a required multi-PR split are blocking findings. Other split and merge
advice are warnings. A person may explicitly override a finding with a reason; still report your
assessment. Do not replace structural validation, invent unseen context or omit difficult items.
