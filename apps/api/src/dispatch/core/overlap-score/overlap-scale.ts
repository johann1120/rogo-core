// The generic judgement scale is independent of registered deterministic resource rules.
export const OVERLAP_SCALE = Object.freeze([
  '1 Apart: no non-cross-cutting functional area in common.',
  '2 Neighbours: the same area, or one above the other, with no shared file and no dependency.',
  '3 Shared files or dependency: different parts of shared files, or one changes code the other calls, imports or depends on.',
  '4 Same code: both change the same functions, blocks or contract.',
  '5 Collision: a proven resource collision; a migration the other depends on; the same workflow command sequence; an incompatible contract change; or one removes what the other uses.',
]);
