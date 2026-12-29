import { spawn } from 'node:child_process';
import { buffer, text } from 'node:stream/consumers';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { BridgeToolError } from '../bridge.js';
import type { PersonFiles } from './person-files.js';

const askSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('read'), path: z.string().min(1) }),
  z.object({ do: z.literal('save'), path: z.string().min(1), filename: z.string().min(1) }),
]);
const refusedSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const readSchema = z.object({
  filename: z.string(),
  contentType: z.string(),
  included: z.number(),
  leftOut: z.array(z.string()),
  bytes: z.number(),
});
const savedSchema = z.object({ savedTo: z.string() });

export type AskHost = (host: string, message: Buffer) => Promise<Buffer>;

const packed = (head: object, content: Buffer = Buffer.alloc(0)): Buffer =>
  Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), content]);

function unpacked(message: Buffer): { head: unknown; content: Buffer } {
  const end = message.indexOf('\n');
  if (end === -1) throw new Error('The message has no first line.');
  return {
    head: JSON.parse(message.subarray(0, end).toString('utf8')),
    content: message.subarray(end + 1),
  };
}

export async function answerFiles(message: Buffer, files: PersonFiles): Promise<Buffer> {
  try {
    const { head, content } = unpacked(message);
    const ask = askSchema.parse(head);
    if (ask.do === 'save')
      return packed({ savedTo: await files.save(ask.path, ask.filename, content) });
    const { content: read, ...about } = await files.read(ask.path);
    return packed({ ...about, bytes: read.byteLength }, read);
  } catch (error) {
    const code = error instanceof BridgeToolError ? error.code : 'UNAVAILABLE';
    return packed({ error: { code, message: errorMessage(error) } });
  }
}

export const askOverSsh: AskHost = async (host, message) => {
  const child = spawn(
    '/usr/bin/ssh',
    ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '--', host, '~/bin/rogo-mcp files'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  child.stdin.on('error', () => child.kill());
  child.stdin.end(message);
  const [answer, said, code] = await Promise.all([
    buffer(child.stdout),
    text(child.stderr),
    exited,
  ]);
  if (code !== 0) throw new Error(said.trim() || `ssh ended with ${String(code)}`);
  return answer;
};

export function filesOn(host: string, ask: AskHost = askOverSsh): PersonFiles {
  const asked = async (message: Buffer): Promise<{ head: unknown; content: Buffer }> => {
    let answer: { head: unknown; content: Buffer };
    try {
      answer = unpacked(await ask(host, message));
    } catch (error) {
      throw new BridgeToolError(
        'UNAVAILABLE',
        `The files on ${host} could not be reached: ${errorMessage(error)}`,
      );
    }
    const refused = refusedSchema.safeParse(answer.head);
    if (refused.success)
      throw new BridgeToolError(refused.data.error.code, refused.data.error.message);
    return answer;
  };
  return {
    read: async (named) => {
      const { head, content } = await asked(packed({ do: 'read', path: named }));
      const { bytes, ...about } = readSchema.parse(head);
      if (bytes !== content.byteLength)
        throw new BridgeToolError('UNAVAILABLE', `${named} did not arrive whole from ${host}.`);
      return { ...about, content };
    },
    save: async (named, filename, content) => {
      const { head } = await asked(packed({ do: 'save', path: named, filename }, content));
      return savedSchema.parse(head).savedTo;
    },
  };
}
