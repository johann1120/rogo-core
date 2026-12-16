// `rogo/plan-file-named-by-its-owners` — a change request's `plan.yaml` has one shape every reader
// parses, through its one store (`plan-phases-and-steps.md` invariant 1; one-cr-store 9.2). A
// production file that names the file — `plan.yaml` or `PLAN_FILE_YAML`, anywhere in its text,
// comments included — is either one of the files the `allow` option lists (the renderer and store
// that own it, their ports and fakes, and the call sites that only name it), or a second, ad hoc
// reader of the file, which is what the rule is for. A new legitimate hit is a new `allow` entry.
//
// It replaces the source-tree walk `plan-file-invariants.spec.ts` ran in the unit suite; that spec
// keeps invariant 3 (no Prisma model for the plan), which reads `schema.prisma`, no file ESLint
// lints. The rule reads the file's whole text, as the walk did, so it is configured for the api's
// and the web's source only — never for specs, whose fixtures may name the file freely.

const NAMES = ['plan.yaml', 'PLAN_FILE_YAML'];

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Only the files the allow-list names may name plan.yaml: every other reader goes through its store.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allow: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      named:
        '`{{name}}` is named outside the files that own the plan file. Read and write it through the CR store (`IPlanFileStore`, `parsePlanFile`); if this file only names it, add it to the `allow` list of `rogo/plan-file-named-by-its-owners` in eslint.config.js.',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    const allow = context.options[0]?.allow ?? [];
    if (allow.some((entry) => filename === entry || filename.endsWith(`/${entry}`))) return {};
    return {
      Program(node) {
        const text = context.sourceCode.getText();
        const name = NAMES.find((candidate) => text.includes(candidate));
        if (name !== undefined) context.report({ node, messageId: 'named', data: { name } });
      },
    };
  },
};

export default rule;
