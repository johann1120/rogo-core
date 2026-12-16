// A stand-in for `HighLevelDesign` in the specs of the surfaces that open it
// (_plans/high-level-design/plan.md, Phase 8): it says what the dialog was
// handed — the headline, each component with its area, each wave member as it
// was named — without drawing (no Mermaid, no ELK). Mock with:
//   vi.mock('@/components/high-level-design/HighLevelDesign', async () =>
//     import('@/components/high-level-design/__fixtures__/high-level-design-stub'));

import type { HighLevelDesignModel } from '../view-model';

export function HighLevelDesign({ model }: { readonly model: HighLevelDesignModel }) {
  return (
    <article aria-label="High-level design">
      <p>{model.headline}</p>
      <ul aria-label="Components">
        {[...model.components.values()].map((c) => (
          <li key={c.key}>{`${c.key} ${c.name} in ${c.area}`}</li>
        ))}
      </ul>
      <ul aria-label="Wave members">
        {(model.waves ?? []).flatMap((wave, index) =>
          wave.members.map((m) => (
            <li key={`${String(index)}-${m.label}`}>{`${m.label}: ${m.title}`}</li>
          )),
        )}
      </ul>
    </article>
  );
}
