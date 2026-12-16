// Who a read is being performed FOR.
//
// Most of Rogo's read models are the same for everyone. The VS Code deep link
// is not: its URI carries the viewer's own unix account on the Rogo box, so
// anything that serialises one has to know who is asking.
//
// Deliberately `| null` rather than optional. Snapshots are also built by
// non-HTTP callers — the invariant oracle, triage evidence, the intake record —
// where there is no viewer at all. Those pass null and get no VS Code links,
// which is the truth rather than a degraded default.
// _plans/vscode-remote-sessions.md Phase 4.
export type LinkViewer = { userId: string } | null;
