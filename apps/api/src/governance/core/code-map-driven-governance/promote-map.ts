// The write half of the code map (architect-grooms-the-code-map Phase 4;
// _plans/functional-areas/functional-area-hierarchy.md, 2.7): an approved
// design's `mapProposal` → the map files the compiler reads back.
//
// PURE, and deliberately the only place Rogo WRITES the map. The
// `/rogo-code-map` skill authors a map by hand; this is the one path a change
// request amends it through, and the content is rendered from the validated
// proposal by code — never retyped by a model, because a mistyped field is
// skipped by the compiler and the functional area silently never exists.
//
// Two formats, as the compiler has them:
//
//   central list   the repository has `_rogo/functional-area-list.yaml`.
//                  Every proposal merges into it — one list, however many
//                  proposals — and a folder a proposal names gets a policy
//                  that only POINTS at the id (`functionalAreas: [id]`) and
//                  carries the folder's labels, or has the id added to the
//                  policy already there.
//   older format   no list: the definition goes into the named folder's own
//                  policy file, exactly as before. A list is never created
//                  here — converting a map is its owner's change.
//   no map         (`startList`, the coder's `write_functional_area`,
//                  _plans/mvp-rework/15-functional-domain-gates.md Open
//                  decision 3 as amended) the first functional area starts a
//                  central list in the current format, with a pointer policy
//                  for its folder — never an older-format folder definition.
//                  Without `startList` (promotion of a CR from before 15) a
//                  repository with no map is written as the older format, as
//                  it always was.
//
// A folder policy's `files:` entries (per-file functional areas) are never
// written here: a proposal places a FOLDER. They survive every patch, like
// any other key nobody proposed.
//
// Every edit to an existing file is a FIELD PATCH, never an overwrite: only
// the proposed fields are set, and everything else — an entry nobody
// proposed, a `contractSurface` the proposal never mentioned, a comment the
// operator left, the way a long purpose was folded — survives (`yaml-edit.ts`).
// Anything that would leave the map invalid is not written and is said
// instead: a review a human already approved must never fail on it, and a
// broken map must never be what it leaves behind.

import type {
  AreaDefinition,
  CompiledAreaIndex,
  FunctionalAreaList,
  MapProposal,
  MapProposalAdd,
  MapProposalAmend,
  PolicyFile,
} from '@rogo/api-schemas';
import {
  functionalAreaListSchema,
  MAP_FOLDER_FIELDS,
  policyFileSchema,
  schemaIssuesOf,
} from '@rogo/api-schemas';
import { errorMessage, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { parse as parseYaml, stringify } from 'yaml';

import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';

import { getGovernanceLog } from '../ports/GovernanceLog.port.js';
import { FUNCTIONAL_AREA_LIST_PATH, POLICY_FILE, ROGO_DIR } from './area-map.js';
import { definitionsOf } from './hierarchy.js';
import { declaredAreas } from './labels.js';
import type { YamlEdit } from './yaml-edit.js';
import { editYaml } from './yaml-edit.js';

export const POLICY_ARTIFACT_TYPE = 'code_map_policy';
export const LIST_ARTIFACT_TYPE = 'code_map_list';

// The definition's half the central list carries (`features` is the older
// format's alone).
const LIST_DEFINITION_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'purpose',
  'parent',
  'crossCutting',
]);
const FOLDER_FIELD_SET: ReadonlySet<string> = new Set(MAP_FOLDER_FIELDS);

// The folder's half of a proposal: what a folder policy carries besides the
// ids it points at.
// Validated against the policy schema wherever it is written.
type FolderFields = Readonly<Record<string, unknown>>;

// `<dir>/_rogo/policy.yaml`; the repository root is `_rogo/policy.yaml`. A folder that is not a
// repo path (absolute, or using `..` — the design gate refuses one, `map_proposal_dir_invalid`) is
// kept as written.
export function policyFilePath(dir: string): string {
  const normalized = normalizeRepoPath(dir) ?? dir;
  return normalized === ''
    ? `${ROGO_DIR}/${POLICY_FILE}`
    : `${normalized}/${ROGO_DIR}/${POLICY_FILE}`;
}

// ── the older format: the definition in the folder ─────────────────────────

/**
 * A new functional area's policy file in the older format: exactly the
 * fields the proposal set. Defaults the schema would fill in anyway
 * (`features: []`, `crossCutting: false`) are left out so the file says what
 * the architect said and nothing more.
 */
