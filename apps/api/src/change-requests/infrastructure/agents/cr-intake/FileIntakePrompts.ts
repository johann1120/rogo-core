// Change request intake's base prompts, read from PROMPT_ROOT as every
// activity's are (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): `cr_intake_session.md` for a hosted session, `cr_intake.md` for a
// headless run. Read on every run, as the prompt resolver reads its own: an
// edited prompt reaches the next intake. A kind's blocks come from the shared
// library, `_blocks/<name>.md` (_plans/high-level-design/plan.md, 3.2).

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { IntakePrompts } from '../../../core/cr-intake/ports/IntakePrompts.port.js';

const FILES = {
  hosted: 'cr_intake_session.md',
  headless: 'cr_intake.md',
} as const;

// Where the shared block library lives, relative to the prompt root (as the
// prompt resolver has it).
const BLOCKS_DIR = '_blocks';
const BLOCK_NAME = /^[a-z0-9-]+$/;

export class FileIntakePrompts implements IntakePrompts {
  constructor(private readonly promptRoot: string) {}

  async base(mode: 'hosted' | 'headless'): Promise<string> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- one of two fixed names under the configured root
    return await readFile(
      path.join(this.promptRoot, mode === 'hosted' ? FILES.hosted : FILES.headless),
      'utf8',
    );
  }

  async block(name: string): Promise<string> {
    if (!BLOCK_NAME.test(name)) {
      throw new Error(`Intake prompt block '${name}' is not a block name (${BLOCK_NAME.source})`);
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a checked name under the configured root's block library
    return await readFile(path.join(this.promptRoot, BLOCKS_DIR, `${name}.md`), 'utf8');
  }
}
