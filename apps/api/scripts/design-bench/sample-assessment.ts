export const sampleAssessment = {
  areas: [
    {
      area: 'reliability',
      role: 'primary',
      reason: 'The change is about refusing bad input with a clear error, in src/validation.',
      status: 'existing',
    },
    {
      area: 'adding-numbers',
      role: 'touched',
      reason: 'add validates its operands with checkNumber, so it inherits the new NaN error.',
      status: 'existing',
    },
    {
      area: 'shared',
      role: 'touched',
      reason: "A new test file is added to the repository's test tooling.",
      status: 'existing',
    },
  ],
  scope: {
    in: [
      'The NaN check and its message in src/validation/check-number.ts',
      'The new test/check-number.test.mjs file using node:test',
    ],
    out: [
      'Changes to add or src/index.ts: they get the new NaN error through checkNumber without edits.',
      'Tests that import add: add.ts imports the .js path, which cannot load from source without a build or packaging change.',
      'Changes to package.json, tsconfig.json or dependencies: forbidden by the request.',
      'Non-number inputs such as strings or undefined: the request covers only numbers.',
    ],
  },
  smells: [
    {
      code: 'compound',
      where: "What's needed",
      excerpt:
        'Add test/check-number.test.mjs using node:test and importing the TypeScript file directly on Node 24. Cover NaN, both infinities and finite inputs. Run node --test.',
      suggestedRewrite:
        'Split into separate checks: the new test file uses node:test. It imports the TypeScript file directly. It covers NaN, both infinities and finite inputs. node --test passes on Node 24.',
    },
    {
      code: 'ambiguous',
      where: "What's needed",
      excerpt: 'This affects add as used by src/index.ts.',
      suggestedRewrite:
        'add gets the new NaN error through checkNumber with no change of its own, reached through src/index.ts.',
    },
  ],
  request: {
    kind: 'change',
    restated: [
      'When the calculator is given NaN, it must refuse it with the error "not a number" instead of today\'s "not a finite number: NaN".',
      'Positive and negative infinity keep their current error, "not a finite number: Infinity" and "not a finite number: -Infinity".',
      'Finite numbers keep passing through unchanged, so add(2, 3) still gives 5 through src/index.ts.',
      'A new test, test/check-number.test.mjs, uses node:test, imports the TypeScript source directly on Node 24, and covers NaN, both infinities and finite inputs.',
      'No new dependencies and no packaging changes are allowed.',
    ],
  },
  verdict: {
    reason: [
      'One small change request in sample-repo covers the whole request: a separate error for NaN in the number check, plus a test file run by node --test.',
      'The change sits in one function that add uses, and add is reached through src/index.ts.',
      'No question was needed because the request names the exact message, the test file, the runner and the limits.',
    ],
    outcome: 'proceed',
  },
  decisions: [
    {
      id: 'D1',
      chosen: 'change',
      reason:
        'checkNumber already refuses NaN. Only the error message for NaN changes, so an existing capability behaves differently.',
      source: 'code',
      decision: 'Kind of change request',
      location: 'src/validation/check-number.ts:5',
    },
    {
      id: 'D2',
      chosen:
        'RangeError with message "not a finite number: Infinity" / "not a finite number: -Infinity"',
      reason:
        'The request says to keep the existing error for both infinities. Today the message is built from String(value).',
      source: 'code',
      decision: 'Error for both infinities stays exactly as today',
      location: 'src/validation/check-number.ts:5',
    },
    {
      id: 'D3',
      chosen: 'RangeError with message exactly "not a number"',
      reason: 'The request gives the exact message.',
      source: 'owner',
      decision: 'NaN error message has no value suffix',
    },
    {
      id: 'D4',
      chosen:
        "test/check-number.test.mjs imports ../src/validation/check-number.ts and runs under Node 24's built-in type stripping",
      reason:
        'The request asks for a direct .ts import. check-number.ts uses only erasable type annotations and imports nothing, so it loads without a build or loader.',
      source: 'code',
      decision: 'Test imports the TypeScript source directly',
      location: 'src/validation/check-number.ts:3',
    },
    {
      id: 'D5',
      chosen: 'Only checkNumber is tested; add inherits the behaviour through src/index.ts',
      reason:
        "src/add.ts imports './validation/check-number.js', which does not exist when loading .ts sources directly. Importing add from the test would fail unless add or the packaging changed.",
      source: 'code',
      decision: 'add is not tested directly from the new test file',
      location: 'src/add.ts:1',
    },
    {
      id: 'D6',
      chosen: 'node:test with node:assert, run by `node --test` (already the npm test script)',
      reason:
        'package.json already defines test as `node --test`, which picks up test/*.test.mjs. No new dependency is needed.',
      source: 'code',
      decision: 'Test runner and command',
      location: 'package.json:8',
    },
  ],
  constraints: [
    {
      why: [
        'Repository rule rule.entry-point-named requires every change to name the entry point it is reached through.',
      ],
      constraint:
        'The change is reached through the public entry point src/index.ts, via main → add → checkNumber.',
    },
    {
      why: [
        "The request forbids new dependencies and packaging changes, so the test relies on Node 24's built-in type stripping.",
        'check-number.ts imports nothing and uses only erasable type annotations, so it loads directly.',
      ],
      constraint: 'Tests must run on Node 24 with no loader, build or extra package.',
    },
  ],
  requirements: [
    {
      id: 'R1',
      type: 'functional',
      title: 'NaN rejected with its own message',
      rationale: 'Callers can tell a missing or broken value apart from an overflow.',
      statement: [
        'checkNumber(NaN) must throw a RangeError whose message is exactly "not a number".',
        'Because add validates both operands with checkNumber, add with a NaN operand throws the same error through the src/index.ts entry point.',
      ],
      currentBehavior: {
        citation: 'src/validation/check-number.ts:5',
        description:
          'NaN fails the Number.isFinite check and throws RangeError "not a finite number: NaN".',
      },
      proposedBehavior: {
        citation: 'src/validation/check-number.ts:3',
        description:
          'NaN is detected before the finiteness check and throws RangeError "not a number".',
      },
      acceptanceCriteria: [
        {
          id: 'R1-AC1',
          shape: 'example',
          criterion: 'Given checkNumber(NaN), a RangeError is thrown with message "not a number".',
        },
        {
          id: 'R1-AC2',
          shape: 'example',
          criterion:
            'Given checkNumber(Number.NaN) or checkNumber(0/0), a RangeError is thrown with message "not a number".',
        },
        {
          id: 'R1-AC3',
          shape: 'invariant',
          criterion:
            'The NaN error message must never include the value or the words "finite number".',
        },
      ],
    },
    {
      id: 'R2',
      type: 'functional',
      title: 'Infinities keep their existing error',
      statement: [
        'checkNumber must keep throwing a RangeError with message "not a finite number: Infinity" for Infinity and "not a finite number: -Infinity" for -Infinity.',
      ],
      currentBehavior: {
        citation: 'src/validation/check-number.ts:5',
        description: 'Both infinities throw RangeError "not a finite number: <value>".',
      },
      acceptanceCriteria: [
        {
          id: 'R2-AC1',
          shape: 'example',
          criterion:
            'Given checkNumber(Infinity), a RangeError is thrown with message "not a finite number: Infinity".',
        },
        {
          id: 'R2-AC2',
          shape: 'example',
          criterion:
            'Given checkNumber(-Infinity), a RangeError is thrown with message "not a finite number: -Infinity".',
        },
      ],
    },
    {
      id: 'R3',
      type: 'functional',
      title: 'Finite inputs returned unchanged',
      statement: ['checkNumber must return every finite input unchanged and without throwing.'],
      currentBehavior: {
        citation: 'src/validation/check-number.ts:7',
        description: 'Finite inputs pass the check and are returned.',
      },
      acceptanceCriteria: [
        {
          id: 'R3-AC1',
          shape: 'example',
          criterion:
            'Given checkNumber(0), checkNumber(-0), checkNumber(42), checkNumber(-3.5) and checkNumber(Number.MAX_VALUE), each returns its input unchanged.',
        },
        {
          id: 'R3-AC2',
          shape: 'invariant',
          criterion: 'Every finite input must be returned as is, so add(2, 3) still returns 5.',
        },
      ],
    },
    {
      id: 'R4',
      type: 'functional',
      title: 'node:test file covers checkNumber',
      statement: [
        'A new file, test/check-number.test.mjs, must test checkNumber with node:test and node:assert.',
        "The test must import ../src/validation/check-number.ts directly, relying on Node 24's built-in TypeScript type stripping, with no build step.",
        'The test must cover NaN, Infinity, -Infinity and finite inputs, asserting both the error type and the exact message.',
        'Running node --test from the repository root must run the file and pass.',
      ],
      currentBehavior: {
        citation: 'package.json:8',
        description:
          'The repository has no tests, although the npm test script already runs node --test.',
      },
      proposedBehavior: {
        citation: 'test/check-number.test.mjs',
        description: 'test/check-number.test.mjs exists and passes under node --test.',
      },
      acceptanceCriteria: [
        {
          id: 'R4-AC1',
          shape: 'example',
          criterion:
            'On Node 24, running `node --test` at the repository root runs test/check-number.test.mjs and every test passes.',
        },
        {
          id: 'R4-AC2',
          shape: 'invariant',
          criterion:
            'Every error assertion in the file must check both RangeError and the exact message text.',
        },
      ],
    },
    {
      id: 'R5',
      type: 'constraint',
      title: 'No new dependencies or packaging changes',
      statement: [
        'The change must not add dependencies or change package.json, tsconfig.json or other packaging and build configuration.',
      ],
      acceptanceCriteria: [
        {
          id: 'R5-AC1',
          shape: 'invariant',
          criterion:
            'The change must touch only src/validation/check-number.ts and the new test/check-number.test.mjs.',
        },
      ],
    },
  ],
  openQuestions: [],
};
