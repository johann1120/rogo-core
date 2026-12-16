import { execFile } from 'node:child_process';
import { hostname } from 'node:os';
import { promisify } from 'node:util';
import { observeProcessPromise } from '../../../platform/core/ports/RuntimeOperations.port.js';

import type { IAskSandboxRuntime } from '../../core/ports/AskWorkspace.port.js';
import { runAskSandboxContainer } from './ask-sandbox-process.js';

const execute = promisify(execFile);

export class DockerAskSandboxRuntime implements IAskSandboxRuntime {
  constructor(private readonly containerId: string = hostname()) {}

  async image(): Promise<string> {
    // Reuse this worker's already-built image, with its matching Node/runtime tools. Nothing is
    // pulled and no Rogo env, socket or host mount is inherited by the sandbox container.
    const { stdout } = await observeProcessPromise('docker.ask', () =>
      execute('/usr/local/bin/docker', ['inspect', '--format', '{{.Image}}', this.containerId], {
        timeout: 10_000,
      }),
    );
    const image = stdout.trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(image))
      throw new Error('The sandbox could not identify its worker image.');
    return image;
  }

  readonly execute = runAskSandboxContainer;

  async cleanup(name: string, label: string): Promise<void> {
    let text: string;
    try {
      const inspected = await observeProcessPromise('docker.ask', () =>
        execute('/usr/local/bin/docker', ['inspect', name], {
          timeout: 10_000,
        }),
      );
      text = inspected.stdout;
    } catch (error) {
      // silent-catch-ok: --rm already removed this exact container; every other Docker error is propagated
      const stderr = (error as { stderr?: string }).stderr ?? '';
      if (/No such (object|container)/i.test(stderr)) return;
      throw error;
    }
    const objects = JSON.parse(text) as {
      Id?: string;
      Config?: { Labels?: Record<string, string> };
    }[];
    const object = objects[0];
    if (
      object?.Config?.Labels?.['rogo.ask-sandbox'] !== label ||
      !/^[a-f0-9]{64}$/.test(object.Id ?? '')
    )
      throw new Error('Refusing to remove a sandbox container without its ownership label.');
    await observeProcessPromise('docker.ask', () =>
      execute('/usr/local/bin/docker', ['rm', '--force', object.Id ?? ''], { timeout: 10_000 }),
    );
  }
}
