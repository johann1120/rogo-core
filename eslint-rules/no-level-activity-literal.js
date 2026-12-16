// `rogo/no-level-activity-literal` — the review, developer, code-review and design-correction code
// never spells a declared level's doer or reviewer (plan-review-on-the-shared-doer-reviewer-base
// 6.3). A level's names are declared once, in its `activities/<doer>/level.ts`
// (`apps/api/src/change-requests/core/levels/levels.ts` `LEVELS`), and a run reads them off its
// frozen row (`upstream_producers`, `producer_activity_type`, `routes_design_corrections`, …), the
// registry (`declaredLevel`, `reviewersOf`) or the declaration it imports. Code that writes
// `'release_planner'` instead decides by an activity name what the declarations decide, and goes
// quietly wrong when a level is added or renamed.
//
// What the rule reports: a string literal — quoted, a template without expressions, or a literal
// type — whose value is one of the `names` option, exactly. The names are the declared levels'
// doers and reviewers, kept in `level-activity-names.json` beside this file; a unit spec
// (`apps/api/test/unit/change-requests/level-activity-names.spec.ts`) compares that list with
// `LEVELS`, so a level added to the declarations without its names here fails `pnpm check`.
//
// Its limits: a name built at run time (`` `plan_review_l${n}` ``, `'developer' + suffix` read
// apart) and an identifier key (`{ developer: … }`) are not literals and are not reported; comments
// are never read. Which files it covers, and which are exempt, is `eslint.config.js`'s block.

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "No declared level's doer or reviewer name as a string literal: read it from the level declaration, the registry or the run's frozen row.",
    },
    schema: [
      {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
        },
        required: ['names'],
        additionalProperties: false,
      },
    ],
    messages: {
      levelName:
        "`'{{name}}'` is a declared level's activity type (plan-review-on-the-shared-doer-reviewer-base 6.3): read it from the level's declaration (`activities/*/level.ts`, `levels/levels.ts` `declaredLevel` / `reviewersOf`) or the run's frozen row, never spell it here.",
    },
  },
  create(context) {
    const listed = context.options[0]?.names;
    if (listed === undefined || listed.length === 0) return {};
    const names = new Set(listed);
    const report = (node, name) => {
      context.report({ node, messageId: 'levelName', data: { name } });
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string' && names.has(node.value)) report(node, node.value);
      },
      TemplateLiteral(node) {
        if (node.expressions.length > 0) return;
        const value = node.quasis[0]?.value.cooked;
        if (typeof value === 'string' && names.has(value)) report(node, value);
      },
    };
  },
};

export default rule;
