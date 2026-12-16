// `rogo/level-record-parts-through-reader` — a level record's parts are read through the contract
// reader, never picked out of the stored JSON by key (plan-review-on-the-shared-doer-reviewer-base
// 6.2). A doer's delivery and a reviewer's verdict have one reader, `readDoerDelivery` /
// `readReviewerVerdict` (packages/api-schemas/src/governance/delivery*.ts), and one writer,
// apps/api/src/change-requests/core/doer-reviewer/delivery.ts. The reader knows both layouts —
// the delivery layout and every legacy flat one — so a reader that picks a key itself reads only
// the layout it was written for, and goes quietly empty on the other.
//
// What the rule reports — a READ of a PART KEY off a LOOSE RECORD:
//
//   - A part key is one of `PART_KEYS` below: a key only a level record carries, in either layout.
//     Keys a level record shares with other records are left out (`NOT_PART_KEYS` says which and
//     why) — the rule would otherwise report reads of records that are no level record.
//   - A read is a member access (`output.documentConformance`, `output?.['obligationLedger']`, a
//     computed key whose type is one of the keys — `output[KEY]` with `const KEY = 'forWorkflow'`),
//     an object destructuring (`const { structuredVerdict } = output`), `'key' in output`,
//     `Object.hasOwn(output, 'key')`, `Object.getOwnPropertyDescriptor(output, 'key')`,
//     `Reflect.get(output, 'key')`, `Reflect.has(output, 'key')`,
//     `Reflect.getOwnPropertyDescriptor(output, 'key')` — and a call of a KEY GETTER of the same
//     file, `fieldOf(output, 'key')`: a function declared in the file being linted whose body
//     reads its first parameter by its second (`p[k]`, `Reflect.get(p, k)`,
//     `Object.getOwnPropertyDescriptor(p, k)`, `Object.hasOwn(p, k)`, `k in p`, or a call of
//     another key getter of the file with the two). An assignment to the key is a write (the
//     writer's business), not a read.
//   - A loose record is a value whose type does not declare the key: `any`, or a type that gives
//     it only through a string index signature (`Record<string, unknown>`, a `Json`). A
//     `Reflect.*` call reads off a value it cannot type at all — it takes an `object` — so for it
//     `object` and `unknown` are loose as well. So a typed
//     value is never reported: the reader's own views (`readDoerDelivery(o).obligations` — a
//     reader type with properties of its own counts as typed even where it also has an index
//     signature, like an extension's `delivered` fields), a payload schema's inferred type, an
//     activity input with declared fields, the writer's record types. The flat legacy view
//     (`flatLegacyView`, typed as a bare record) is not a view: reading a part's legacy key off it
//     is a read by key.
//   - A payload is not a record: a read off a value named as the payload or the submit it is made
//     from (`payload`, `x.payload`, `memberPayload`, `payloadOf(x)`, `submit`, `x.submitted`)
//     reads the level's own submit — a doer submits its `documentConformance`, a reviewer its
//     `upstreamConformance` — and is not reported.
//
// Out of it, on purpose:
//   - A helper IMPORTED from another module that takes the key as an argument (the run audit's
//     `childOf(row, 'structuredVerdict')` from `reads.ts`): the rule sees one file at a time and
//     cannot read the helper's body, and the same call shape names a field for evidence
//     (`attemptEvidence(run, 'documentConformance')`) or reads a context — it cannot tell which.
//     A key getter the file declares itself is seen (above).
//   - A key getter whose read is not one of the forms above (the run audit's `fieldOf`, a `Map`
//     over the record's entries): the rule recognises a getter by those forms only, so a getter
//     written otherwise is an imported helper to it.
//   - A key getter's call on an `unknown` or `object` value: such a value is any record at all (a
//     gate context's `revise`, an activity input's), and only its type could say it is a level
//     record. `Reflect.*` is the exception above: it is the idiom for reading an undeclared key.
//   - The keys left out of `PART_KEYS` because other records share them (`NOT_PART_KEYS`: `checks`,
//     `run`, `upstream`, `reviewed`, `payload`, `decision`, the routing facts, …). The type of a
//     loose value cannot tell a level record from a verification record, an activity input or a
//     bench report, so a read of one of them is never reported. They are covered elsewhere: the
//     moves that put every reader of them on the contract reader — the recorded checks
//     (`doer-reviewer/recorded-checks.ts`: `readDoerDelivery(…).checks`, `savedCheckOf`), the run
//     part (`readDeliveryRunPart`, the engine's budget continuation) and the references a run's
//     record is built on (`doer-reviewer/delivery.ts` `runReferencesAmendment`, the engine's
//     `upstream` / `reviewed`) — and review, not by this rule.
// Which files the rule sees (not the writer, the specs, the test helpers or the frozen surfaces) is
// eslint.config.js's business, not the rule's.
//
// The rule needs type information (typed linting, `projectService`); on a file without it, it
// reports nothing.
//
// A read that must stay is listed in the rule's `allow` option, by file, with the keys it keeps
// and why (`{ files, keys, reason }`); an entry without a reason, or naming a key the rule never
// reports, is a config error.