export function renderPolicyFile(
  add: MapProposalAdd & { dir: string },
  crNumber: number,
): AgentArtifact {
  const body: Record<string, unknown> = {
    functionalArea: add.functionalArea,
    name: add.name,
    purpose: add.purpose,
  };
  if (add.features.length > 0) body['features'] = add.features;
  if (add.parent !== undefined) body['parent'] = add.parent;
  if (add.crossCutting) body['crossCutting'] = true;
  Object.assign(body, folderFieldsOf(add));
  // Belt and braces: the proposal schema is built from the policy schema, so
  // this cannot fail — and if the two ever drift, failing here is the loud
  // way, and writing a file the compiler skips is the silent one.
  policyFileSchema.parse(body);
  const header = `# Functional area proposed by CR-${String(crNumber)} and accepted at design review.\n`;
  return {
    relativePath: policyFilePath(add.dir),
    content: `${header}${stringify(body)}`,
    artifactType: POLICY_ARTIFACT_TYPE,
  };
}

/**
 * The older format's amendment: the defining folder's file with only the
 * proposed fields set — the definition and the folder's labels alike, since
 * that file holds both.
 */
export function amendPolicyFile(
  relativePath: string,
  existing: string,
  amend: MapProposalAmend,
): AgentArtifact {
  const edits: YamlEdit[] = Object.entries(amend.changes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) =>
      key === 'parent' && value === null
        ? { kind: 'delete', path: [], key }
        : { kind: 'set', path: [], key, value },
    );
  const content = editYaml(existing, edits);
  policyFileSchema.parse(parseYaml(content) ?? {});
  return { relativePath, content, artifactType: POLICY_ARTIFACT_TYPE };
}

// ── the central list ───────────────────────────────────────────────────────

/** A proposed functional area as the central list holds it. */
export function listEntryOf(add: MapProposalAdd): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    id: add.functionalArea,
    name: add.name,
    purpose: add.purpose,
  };
  if (add.parent !== undefined) entry['parent'] = add.parent;
  if (add.crossCutting) entry['crossCutting'] = true;
  return entry;
}

/**
 * A folder pointed at `id`, carrying `fields`: a new pointer-only policy, or
 * the policy already there with the id added to its `functionalAreas` (unless
 * it names it already) and the fields set. `skipped`, with the reason, when
 * the file there does not parse — it is never overwritten.
 */
export function pointFolder(
  dir: string,
  existing: string | null,
  id: string,
  fields: FolderFields,
  crNumber: number,
): AgentArtifact | { skipped: string } {
  const relativePath = policyFilePath(dir);
  if (existing === null) {
    const body = { functionalAreas: [id], ...fields };
    policyFileSchema.parse(body);
    const header = `# Map change proposed by CR-${String(crNumber)} and accepted at design review.\n`;
    return {
      relativePath,
      content: `${header}${stringify(body)}`,
      artifactType: POLICY_ARTIFACT_TYPE,
    };
  }
  const read = readPolicy(existing);
  if ('problem' in read) {
    getGovernanceLog().warn(
      { path: relativePath, problem: read.problem },
      'code_map.promotion.unparsable',
    );
    return { skipped: `${relativePath} does not parse (${read.problem})` };
  }
  const current = read.value;
  const edits: YamlEdit[] = [];
  const named = [
    ...(current.functionalArea === undefined ? [] : [current.functionalArea]),
    ...(current.functionalAreas ?? []),
  ];
  if (!named.includes(id)) {
    edits.push({
      kind: 'set',
      path: [],
      key: 'functionalAreas',
      value: [...(current.functionalAreas ?? []), id],
    });
  }
  for (const [key, value] of Object.entries(fields)) {
    edits.push({ kind: 'set', path: [], key, value });
  }
  const content = editYaml(existing, edits);
  policyFileSchema.parse(parseYaml(content) ?? {});
  return { relativePath, content, artifactType: POLICY_ARTIFACT_TYPE };
}

// A file read for a promotion: what it holds, or why it does not parse — the YAML error or
// the schema's first issues, kept so the skip says which (16.2).
type Parsed<T> = { value: T } | { problem: string };

