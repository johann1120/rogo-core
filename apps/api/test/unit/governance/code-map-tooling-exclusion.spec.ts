// review-gate-robustness 2b — `code-map:lint` refuses a repo whose own
// formatter or linter covers `_rogo/`, where Rogo commits its step files.

import { describe, expect, it } from 'vitest';

import {
  type ToolingFiles,
  toolingFindings,
} from '../../../src/governance/core/code-map-driven-governance/tooling-exclusion.js';

const NONE: ToolingFiles = {
  biome: null,
  prettierConfigured: false,
  prettierIgnore: null,
  eslint: null,
  eslintIgnore: null,
};

function biome(files: Record<string, unknown>): ToolingFiles['biome'] {
  return { file: 'biome.json', text: JSON.stringify({ files }) };
}

describe('toolingFindings — biome', () => {
  it("flags nexus-pipeline's shape: every file included, _rogo not excluded", () => {
    const findings = toolingFindings({ ...NONE, biome: biome({ includes: ['**', '!_plans'] }) });
    expect(findings).toEqual([
      { tool: 'biome', message: 'biome.json covers _rogo/ — add "!_rogo" to files.includes' },
    ]);
  });

  it('flags a config with no files section at all — biome then covers everything', () => {
    expect(toolingFindings({ ...NONE, biome: { file: 'biome.json', text: '{}' } })).toHaveLength(1);
  });

  it.each(['!_rogo', '!_rogo/**', '!**/_rogo', '!**/_rogo/**'])('passes with %s', (pattern) => {
    expect(toolingFindings({ ...NONE, biome: biome({ includes: ['**', pattern] }) })).toEqual([]);
  });

  it('does not count excluding only a subfolder — Rogo writes beyond change-requests', () => {
    const findings = toolingFindings({
      ...NONE,
      biome: biome({ includes: ['**', '!_rogo/change-requests'] }),
    });
    expect(findings).toHaveLength(1);
  });

  it("passes biome 1's files.ignore", () => {
    expect(toolingFindings({ ...NONE, biome: biome({ ignore: ['_rogo/**'] }) })).toEqual([]);
  });

  it('passes an includes list rooted elsewhere, which never reaches _rogo/', () => {
    expect(toolingFindings({ ...NONE, biome: biome({ includes: ['src/**', 'test/**'] }) })).toEqual(
      [],
    );
  });

  it('reads biome.jsonc with comments and trailing commas', () => {
    const text = '{\n  // the formatter\n  "files": { "includes": ["**", "!_rogo",] },\n}';
    expect(toolingFindings({ ...NONE, biome: { file: 'biome.jsonc', text } })).toEqual([]);
  });

  it('says so when the config does not parse', () => {
    const findings = toolingFindings({ ...NONE, biome: { file: 'biome.json', text: '{' } });
    expect(findings[0]?.message).toContain('does not parse');
  });
});

describe('toolingFindings — prettier and eslint', () => {
  it('flags a configured prettier without _rogo in .prettierignore', () => {
    expect(
      toolingFindings({ ...NONE, prettierConfigured: true, prettierIgnore: 'dist\n' }),
    ).toEqual([
      { tool: 'prettier', message: 'prettier covers _rogo/ — add "_rogo/" to .prettierignore' },
    ]);
  });

  it('passes prettier with _rogo/ ignored, and ignores an unconfigured prettier', () => {
    expect(
      toolingFindings({ ...NONE, prettierConfigured: true, prettierIgnore: 'dist\n_rogo/\n' }),
    ).toEqual([]);
    expect(toolingFindings({ ...NONE, prettierIgnore: null })).toEqual([]);
  });

  it('flags an eslint flat config that never names _rogo', () => {
    const eslint = { file: 'eslint.config.js', text: "export default [{ ignores: ['dist/**'] }];" };
    expect(toolingFindings({ ...NONE, eslint })).toEqual([
      { tool: 'eslint', message: 'eslint.config.js covers _rogo/ — add "_rogo/**" to its ignores' },
    ]);
  });

  it('passes an eslint config that ignores _rogo/**, or a legacy .eslintignore that does', () => {
    const flat = {
      file: 'eslint.config.js',
      text: "export default [{ ignores: ['dist/**', '_rogo/**'] }];",
    };
    expect(toolingFindings({ ...NONE, eslint: flat })).toEqual([]);
    const legacy = { file: '.eslintrc.json', text: '{}' };
    expect(toolingFindings({ ...NONE, eslint: legacy, eslintIgnore: '_rogo\n' })).toEqual([]);
  });
});