import path from 'node:path';

// Level-record keys. External pricing's unrelated `completion` field has two exact, documented
// file exceptions in eslint.config.js; completion reads remain fenced in every level consumer.
const PART_KEYS = [
  // The delivery layout's parts that no other record names (`DOER_PART_KEYS`,
  // `REVIEWER_PART_KEYS`, delivery-parts.ts).
  'identity',
  'completion',
  'obligations',
  'documentConformance',
  'carriedAnswers',
  'delivered',
  'forWorkflow',
  'revise',
  'attestations',
  'gateFailedList',
  // The `delivered` part's own fields (`DELIVERED_BASE_SHAPE`) and the designer's.
  'deliveredTree',
  'treeExclusion',
  'payloadDigest',
  'renderedDocuments',
  // The legacy flat layout's spellings of base parts (`LEGACY_BASE_KEYS`, the attestation fields).
  'obligationLedger',
  'outOfBounds',
  'claimVerdicts',
  'reviseFailedList',
  'structuredVerdict',
  'upstreamConformance',
  'attestedLedgers',
  'claimsNotDelivered',
  'carriedConfirms',
  // Extension parts named like no other record's field (delivery-declarations.ts), and the
  // design reviews' legacy spelling of `escapes`.
  'proposedAreas',
  'unmappedComponents',
  'deferredSpecs',
  'droppedFindingCount',
  'escapedFindings',
];

// The keys a level record shares with other records, and why each is not one the rule reports.
// Exported for the rule's spec, which holds the two lists apart.
export const NOT_PART_KEYS = {
  // Every step output and many records carry them: a verification's `system_result`, a person's
  // verdict, a triage's step output, a pre-contract review decision.
  payload: 'every step output',
  decision: 'a verification, a person verdict',
  comments: 'a verification, a person verdict',
  summary: 'every step output',
  shape: 'every step output',
  contractId: 'every step output',
  documents: 'every step output',
  degraded: 'every step output',
  // An activity's input carries them too: the revise input's and the revise base's `failedList`,
  // the ancestor ids (`upstream`, Phase 3) and the delivery a review is on (`reviewed`, Phase 4).
  failedList: 'an activity input',
  upstream: 'an activity input',
  reviewed: 'an activity input',
  // Words other records use: a bench report's `run`, a payload's `claims`, a fingerprint's
  // `checks`.
  run: 'a bench report',
  claims: 'a payload',
  checks: 'a check fingerprint',
  // The routing facts: non-level step outputs hoist them too (the design triage's level, pin and
  // depth), and `projectStepOutput` reads them on every step output. A level's sit under
  // `forWorkflow`, which is reported.
  assuranceLevel: 'a triage step output',
  assuranceLevelPinned: 'a triage step output',
  oneWayDoor: 'a step output',
  depth: 'a triage step output',
  plannerPhaseCount: 'the step-output projection',
  needsDesignChange: 'a developer payload',
  toldParameters: 'a step parameter',
  // The `run` part's fields: the draft state and an activity input (`inputData.panel`) carry them.
  panel: 'an activity input',
  validation: 'the draft state',
  validationRecord: 'the draft state',
  budgetContinuation: 'the draft state',
  budgetContinuationCheckpoint: 'the draft state',
  budgetContinuationBaseline: 'the draft state',
  // Extension parts whose names other records use: the planning triage's phases and uncovered
  // ids, the committer's commit stamp, a correction bundle's escapes, a finding's files, a
  // submit's claim challenges, a payload's file changes, a component's areas.
  phases: 'the planning triage',
  uncoveredRequirementIds: 'the planning triage',
  files: 'a finding, a component',
  areas: 'a component, a work item',
  size: 'many records',
  evidence: 'a closed row, a parsed model output',
  touchedAreas: 'a step output',
  committed: 'the phase committer',
  sha: 'the phase committer',
  branch: 'the phase committer',
  functionalAreaCheck: 'the phase committer',
  fileChanges: 'a payload',
  escapes: 'a correction bundle',
  claimChallenges: 'a submit',
};

