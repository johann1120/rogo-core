// A person acting through a model, as a recorded actor id (rogo-mvp
// `_plans/mvp-rework/11-rogo-toolsets.md`, "The caller: a person acting through a model"). A row
// records who did something as a person's `sub`, `system:<id>` — or, for a person whose model
// called a Rogo tool, one of three `via:` forms:
//
//   via:<conversationId>:<sub>        a person through a conversation's model
//   via:editor:<client>:<sub>         a person through their own editor, for reads and acts
//
//   via:run:<runId>:<sub>             a person who approved what a headless step asked for
//
// `conversationId` and `runId` are uuids (36 characters), so the parse slices them by length and a `sub` may
// hold `:` or `|`; the two clients hold no `:`. The api's domain (`shared/core/domain/actor.ts`)
// builds its actor from this parse; the web reads the words. One encoding, written here once.

export const VIA_ACTOR_PREFIX = 'via:';

export const EDITOR_CLIENTS = ['claude_code', 'codex'] as const;
export type EditorClient = (typeof EDITOR_CLIENTS)[number];

export type ViaActorRef =
  | { readonly way: 'conversation'; readonly conversationId: string; readonly sub: string }
  | { readonly way: 'editor'; readonly client: EditorClient; readonly sub: string }
  | { readonly way: 'run'; readonly runId: string; readonly sub: string };

const UUID_LENGTH = 36;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITOR = 'editor:';
const RUN = 'run:';

export function viaActorId(ref: ViaActorRef): string {
  if (ref.way === 'run') return `${VIA_ACTOR_PREFIX}${RUN}${ref.runId}:${ref.sub}`;
  return ref.way === 'conversation'
    ? `${VIA_ACTOR_PREFIX}${ref.conversationId}:${ref.sub}`
    : `${VIA_ACTOR_PREFIX}${EDITOR}${ref.client}:${ref.sub}`;
}

function isEditorClient(value: string): value is EditorClient {
  return (EDITOR_CLIENTS as readonly string[]).includes(value);
}

// The `via:` id's parts; null for any other id (a person's sub, `system:<id>`) and for a `via:` id
// that is not well formed — never a guess.
export function parseViaActorId(id: string): ViaActorRef | null {
  if (!id.startsWith(VIA_ACTOR_PREFIX)) return null;
  const rest = id.slice(VIA_ACTOR_PREFIX.length);
  if (rest.startsWith(EDITOR)) {
    const after = rest.slice(EDITOR.length);
    const colon = after.indexOf(':');
    if (colon === -1) return null;
    const client = after.slice(0, colon);
    const sub = after.slice(colon + 1);
    return isEditorClient(client) && sub !== '' ? { way: 'editor', client, sub } : null;
  }
  if (rest.startsWith(RUN)) {
    const run = uuidAndSub(rest.slice(RUN.length));
    return run === null ? null : { way: 'run', runId: run.id, sub: run.sub };
  }
  const conversation = uuidAndSub(rest);
  return conversation === null
    ? null
    : { way: 'conversation', conversationId: conversation.id, sub: conversation.sub };
}

function uuidAndSub(text: string): { id: string; sub: string } | null {
  const id = text.slice(0, UUID_LENGTH);
  const sub = text.slice(UUID_LENGTH + 1);
  return UUID.test(id) && text.charAt(UUID_LENGTH) === ':' && sub !== '' ? { id, sub } : null;
}

const CLIENT_WORDS: Record<EditorClient, string> = {
  claude_code: 'Claude Code',
  codex: 'Codex',
};

// "<person> via chat", "<person> via Claude Code": how a page names one.
export function viaActorWords(ref: ViaActorRef): string {
  if (ref.way === 'run') return `${ref.sub} for a Rogo step`;
  return ref.way === 'conversation'
    ? `${ref.sub} via chat`
    : `${ref.sub} via ${CLIENT_WORDS[ref.client]}`;
}
