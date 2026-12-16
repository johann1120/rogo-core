// The analyst's base prompt, `cr_intake_session.md` hosted and `cr_intake.md`
// headless (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e).
// Files under PROMPT_ROOT, read by the infrastructure; core only puts the
// parts in words (`prompt.ts`).

export interface IntakePrompts {
  base(mode: 'hosted' | 'headless'): Promise<string>;
  // A block of the shared library, `_blocks/<name>.md`, that a kind declares
  // (`IntakeKind.blocks`; _plans/high-level-design/plan.md, 3.2). The name is
  // the file's without `.md`: lowercase letters, digits and hyphens.
  block(name: string): Promise<string>;
}

let _impl: IntakePrompts | undefined;

export function registerIntakePrompts(impl: IntakePrompts): void {
  _impl = impl;
}

export function getIntakePrompts(): IntakePrompts {
  if (!_impl) {
    throw new Error('IntakePrompts not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetIntakePrompts(): void {
  _impl = undefined;
}