const PART_KEY_SET = new Set(PART_KEYS);

export { PART_KEYS };

// The reader's modules, as source or as the built declarations an app resolves.
const READER_MODULE =
  /[/\\]packages[/\\]api-schemas[/\\](?:src|dist)[/\\]governance[/\\]delivery[^/\\]*\.(?:d\.)?ts$/;
// TypeScript's `TypeFlags.Any` and `TypeFlags.String` (stable since 2.x), so the rule imports no
// TypeScript of its own: it reads the types typed linting already built.
const TYPE_FLAG_ANY = 1;
const TYPE_FLAG_UNKNOWN = 2;
const TYPE_FLAG_STRING = 4;
const TYPE_FLAG_NON_PRIMITIVE = 67_108_864;
// The `Reflect` reads of a key, and the `Object` ones, each `(target, key)`.
const REFLECT_READS = new Set(['get', 'has', 'getOwnPropertyDescriptor']);
const OBJECT_READS = new Set(['hasOwn', 'getOwnPropertyDescriptor']);
// A payload, or the submit it is made from: `payload`, `submit`, `submission`, `submitted`, or a
// name ending in one (`memberPayload`, `rawSubmit`), each also as a reader (`payloadOf`).
const PAYLOAD_NAME = /^(?:\w*(?:payload|submit|submission|submitted))(?:Of)?$/i;

// The expression under any TypeScript wrapper (`x!`, `x as T`, `<T>x`, `x satisfies T`).
function unwrap(node) {
  let current = node;
  for (;;) {
    if (
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ChainExpression'
    ) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

// The name an expression is known by: an identifier's, a member's property, a call's callee.
function nameOf(node) {
  const bare = unwrap(node);
  if (bare.type === 'Identifier') return bare.name;
  if (bare.type === 'MemberExpression') {
    if (!bare.computed && bare.property.type === 'Identifier') return bare.property.name;
    if (bare.property.type === 'Literal' && typeof bare.property.value === 'string') {
      return bare.property.value;
    }
    return null;
  }
  if (bare.type === 'CallExpression') return nameOf(bare.callee);
  return null;
}

function isPayload(node) {
  const name = nameOf(node);
  return name !== null && PAYLOAD_NAME.test(name);
}

// A static key: an identifier property, a string literal, a template literal without expressions.
function staticKey(node, computed) {
  if (!computed && node.type === 'Identifier') return node.name;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

// A call `Global.method(…)` of one of `methods` on the global `Global` (`Reflect`, `Object`).
function globalCallOf(node, global, methods) {
  const callee = unwrap(node.callee);
  if (callee.type !== 'MemberExpression' || callee.computed) return false;
  if (callee.object.type !== 'Identifier' || callee.object.name !== global) return false;
  return callee.property.type === 'Identifier' && methods.has(callee.property.name);
}

function isIdentifier(node, name) {
  return node !== undefined && unwrap(node).type === 'Identifier' && unwrap(node).name === name;
}

// The two leading parameters of a function, when both are plain identifiers.
function keyGetterParams(fn) {
  const [target, key] = fn.params;
  if (target?.type !== 'Identifier' || key?.type !== 'Identifier') return null;
  return { target: target.name, key: key.name };
}

// The functions a file declares by name (a declaration, or a `const` bound to a function), and
// each one's node.
function namedFunctionsOf(program) {
  const functions = new Map();
  const visit = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node.type === 'FunctionDeclaration' && node.id !== null) functions.set(node.id.name, node);
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression')
    ) {
      functions.set(node.id.name, node.init);
    }
    for (const [field, child] of Object.entries(node)) {
      if (field !== 'parent' && child !== null && typeof child === 'object') visit(child);
    }
  };
  visit(program.body);
  return functions;
}

