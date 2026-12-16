// What a read-only contract denies.
//
// Its own module, importing nothing: the activity contracts reach it through
// the package barrel, and the barrel also pulls in build-config, which pulls
// in contract.ts. Declaring the constant inside contract.ts closed that cycle
// and left it in the temporal dead zone when an activity module evaluated —
// `ReferenceError: READ_ONLY_DISALLOWED_TOOLS is not defined`, at runtime
// only. A leaf has no cycle to be caught in.
//
// Every analysis activity judges the code and never changes it, so this is the
// same list for all of them — and it is a LIST, not an omission: a tool in
// neither allowedTools nor disallowedTools is not blocked, it falls through to
// the host's permission path. Headless (bypassPermissions) then simply runs
// it, and an interactive session stops and asks the human, once per call,
// forever. That is how a read-only triage prompted "Allow Bash?" three times
// and then wrote files and pushed a branch.
export const READ_ONLY_DISALLOWED_TOOLS = [
  'Bash',
  'BashOutput',
  'KillShell',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Task',
];
