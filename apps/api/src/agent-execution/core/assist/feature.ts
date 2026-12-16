// The Ask framework's names (_plans/intake-reruns-and-ask-about-intake.md, 4.4): its purpose id
// (the conversation row's `purpose`), its session keys' prefix (`assist:<id>`), the prefix its
// conversations had as the CR assistant (`cr-assist:<id>`, still resolved to it: decision 1, no
// key rewrite) and the activity whose assigned agent holds its session. `ask` is taken — the
// activity behind Rogo's direct questions — so purpose and activity are `assist`; the button says
// "Ask".
export const ASSIST_PURPOSE = 'assist';
export const ASSIST_FEATURE = 'assist';
export const ASSIST_LEGACY_FEATURE = 'cr-assist';
export const ASSIST_ACTIVITY = 'assist';