// Whether `node` (inside a function whose leading parameters are `params`) reads `target` by
// `key` — directly, or through a call of a key getter already known (`getters`).
function readsTargetByKey(node, params, getters) {
  if (node.type === 'MemberExpression' && node.computed) {
    return isIdentifier(node.object, params.target) && isIdentifier(node.property, params.key);
  }
  if (node.type === 'BinaryExpression' && node.operator === 'in') {
    return isIdentifier(node.left, params.key) && isIdentifier(node.right, params.target);
  }
  if (node.type !== 'CallExpression') return false;
  const [target, key] = node.arguments;
  if (!isIdentifier(target, params.target) || !isIdentifier(key, params.key)) return false;
  if (globalCallOf(node, 'Reflect', REFLECT_READS)) return true;
  if (globalCallOf(node, 'Object', OBJECT_READS)) return true;
  const callee = unwrap(node.callee);
  return callee.type === 'Identifier' && getters.has(callee.name);
}

function someNode(node, test) {
  if (node === null || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((child) => someNode(child, test));
  if (typeof node.type === 'string' && test(node)) return true;
  return Object.entries(node).some(
    ([field, child]) =>
      field !== 'parent' && child !== null && typeof child === 'object' && someNode(child, test),
  );
}

// The file's key getters, by name: a function whose body reads its first parameter by its second,
// itself or through another key getter of the file (to a fixed point).
function keyGettersOf(program) {
  const functions = namedFunctionsOf(program);
  const getters = new Set();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, fn] of functions) {
      if (getters.has(name)) continue;
      const params = keyGetterParams(fn);
      if (params === null) continue;
      if (someNode(fn.body, (node) => readsTargetByKey(node, params, getters))) {
        getters.add(name);
        grew = true;
      }
    }
  }
  return getters;
}

