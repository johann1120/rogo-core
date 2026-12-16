/* eslint-disable security/detect-unsafe-regex -- fixed Git frame/attribute grammar; object IDs are bounded and each attribute is parsed independently. */
/* eslint-disable security/detect-object-injection -- indexes address parsed Git byte frames, pathspec tokens, or explicitly requested attribute/environment names. */
/** A full-history raw log retains original parent order and one diff per parent. */
export interface ChurnCommit {
  readonly oid: string;
  readonly parents: readonly string[];
  readonly changes: Map<string | null, Buffer[]>;
}

/** --log-size frames arbitrary message bytes; -z frames arbitrary path bytes. */
export function parseChurnHistory(output: Buffer): ChurnCommit[] {
  const commits: ChurnCommit[] = [];
  const byOid = new Map<string, ChurnCommit>();
  let offset = 0;
  const line = () => {
    const end = output.indexOf(10, offset);
    if (end === -1) throw new Error('Truncated Git churn history header');
    const value = output.subarray(offset, end).toString('ascii');
    offset = end + 1;
    return value;
  };
  while (offset < output.length) {
    while (output[offset] === 0 || output[offset] === 10) offset++;
    if (offset === output.length) break;
    const header = /^commit ([0-9a-f]{40,64})(?: \(from ([0-9a-f]{40,64})\))?$/.exec(line());
    const size = /^log size (\d+)$/.exec(line());
    if (!header || !size) throw new Error('Invalid Git churn history frame');
    const length = Number(size[1]);
    if (!Number.isSafeInteger(length) || length > output.length - offset)
      throw new Error('Truncated Git churn history payload');
    const payload = output.subarray(offset, offset + length);
    offset += length;
    const metadataEnd = payload.indexOf('\n\n');
    const metadata = payload
      .subarray(0, metadataEnd === -1 ? payload.length : metadataEnd)
      .toString('ascii');
    const parents = [...metadata.matchAll(/^parent ([0-9a-f]{40,64})$/gm)].map(
      (match) => match[1] ?? '',
    );
    const oid = header[1] ?? '';
    let commit = byOid.get(oid);
    if (!commit) {
      commit = { oid, parents, changes: new Map() };
      byOid.set(oid, commit);
      commits.push(commit);
    }
    const parent = header[2] ?? parents[0] ?? null;
    const changes = commit.changes.get(parent) ?? [];
    commit.changes.set(parent, changes);
    while (output[offset] === 10) offset++;
    offset = readChanges(output, offset, changes);
  }
  return commits;
}

function readChanges(output: Buffer, start: number, changes: Buffer[]): number {
  let offset = start;
  while (output[offset] === 58) {
    const end = output.indexOf(0, offset);
    if (
      end === -1 ||
      !/^:\d{6} \d{6} [0-9a-f]{40,64} [0-9a-f]{40,64} [AMDTUXB]$/.test(
        output.subarray(offset, end).toString('ascii'),
      )
    )
      throw new Error('Invalid Git churn raw diff');
    const pathEnd = output.indexOf(0, end + 1);
    if (pathEnd === -1) throw new Error('Truncated Git churn raw path');
    changes.push(output.subarray(end + 1, pathEnd));
    offset = pathEnd + 1;
  }
  return offset;
}

/** Default history follows only the first TREESAME parent, otherwise every parent. */
export function countChurn(
  commits: readonly ChurnCommit[],
  matches: (filename: Buffer) => boolean,
): number {
  if (!commits[0]) return 0;
  const byOid = new Map(commits.map((commit) => [commit.oid, commit]));
  const parents = new Set(commits.flatMap((commit) => commit.parents));
  const pending = commits.filter((commit) => !parents.has(commit.oid)).map((commit) => commit.oid);
  const seen = new Set<string>();
  let count = 0;
  while (pending.length > 0) {
    const oid = pending.pop();
    if (!oid || seen.has(oid)) continue;
    seen.add(oid);
    const commit = byOid.get(oid);
    if (!commit) continue; // --since prunes this edge before visiting its parents.
    const changed = (parent: string | null) =>
      commit.changes.get(parent)?.some((filename) => matches(filename)) ?? false;
    if (commit.parents.length === 0) {
      if (changed(null)) count++;
      continue;
    }
    const sameParent = commit.parents.find((parent) => !changed(parent));
    if (sameParent === undefined) {
      count++;
      pending.push(...commit.parents);
    } else {
      pending.push(sameParent);
    }
  }
  return count;
}
