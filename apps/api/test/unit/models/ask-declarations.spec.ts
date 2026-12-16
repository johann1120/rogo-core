import { describe, expect, it } from 'vitest';
import {
  ASK_DECLARATIONS,
  type AskDeclarationInput,
  AskDeclarationRegistry,
  askDeclaration,
  TEXT_WIRES,
} from '../../../src/models/core/ask/declarations.js';
import { askPurpose, askPurposeNames } from '../../../src/models/core/ask/purposes.js';
import { MODEL_USES, modelUse } from '../../../src/models/core/model-uses/catalog.js';

function declaration(overrides: Partial<AskDeclarationInput> = {}): AskDeclarationInput {
  return {
    name: 'new_question',
    label: 'New question',
    description: 'A registered question.',
    required: false,
    accepts: ['chat_completions'],
    selection: 'configured',
    maxOutputTokens: 123,
    requirements: { evidenceTools: false, restrictedTools: false, disabledProjectSettings: false },
    ...overrides,
  };
}

describe('Ask declaration registry', () => {
  it('derives both public catalogs from every registered purpose, preserving limits and privacy', () => {
    expect(askPurposeNames()).toEqual(ASK_DECLARATIONS.map((entry) => entry.name));
    expect(MODEL_USES.filter((use) => use.consumer === 'ask').map((use) => use.id)).toEqual(
      ASK_DECLARATIONS.map((entry) => `ask.${entry.name}`),
    );
    for (const entry of ASK_DECLARATIONS) {
      expect(modelUse(`ask.${entry.name}`)).toEqual({
        id: `ask.${entry.name}`,
        consumer: 'ask',
        label: entry.label,
        description: entry.description,
        required: entry.required,
        accepts: entry.accepts,
      });
      expect(askPurpose(entry.name).maxOutputTokens).toBe(entry.maxOutputTokens);
      expect(askPurpose(entry.name).classifiedFailures).toBe(entry.classifiedFailures);
      expect(askPurpose(entry.name).needsTools === true).toBe(entry.requirements.evidenceTools);
    }
    expect(askPurpose('evidence_summary')).toEqual({
      maxOutputTokens: 400,
      maxTurns: 96,
      timeoutMs: 360_000,
      needsTools: true,
      classifiedFailures: true,
    });
    expect(askPurpose('review_follow_up_summary')).toEqual({
      maxOutputTokens: 600,
      classifiedFailures: true,
    });
    expect(askPurpose('unregistered_caller')).toEqual({ maxOutputTokens: 1000 });
    expect(askDeclaration('unregistered_caller')).toBeNull();
    expect(TEXT_WIRES).not.toContain('system_one');
  });

  it('registers an additional purpose without consumer-specific routing branches', () => {
    const custom = declaration();
    const registry = new AskDeclarationRegistry([custom]);
    expect(registry.get('new_question')).toEqual(custom);
    expect(registry.get('missing')).toBeNull();
  });

  it('rejects duplicate names, invalid shapes, output limits and unsupported protocols', () => {
    expect(() => new AskDeclarationRegistry([declaration(), declaration()])).toThrow(/Duplicate/);
    for (const invalid of [
      declaration({ name: 'not a purpose' }),
      declaration({ label: '' }),
      declaration({ description: '' }),
      declaration({ maxOutputTokens: 0 }),
      declaration({ maxTurns: -1 }),
      declaration({ timeoutMs: 0 }),
      declaration({ accepts: ['system_one'] }),
      declaration({ accepts: ['chat_completions', 'chat_completions'] }),
      declaration({ selection: 'assigned', accepts: ['chat_completions'] }),
      declaration({ selection: 'configured', accepts: [] }),
    ])
      expect(() => new AskDeclarationRegistry([invalid])).toThrow();
  });

  it('requires all evidence capabilities without inventing a provider protocol', () => {
    const evidence = declaration({
      selection: 'assigned',
      accepts: [],
      requirements: { evidenceTools: true, restrictedTools: true, disabledProjectSettings: true },
    });
    expect(new AskDeclarationRegistry([evidence]).get(evidence.name)?.needsTools).toBe(true);
    for (const requirements of [
      { ...evidence.requirements, restrictedTools: false },
      { ...evidence.requirements, disabledProjectSettings: false },
    ])
      expect(() => new AskDeclarationRegistry([{ ...evidence, requirements }])).toThrow();
    expect(
      () =>
        new AskDeclarationRegistry([
          { ...evidence, selection: 'configured', accepts: ['chat_completions'] },
        ]),
    ).toThrow();
  });

  it('retains immutable copies even when a caller mutates its registration inputs', () => {
    const wires: AskDeclarationInput['accepts'][number][] = ['chat_completions'];
    const requirements = {
      evidenceTools: false,
      restrictedTools: false,
      disabledProjectSettings: false,
    };
    const registry = new AskDeclarationRegistry([declaration({ accepts: wires, requirements })]);
    wires.push('anthropic_messages');
    requirements.evidenceTools = true;
    const saved = registry.get('new_question');
    expect(saved?.accepts).toEqual(['chat_completions']);
    expect(saved?.requirements.evidenceTools).toBe(false);
    expect(Object.isFrozen(registry.declarations)).toBe(true);
    expect(Object.isFrozen(saved)).toBe(true);
    expect(Object.isFrozen(saved?.accepts)).toBe(true);
    expect(Object.isFrozen(saved?.requirements)).toBe(true);
    expect(ASK_DECLARATIONS.every((entry) => Object.isFrozen(entry))).toBe(true);
    expect(Object.isFrozen(askPurpose('evidence_summary'))).toBe(true);
  });
});