// An assignment to a member, an update of it or its `delete`: a write, not a read.
function isWrite(node) {
  const parent = node.parent;
  if (parent.type === 'AssignmentExpression' && parent.left === node) return true;
  if (parent.type === 'UpdateExpression') return true;
  if (parent.type === 'UnaryExpression' && parent.operator === 'delete') return true;
  return false;
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "A level record's parts are read through the contract reader (`readDoerDelivery` / `readReviewerVerdict`, @rogo/api-schemas), never by key (plan-review-on-the-shared-doer-reviewer-base 6.2).",
    },
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                // Repo-relative paths, no globs: an exception is one file, named.
                files: {
                  type: 'array',
                  minItems: 1,
                  items: { type: 'string', pattern: String.raw`^[^/*?{}\[\]!][^*?{}\[\]!]*$` },
                },
                keys: {
                  type: 'array',
                  minItems: 1,
                  items: { type: 'string', enum: PART_KEYS },
                },
                reason: { type: 'string', pattern: String.raw`\S` },
              },
              required: ['files', 'keys', 'reason'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      partRead:
        "`{{key}}` is a level record's part: read it through the contract reader (`readDoerDelivery` / `readReviewerVerdict` from `@rogo/api-schemas`), which knows the delivery layout and every legacy one — never by key. A read that must stay goes in the `rogo/level-record-parts-through-reader` allow-list in eslint.config.js, with its reason.",
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    if (services?.program === undefined || services.program === null) return {};
    const checker = services.program.getTypeChecker();
    const filename = `/${context.filename.replaceAll('\\', '/')}`;
    const options = context.options[0] ?? {};
    const kept = new Set(
      (options.allow ?? [])
        .filter((entry) => entry.files.some((file) => filename.endsWith(`/${file}`)))
        .flatMap((entry) => entry.keys),
    );

    // A reader's view: a type the reader declares that has properties of its own (an extension's
    // `delivered` fields beside the base ones). The reader's bare record alias (`Json`, what
    // `flatLegacyView` returns) is no view: its keys are the stored ones.
    function readerView(type) {
      if (checker.getPropertiesOfType(type).length === 0) return false;
      const symbols = [type.aliasSymbol, type.symbol].filter(Boolean);
      return symbols.some((symbol) =>
        (symbol.declarations ?? []).some((declaration) =>
          READER_MODULE.test(path.normalize(declaration.getSourceFile().fileName)),
        ),
      );
    }

    // Whether `type` gives `key` loosely: as `any`, or only through a string index signature —
    // and, for a `Reflect` read (`untyped`), as `unknown` or `object`.
    function looseFor(type, key, untyped) {
      const constituents = type.isUnion() ? type.types : [type];
      return constituents.some((constituent) => {
        if ((constituent.flags & TYPE_FLAG_ANY) !== 0) return true;
        if (untyped && (constituent.flags & (TYPE_FLAG_UNKNOWN | TYPE_FLAG_NON_PRIMITIVE)) !== 0)
          return true;
        if (checker.getPropertyOfType(constituent, key) !== undefined) return false;
        const stringIndex = checker
          .getIndexInfosOfType(constituent)
          .some((info) => (info.keyType.flags & TYPE_FLAG_STRING) !== 0);
        return stringIndex && !readerView(constituent);
      });
    }

    function typeOf(node) {
      return checker.getNonNullableType(services.getTypeAtLocation(node));
    }

    function report(node, key, receiver, untyped = false) {
      if (!PART_KEY_SET.has(key) || kept.has(key)) return;
      if (isPayload(receiver)) return;
      if (!looseFor(typeOf(receiver), key, untyped)) return;
      context.report({ node, messageId: 'partRead', data: { key } });
    }

    // The file's key getters (`fieldOf(x, 'revise')`), known once the whole file is parsed.
    let getters = null;
    function keyGetters() {
      getters ??= keyGettersOf(context.sourceCode.ast);
      return getters;
    }

    // The string-literal keys a computed key's type stands for (`const KEY = 'forWorkflow'`).
    function keysOfType(node) {
      const type = services.getTypeAtLocation(node);
      const constituents = type.isUnion() ? type.types : [type];
      return constituents.flatMap((constituent) =>
        constituent.isStringLiteral() ? [constituent.value] : [],
      );
    }

    return {
      MemberExpression(node) {
        if (isWrite(node)) return;
        const key = staticKey(node.property, node.computed);
        if (key !== null) {
          report(node.property, key, node.object);
          return;
        }
        if (node.computed) {
          for (const typed of keysOfType(node.property)) report(node.property, typed, node.object);
        }
      },
      ObjectPattern(node) {
        // The pattern's own type is its source's: an initializer's, a parameter's annotation.
        for (const property of node.properties) {
          if (property.type !== 'Property') continue;
          const key = staticKey(property.key, property.computed);
          if (key === null) continue;
          report(property.key, key, node);
        }
      },
      BinaryExpression(node) {
        if (node.operator !== 'in') return;
        const key = staticKey(node.left, true);
        if (key !== null) report(node.left, key, node.right);
      },
      CallExpression(node) {
        const [target, keyNode] = node.arguments;
        if (target === undefined || keyNode === undefined) return;
        if (target.type === 'SpreadElement' || keyNode.type === 'SpreadElement') return;
        const key = staticKey(keyNode, true);
        if (key === null) return;
        if (globalCallOf(node, 'Reflect', REFLECT_READS)) {
          report(keyNode, key, target, true);
          return;
        }
        if (globalCallOf(node, 'Object', OBJECT_READS)) {
          report(keyNode, key, target);
          return;
        }
        const callee = unwrap(node.callee);
        if (callee.type === 'Identifier' && keyGetters().has(callee.name)) {
          report(keyNode, key, target);
        }
      },
    };
  },
};

export default rule;