function parseWith<T>(
  content: string,
  schema: {
    safeParse: (
      value: unknown,
    ) =>
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  orEmpty: boolean,
): Parsed<T> {
  let value: unknown;
  try {
    value = parseYaml(content);
  } catch (error) {
    // The YAML error's first line: the rest is a code frame of the file.
    const message = errorMessage(error).split('\n')[0];
    return { problem: `invalid YAML: ${message ?? ''}` };
  }
  const parsed = schema.safeParse(orEmpty ? (value ?? {}) : value);
  if (parsed.success) return { value: parsed.data };
  const issues = schemaIssuesOf(parsed.error, { separator: '; ', cap: 3, root: '' });
  return { problem: `schema invalid: ${issues}` };
}

function readPolicy(content: string): Parsed<PolicyFile> {
  return parseWith(content, policyFileSchema, true);
}

function readList(content: string): Parsed<FunctionalAreaList> {
  return parseWith(content, functionalAreaListSchema, false);
}

/**
 * What makes a list an invalid hierarchy: an id listed twice, a parent the
 * list does not define, a parent cycle. The compiler's errors, asked of a
 * list before it is written.
 */
export function listProblems(list: FunctionalAreaList): string[] {
  const parentOf = new Map<string, string | null>();
  const problems: string[] = [];
  for (const entry of list.functionalAreas) {
    if (parentOf.has(entry.id)) problems.push(`"${entry.id}" is listed more than once`);
    else parentOf.set(entry.id, entry.parent ?? null);
  }
  for (const [id, parent] of parentOf) {
    if (parent !== null && !parentOf.has(parent)) {
      problems.push(`"${id}" names parent "${parent}", which the list does not define`);
    }
    const seen = new Set([id]);
    let cursor = parent;
    while (cursor !== null && parentOf.has(cursor)) {
      if (seen.has(cursor)) {
        problems.push(`"${id}" is in a parent cycle`);
        break;
      }
      seen.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
  }
  return problems;
}

// ── promotion ──────────────────────────────────────────────────────────────

export interface PromoteMapInput {
  crNumber: number;
  proposals: readonly MapProposal[];
  // The map as compiled off the worktree: its format, where each functional
  // area is defined and which folders name it.
  index: CompiledAreaIndex;
  // Reads a repo-root-relative file, null when absent. Supplied by the
  // caller so this stays pure over a disk, a Map, or a fixture.
  readFile: (relativePath: string) => Promise<string | null>;
  // On a repository with no map at all (`format: 'none'`), start a central list rather than an
  // older-format folder policy (15, Open decision 3 as amended). The coder's tool sets it.
  startList?: boolean;
}

export interface PromoteMapResult {
  // One per file written: the central list first, then each folder policy.
  artifacts: AgentArtifact[];
  addedIds: string[];
  amendedIds: string[];
  // Named rather than thrown: a proposal that cannot be written as approved
  // (its folder policy gone, a field the format has no place for) is a real
  // state, and it must not block an approval a human already gave.
  warnings: string[];
}

export async function promoteMapProposals(input: PromoteMapInput): Promise<PromoteMapResult> {
  const files = new PendingFiles(input.readFile);
  if (input.index.format === 'none' && input.startList === true) {
    return startCentral(input, files);
  }
  return input.index.format === 'central'
    ? promoteCentral(input, files)
    : promoteFolders(input, files);
}

// A repository with no map: its first functional areas start the central list, written whole from
// the additions (parents first, as the list reads top-down), each folder a pointer policy. An
// amendment has nothing to amend.
async function startCentral(
  input: PromoteMapInput,
  files: PendingFiles,
): Promise<PromoteMapResult> {
  const out = emptyTally();
  const adds: MapProposalAdd[] = [];
  for (const proposal of input.proposals) {
    if (proposal.kind === 'amend') {
      out.warnings.push(
        `amendment to "${proposal.functionalArea}" skipped: the repository has no code map yet`,
      );
    } else if (adds.some((add) => add.functionalArea === proposal.functionalArea)) {
      out.warnings.push(`addition of "${proposal.functionalArea}" skipped: proposed twice`);
    } else {
      adds.push(proposal);
    }
  }
  if (adds.length === 0) return { ...out, artifacts: [] };
  const entries: { id: string; parent: string | null }[] = [];
  const ordered: MapProposalAdd[] = [];
  for (const add of adds) {
    const at = insertionIndex(entries, add.parent ?? null);
    entries.splice(at, 0, { id: add.functionalArea, parent: add.parent ?? null });
    ordered.splice(at, 0, add);
  }
  const list = { functionalAreas: ordered.map((add) => listEntryOf(add)), hubs: [] };
  const problems = listProblems(functionalAreaListSchema.parse(list));
  if (problems.length > 0) {
    return {
      ...out,
      artifacts: [],
      warnings: [
        ...out.warnings,
        `nothing written: the new ${FUNCTIONAL_AREA_LIST_PATH} would be invalid — ${problems.join('; ')}`,
      ],
    };
  }
  const header = `# The repository's functional areas, started by CR-${String(input.crNumber)}.\n`;
  const listArtifact: AgentArtifact = {
    relativePath: FUNCTIONAL_AREA_LIST_PATH,
    content: `${header}${stringify(list)}`,
    artifactType: LIST_ARTIFACT_TYPE,
  };
  for (const add of ordered) {
    out.addedIds.push(add.functionalArea);
    if (add.features.length > 0) {
      out.warnings.push(
        `features of "${add.functionalArea}" not written: the central list carries none — a capability of its own is a child functional area`,
      );
    }
    const fields = folderFieldsOf(add);
    if (add.dir !== undefined) {
      await writePointer(
        { dir: add.dir, id: add.functionalArea, fields },
        files,
        input.crNumber,
        out.warnings,
      );
    } else if (Object.keys(fields).length > 0) {
      out.warnings.push(
        `${Object.keys(fields).join(', ')} of "${add.functionalArea}" not written: they belong to a folder's policy, and the proposal names no folder`,
      );
    }
  }
  return { ...out, artifacts: [listArtifact, ...files.list()] };
}

// What a promotion found, before the files are collected.
interface Tally {
  addedIds: string[];
  amendedIds: string[];
  warnings: string[];
}

function emptyTally(): Tally {
  return { addedIds: [], amendedIds: [], warnings: [] };
}

// The files written so far, by path — so two proposals touching one file
// both land in it, the later one patching what the earlier one wrote.
class PendingFiles {
  private readonly written = new Map<string, AgentArtifact>();

  constructor(private readonly read: (relativePath: string) => Promise<string | null>) {}

  async current(relativePath: string): Promise<string | null> {
    return this.written.get(relativePath)?.content ?? (await this.read(relativePath));
  }

  put(artifact: AgentArtifact): void {
    this.written.set(artifact.relativePath, artifact);
  }

  list(): AgentArtifact[] {
    return [...this.written.values()];
  }
}

// ── the older format ───────────────────────────────────────────────────────

async function promoteFolders(
  input: PromoteMapInput,
  files: PendingFiles,
): Promise<PromoteMapResult> {
  const out = emptyTally();
  const definingFile = new Map(
    declaredAreas(input.index).map((area) => [area.area, area.sourceFile]),
  );
  for (const proposal of input.proposals) {
    if (proposal.kind === 'add') {
      if (proposal.dir === undefined) {
        out.warnings.push(
          `addition of "${proposal.functionalArea}" skipped: with no central list (${FUNCTIONAL_AREA_LIST_PATH}) a functional area is defined in its folder's policy, and the proposal names no folder`,
        );
        continue;
      }
      files.put(renderPolicyFile({ ...proposal, dir: proposal.dir }, input.crNumber));
      out.addedIds.push(proposal.functionalArea);
      continue;
    }
    const sourceFile = definingFile.get(proposal.functionalArea);
    if (sourceFile === undefined) {
      out.warnings.push(
        `amendment to "${proposal.functionalArea}" skipped: the map no longer declares that area`,
      );
      continue;
    }
    const existing = await files.current(sourceFile);
    if (existing === null) {
      out.warnings.push(
        `amendment to "${proposal.functionalArea}" skipped: ${sourceFile} could not be read`,
      );
      continue;
    }
    if (proposal.dir !== undefined) {
      out.warnings.push(
        `amendment to "${proposal.functionalArea}": dir ${proposal.dir} ignored — with no central list an amendment patches the defining folder, ${sourceFile}`,
      );
    }
    files.put(amendPolicyFile(sourceFile, existing, proposal));
    out.amendedIds.push(proposal.functionalArea);
  }
  return { ...out, artifacts: files.list() };
}

// ── the central list ───────────────────────────────────────────────────────

interface ListDraft {
  edits: YamlEdit[];
  // The list's entries as they will be once `edits` apply, in order.
  entries: { id: string; parent: string | null }[];
}

async function promoteCentral(
  input: PromoteMapInput,
  files: PendingFiles,
): Promise<PromoteMapResult> {
  const out = emptyTally();
  const source = await files.current(FUNCTIONAL_AREA_LIST_PATH);
  const read = source === null ? null : readList(source);
  if (source === null || read === null || 'problem' in read) {
    let why = 'could not be read';
    if (read !== null && 'problem' in read) {
      getGovernanceLog().warn(
        { path: FUNCTIONAL_AREA_LIST_PATH, problem: read.problem },
        'code_map.promotion.unparsable',
      );
      why = `does not parse (${read.problem}) — fix the list first`;
    }
    out.warnings.push(
      ...input.proposals.map(
        (proposal) => `${describe(proposal)} skipped: ${FUNCTIONAL_AREA_LIST_PATH} ${why}`,
      ),
    );
    return { ...out, artifacts: [] };
  }
  const list = read.value;

  const draft: ListDraft = {
    edits: [],
    entries: list.functionalAreas.map((entry) => ({ id: entry.id, parent: entry.parent ?? null })),
  };
  const definitions = new Map(
    definitionsOf(input.index).map((definition) => [definition.id, definition]),
  );
  for (const proposal of input.proposals) {
    if (proposal.kind === 'add') {
      if (await addToList(proposal, draft, files, input.crNumber, out.warnings)) {
        out.addedIds.push(proposal.functionalArea);
      }
      continue;
    }
    const io = { files, crNumber: input.crNumber, warnings: out.warnings };
    if (await amendInList(proposal, draft, definitions.get(proposal.functionalArea), io)) {
      out.amendedIds.push(proposal.functionalArea);
    }
  }
  // Only folder changes (an amendment's labels or pointer): the list stays.
  if (draft.edits.length === 0) return { ...out, artifacts: files.list() };

  const merged = editYaml(source, draft.edits);
  const problems = mergedListProblems(merged, list);
  if (problems.length > 0) {
    return {
      artifacts: [],
      addedIds: [],
      amendedIds: [],
      warnings: [
        ...out.warnings,
        `nothing written: the merged ${FUNCTIONAL_AREA_LIST_PATH} would be invalid — ${problems.join('; ')}`,
      ],
    };
  }
  const listArtifact: AgentArtifact = {
    relativePath: FUNCTIONAL_AREA_LIST_PATH,
    content: merged,
    artifactType: LIST_ARTIFACT_TYPE,
  };
  return { ...out, artifacts: [listArtifact, ...files.list()] };
}

// What the merged list gets wrong that the list before it did not: it must
// parse, and it must not add a duplicate, an unknown parent or a cycle.
function mergedListProblems(merged: string, before: FunctionalAreaList): string[] {
  const after = readList(merged);
  if ('problem' in after) return [`it does not parse (${after.problem})`];
  const existing = new Set(listProblems(before));
  return listProblems(after.value).filter((problem) => !existing.has(problem));
}

async function addToList(
  add: MapProposalAdd,
  draft: ListDraft,
  files: PendingFiles,
  crNumber: number,
  warnings: string[],
): Promise<boolean> {
  const id = add.functionalArea;
  if (draft.entries.some((entry) => entry.id === id)) {
    warnings.push(`addition of "${id}" skipped: the list already defines it`);
    return false;
  }
  const at = insertionIndex(draft.entries, add.parent ?? null);
  draft.edits.push({
    kind: 'insert',
    path: ['functionalAreas'],
    index: at,
    value: listEntryOf(add),
  });
  draft.entries.splice(at, 0, { id, parent: add.parent ?? null });
  if (add.features.length > 0) {
    warnings.push(
      `features of "${id}" not written: the central list carries none — a capability of its own is a child functional area`,
    );
  }
  const fields = folderFieldsOf(add);
  if (add.dir !== undefined) {
    await writePointer({ dir: add.dir, id, fields }, files, crNumber, warnings);
  } else if (Object.keys(fields).length > 0) {
    warnings.push(
      `${Object.keys(fields).join(', ')} of "${id}" not written: they belong to a folder's policy, and the proposal names no folder`,
    );
  }
  return true;
}

async function amendInList(
  amend: MapProposalAmend,
  draft: ListDraft,
  definition: AreaDefinition | undefined,
  io: { files: PendingFiles; crNumber: number; warnings: string[] },
): Promise<boolean> {
  const id = amend.functionalArea;
  if (definition === undefined) {
    io.warnings.push(
      `amendment to "${id}" skipped: the map no longer declares that functional area`,
    );
    return false;
  }
  const listed = amendDefinition(amend, draft, io.warnings);
  const fields = folderFieldsOf(amend.changes);
  if (amend.dir === undefined && Object.keys(fields).length === 0) return listed;
  // The folder the folder fields go on: the one named, else the functional
  // area's only folder.
  const count = definition.dirs.length;
  const dir = amend.dir ?? (count === 1 ? definition.dirs[0] : undefined);
  if (dir === undefined) {
    const has = count > 0 ? `it has ${String(count)} folders` : folderlessOf(definition);
    io.warnings.push(
      `${Object.keys(fields).join(', ')} of "${id}" not written: ${has}, and the amendment names none`,
    );
    return listed;
  }
  const pointed = await writePointer({ dir, id, fields }, io.files, io.crNumber, io.warnings);
  return pointed || listed;
}

// Why a functional area with no folder of its own has nowhere for folder
// fields to go: none at all, or only `files:` entries, whose labels are their
// folder's.
function folderlessOf(definition: AreaDefinition): string {
  const files = definition.files ?? [];
  if (files.length === 0) return 'it has no folder of its own';
  return `it has no folder of its own — only files: entries (${files.join(', ')}), whose labels are their folder's`;
}

// The definition fields an amendment changes, as edits to the functional
// area's list entry.
function amendDefinition(amend: MapProposalAmend, draft: ListDraft, warnings: string[]): boolean {
  const id = amend.functionalArea;
  if (amend.changes.features !== undefined) {
    warnings.push(
      `features of "${id}" not written: the central list carries none — a capability of its own is a child functional area`,
    );
  }
  const at = draft.entries.findIndex((entry) => entry.id === id);
  const changed = Object.entries(amend.changes).filter(
    ([field, value]) => value !== undefined && LIST_DEFINITION_FIELDS.has(field),
  );
  if (changed.length === 0) return false;
  if (at === -1) {
    const names = changed.map(([field]) => field).join(', ');
    warnings.push(`${names} of "${id}" not written: the list has no entry for it`);
    return false;
  }
  for (const [key, value] of changed) {
    draft.edits.push(
      key === 'parent' && value === null
        ? { kind: 'delete', path: ['functionalAreas', at], key }
        : { kind: 'set', path: ['functionalAreas', at], key, value },
    );
  }
  const entry = draft.entries.at(at);
  if (entry !== undefined && amend.changes.parent !== undefined) {
    entry.parent = amend.changes.parent;
  }
  return true;
}

async function writePointer(
  target: { dir: string; id: string; fields: FolderFields },
  files: PendingFiles,
  crNumber: number,
  warnings: string[],
): Promise<boolean> {
  const existing = await files.current(policyFilePath(target.dir));
  const result = pointFolder(target.dir, existing, target.id, target.fields, crNumber);
  if ('skipped' in result) {
    warnings.push(`folder ${target.dir} not pointed at "${target.id}": ${result.skipped}`);
    return false;
  }
  files.put(result);
  return true;
}

// Where a new entry goes: right after its parent's subtree as the list holds
// it — the list reads top-down as a tree — or at the end for a top-level one
// (or one whose parent the list does not have).
function insertionIndex(
  entries: readonly { id: string; parent: string | null }[],
  parent: string | null,
): number {
  if (parent === null) return entries.length;
  const parentOf = new Map(entries.map((entry) => [entry.id, entry.parent]));
  const inSubtree = (id: string): boolean => {
    const seen = new Set<string>();
    let cursor: string | null = id;
    while (cursor !== null && !seen.has(cursor)) {
      if (cursor === parent) return true;
      seen.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    return false;
  };
  const last = entries.findLastIndex((entry) => inSubtree(entry.id));
  return last === -1 ? entries.length : last + 1;
}

// The folder's half of a proposal, or of an amendment's changes: the fields
// set, in the order given.
function folderFieldsOf(source: object): FolderFields {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([field, value]) => value !== undefined && FOLDER_FIELD_SET.has(field),
    ),
  );
}

function describe(proposal: MapProposal): string {
  return proposal.kind === 'add'
    ? `addition of "${proposal.functionalArea}"`
    : `amendment to "${proposal.functionalArea}"`;
}
