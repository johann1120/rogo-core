// Gone with stage 2 chunk 4c: the sandbox ran the intake step inside a
// throwaway change request, and a change request no longer runs one. Intake
// runs on a work item: `pnpm assess:run` files one and starts it, and
// `pnpm assess:test` drives it with a scripted owner.

console.error(
  'assess:sandbox is gone: intake runs on a work item now — use `pnpm assess:run -- --cr "<text>"`.',
);
process.exit(2);
