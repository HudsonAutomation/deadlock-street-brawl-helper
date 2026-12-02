import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NameReader } from '../nameReader';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

// The suite setup imports the real reader first. Reload it so this file's spawn mock is the one it calls.
let startNameReader: typeof import('../nameReader').startNameReader;
beforeAll(async () => {
  vi.resetModules();
  ({ startNameReader } = await import('../nameReader'));
});

interface FakeChild {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: Writable;
  chunks: Buffer[];
  held: Array<() => void>;
  release(): void;
  child: {
    stdin: Writable;
    stdout: PassThrough;
    stderr: PassThrough;
    pid: number;
    exitCode: number | null;
    on(event: string, listener: (...args: unknown[]) => void): void;
    off(event: string, listener: (...args: unknown[]) => void): void;
    kill: () => boolean;
  };
}

function fakeChild(): FakeChild {
  const chunks: Buffer[] = [];
  const held: Array<() => void> = [];
  let block = true;
  const stdin = new Writable({
    highWaterMark: 1,
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (block) held.push(cb);
      else cb();
    },
  });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const events = new EventEmitter();
  const child = {
    stdin,
    stdout,
    stderr,
    pid: 4242,
    exitCode: null as number | null,
    on: events.on.bind(events),
    off: events.off.bind(events),
    kill() {
      child.exitCode = 1;
      events.emit('exit', 1, null);
      return true;
    },
  };
  return {
    stdout,
    stderr,
    stdin,
    chunks,
    held,
    release() {
      block = false;
      while (held.length) held.shift()!();
    },
    child,
  };
}

async function boot(fake: FakeChild, maxPending: number, timeoutMs: number): Promise<NameReader> {
  spawnMock.mockImplementation(() => fake.child);
  const reader = startNameReader({
    script: 'winocr-helper.ps1',
    powershell: 'powershell.exe',
    timeoutMs,
    startTimeoutMs: 2000,
    maxPending,
  });
  fake.stdout.write('{"ready":true,"ms":1,"lang":"en-US"}\n');
  await vi.waitFor(() => expect(fake.chunks.length).toBeGreaterThan(0));
  const id = fake.chunks[0]!.toString().split(' ')[0];
  fake.stdout.write(`{"id":${id},"text":"","ms":1}\n`);
  await vi.waitFor(() => expect(reader.state()).toBe('ready'));
  return reader;
}

describe('name reader queue', () => {
  let fake: FakeChild | null = null;
  let reader: NameReader | null = null;

  afterEach(() => {
    fake?.release();
    reader?.stop();
    fake?.stdin.destroy();
    fake?.stdout.destroy();
    fake?.stderr.destroy();
    fake = null;
    reader = null;
    spawnMock.mockReset();
  });

  it('answers reads while the helper keeps up, and does not leave them queued', async () => {
    const current = fakeChild();
    fake = current;
    reader = await boot(current, 8, 500);
    current.release();
    for (let i = 0; i < 5; i++) {
      const before = current.chunks.length;
      const pending = reader.read(4, 4, new Uint8Array(64));
      await vi.waitFor(() => expect(current.chunks.length).toBe(before + 1));
      const id = current.chunks.at(-1)!.toString().split(' ')[0];
      current.stdout.write(`{"id":${id},"text":"Item${i}","ms":${i + 1}}\n`);
      await expect(pending).resolves.toEqual({ text: `Item${i}`, ms: i + 1 });
    }
    expect(current.chunks.length).toBe(6);
  });

  it('stops writing once stdin is backed up, and drops queued reads on timeout', async () => {
    fake = fakeChild();
    reader = await boot(fake, 3, 40);
    const writtenAtReady = fake.chunks.reduce((n, c) => n + c.length, 0);
    expect(writtenAtReady).toBeGreaterThan(10_000);
    const reads = Array.from({ length: 25 }, () => reader!.read(32, 8, new Uint8Array(32 * 8 * 4)));
    const results = await Promise.allSettled(reads);
    const messages = results.map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'ok'));
    expect(messages.filter((m) => m === 'reader-busy')).toHaveLength(22);
    expect(messages.filter((m) => m === 'reader-timeout')).toHaveLength(3);
    // The backed-up warm line is the only thing in the stdin buffer. The 25 crops were not written.
    expect(fake.chunks).toHaveLength(1);
    expect(fake.chunks.reduce((n, c) => n + c.length, 0)).toBe(writtenAtReady);
    fake.release();
    await vi.waitFor(() => expect(fake!.chunks.length).toBeGreaterThanOrEqual(1));
    const again = reader.read(4, 4, new Uint8Array(64));
    await vi.waitFor(() => expect(fake!.chunks.length).toBe(2));
    const id = fake.chunks[1]!.toString().split(' ')[0];
    expect(id).not.toBe(fake.chunks[0]!.toString().split(' ')[0]);
    fake.stdout.write(`{"id":${id},"text":"Burst Fire","ms":2}\n`);
    await expect(again).resolves.toEqual({ text: 'Burst Fire', ms: 2 });
    expect(fake.chunks).toHaveLength(2);
  });
});
