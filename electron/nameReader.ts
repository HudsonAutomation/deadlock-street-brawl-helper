// The name reader: one hidden PowerShell child running electron/winocr-helper.ps1 (Windows.Media.Ocr). Crops go in as
// one stdin line each ("<id> <w> <h> <base64 RGBA>"), answers come back as JSON lines {id, text, ms}. Started with the
// app and warmed with one dummy crop before the first draft; restarted once if it exits; after a second exit (or a
// failed start) it is down for good and every read fails at once. No Electron imports: Node tools reuse it to read
// live from WSL (scripts/lib/textReader.ts).
//
// The helper reads one crop at a time. Each write waits until stdin drains before the next line is written, and only
// a few reads are accepted ahead of an answer. A read that is still queued when it times out is dropped, so its
// pixels are never turned into a base64 line. Past the cap, a new read fails at once (`reader-busy`) instead of
// queueing another copy in memory.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { log } from '../src/log';

export type ReaderState = 'starting' | 'ready' | 'failed';

export interface NameReader {
  read(width: number, height: number, rgba: Uint8Array): Promise<{ text: string; ms: number }>;
  state(): ReaderState;
  onState(cb: (s: ReaderState) => void): void;
  /** The helper's process id, while it runs. */
  pid(): number | undefined;
  stop(): void;
}

export interface NameReaderOpts {
  /** The helper script as the PowerShell side sees it (a Windows path). */
  script: string;
  powershell?: string;
  /** A read that gets no answer in this long fails (the helper is stuck or gone). */
  timeoutMs?: number;
  /** Start ms budget: a helper that is not ready by then counts as a failed start. */
  startTimeoutMs?: number;
  /**
   * Reads accepted but not yet answered. The app has at most a handful in flight (three card names, the re-roll
   * caption, the loading-screen hero). Past this a new read fails with `reader-busy`.
   */
  maxPending?: number;
}

const WARM_W = 160,
  WARM_H = 48;
/** More than this already buffered in stdin means the helper has not read the last line yet. Wait before another. */
const STDIN_BYTE_CAP = 64 * 1024;
/** An answer is a short JSON line. A helper that stops sending newlines must not grow this string forever. */
const STDOUT_BYTE_CAP = 256 * 1024;

/** A white line with a few dark strokes: enough for the engine to run its whole pass. */
function warmCrop(): Uint8Array {
  const d = new Uint8Array(WARM_W * WARM_H * 4).fill(255);
  for (let x = 14; x < 140; x += 9)
    for (let y = 14; y < 34; y++)
      for (let dx = 0; dx < 2; dx++) {
        const o = (y * WARM_W + x + dx) * 4;
        d[o] = d[o + 1] = d[o + 2] = 0;
      }
  return d;
}

interface Job {
  id: number;
  width: number;
  height: number;
  /** Held until the line is written or the read is cancelled. Not copied: the caller keeps it alive that long. */
  rgba: Uint8Array | null;
  settled: boolean;
  resolve: (v: { text: string; ms: number }) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

function encodeLine(id: number, width: number, height: number, rgba: Uint8Array): string {
  const b64 = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).toString('base64');
  return `${id} ${width} ${height} ${b64}\n`;
}

export function startNameReader(opts: NameReaderOpts): NameReader {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const startTimeoutMs = opts.startTimeoutMs ?? 15000;
  const maxPending = Math.max(1, opts.maxPending ?? 8);
  let child: ChildProcessWithoutNullStreams | null = null;
  let st: ReaderState = 'starting';
  let exits = 0;
  let stopped = false;
  let nextId = 1;
  let pumping = false;
  const pending = new Map<number, Job>();
  /** Jobs accepted but not yet written, in order. A timeout pulls a job out of here so it is never written. */
  const queue: Job[] = [];
  const listeners: ((s: ReaderState) => void)[] = [];
  const setState = (s: ReaderState) => {
    if (s === st) return;
    st = s;
    for (const l of listeners) l(s);
  };
  const settleReject = (job: Job, why: string) => {
    if (job.settled) return;
    job.settled = true;
    job.rgba = null;
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    pending.delete(job.id);
    const i = queue.indexOf(job);
    if (i >= 0) queue.splice(i, 1);
    job.reject(new Error(why));
  };
  const settleResolve = (job: Job, value: { text: string; ms: number }) => {
    if (job.settled) return;
    job.settled = true;
    job.rgba = null;
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    pending.delete(job.id);
    job.resolve(value);
  };
  const failAll = (why: string) => {
    queue.length = 0;
    for (const job of [...pending.values()]) settleReject(job, why);
  };
  const fail = (why: string) => {
    if (st === 'failed') return;
    log('name-reader', 'error', 'reader.failed', { why, exits });
    setState('failed');
    failAll(why);
    if (child && child.exitCode === null) child.kill();
    child = null;
  };

  /** Resolves when stdin can take another line. A destroyed stream or a child that has exited resolves too. */
  const untilWritable = (c: ChildProcessWithoutNullStreams) => {
    const stdin = c.stdin;
    if (stdin.destroyed || !stdin.writableNeedDrain) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        stdin.off('drain', finish);
        stdin.off('close', finish);
        stdin.off('error', finish);
        c.off('exit', finish);
        resolve();
      };
      stdin.on('drain', finish);
      stdin.on('close', finish);
      stdin.on('error', finish);
      c.on('exit', finish);
    });
  };

  /**
   * Writes one line and resolves once the stream has accepted it (write returned true, or 'drain' fired).
   * The listener is attached before write(), so a drain that happens inside the write is not missed.
   */
  const writeLine = (c: ChildProcessWithoutNullStreams, line: string) => {
    const stdin = c.stdin;
    if (stdin.destroyed || !stdin.writable) return Promise.reject(new Error('reader-down'));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        stdin.off('drain', onDrain);
        stdin.off('error', onFail);
        stdin.off('close', onFail);
        c.off('exit', onFail);
      };
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };
      const onDrain = () => finish();
      const onFail = () => finish(new Error('reader-down'));
      stdin.on('drain', onDrain);
      stdin.on('error', onFail);
      stdin.on('close', onFail);
      c.on('exit', onFail);
      let accepted = false;
      try {
        accepted = stdin.write(line);
      } catch (e) {
        finish(e instanceof Error ? e : new Error('reader-down'));
        return;
      }
      // false means the line sits past writableHighWaterMark. writableLength is that backlog; wait for it to drain
      // before any further write, or a slow helper keeps every crop in this process.
      if (accepted && stdin.writableLength <= STDIN_BYTE_CAP) finish();
    });
  };

  const pump = async () => {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length && child && !stopped) {
        const c = child;
        const job = queue[0];
        if (!job || job.settled || !job.rgba) {
          if (queue[0] === job) queue.shift();
          continue;
        }
        if (c.stdin.destroyed || !c.stdin.writable) break;
        if (c.stdin.writableNeedDrain || c.stdin.writableLength > STDIN_BYTE_CAP) {
          await untilWritable(c);
          continue;
        }
        const rgba = job.rgba;
        job.rgba = null;
        if (queue[0] === job) queue.shift();
        try {
          await writeLine(c, encodeLine(job.id, job.width, job.height, rgba));
        } catch {
          if (!job.settled) settleReject(job, 'reader-down');
          break;
        }
      }
    } finally {
      pumping = false;
      if (queue.length && child && !stopped) void pump();
    }
  };

  const send = (width: number, height: number, rgba: Uint8Array) =>
    new Promise<{ text: string; ms: number }>((resolve, reject) => {
      if (!child || st === 'failed' || stopped) {
        reject(new Error('reader-down'));
        return;
      }
      if (pending.size >= maxPending) {
        reject(new Error('reader-busy'));
        return;
      }
      const job: Job = {
        id: nextId++,
        width,
        height,
        rgba,
        settled: false,
        resolve,
        reject,
        timer: null,
      };
      job.timer = setTimeout(() => settleReject(job, 'reader-timeout'), timeoutMs);
      pending.set(job.id, job);
      queue.push(job);
      void pump();
    });

  const launch = () => {
    const t0 = Date.now();
    let ready = false;
    log('name-reader', 'info', 'reader.start', { attempt: exits + 1 });
    let c: ChildProcessWithoutNullStreams;
    try {
      c = spawn(
        opts.powershell ?? 'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', opts.script],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      );
    } catch (e) {
      fail(`spawn: ${(e as Error).message}`);
      return;
    }
    child = c;
    const startTimer = setTimeout(() => {
      if (!ready && child === c) fail('start-timeout');
    }, startTimeoutMs);
    let buf = '';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > STDOUT_BYTE_CAP && !buf.includes('\n')) {
        log('name-reader', 'warn', 'reader.noise', { line: 'stdout buffer dropped' });
        buf = '';
        return;
      }
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/^﻿/, '').trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let m: {
          id?: number;
          text?: string;
          ms?: number;
          ready?: boolean;
          fatal?: string;
          error?: string;
          lang?: string;
        };
        try {
          m = JSON.parse(line);
        } catch {
          log('name-reader', 'warn', 'reader.noise', { line: line.slice(0, 200) });
          continue;
        }
        if (m.fatal) {
          fail(m.fatal);
          return;
        }
        if (m.ready) {
          // one dummy crop through the whole stdin path, so the first draft read is warm
          void send(WARM_W, WARM_H, warmCrop()).then(
            (r) => {
              ready = true;
              clearTimeout(startTimer);
              log('name-reader', 'info', 'reader.ready', {
                ms: Date.now() - t0,
                engineMs: m.ms,
                warmMs: r.ms,
                lang: m.lang,
                pid: c.pid,
              });
              if (child === c) setState('ready');
            },
            (e: Error) => {
              if (!stopped) fail(`warm: ${e.message}`);
            },
          );
          continue;
        }
        if (typeof m.id === 'number') {
          const p = pending.get(m.id);
          if (!p) continue;
          if (m.error) log('name-reader', 'warn', 'reader.error', { error: m.error });
          settleResolve(p, { text: m.text ?? '', ms: m.ms ?? 0 });
        }
      }
      if (buf.length > STDOUT_BYTE_CAP) {
        log('name-reader', 'warn', 'reader.noise', { line: 'stdout buffer dropped' });
        buf = '';
      }
    });
    c.stderr.setEncoding('utf8');
    c.stderr.on('data', (d: string) => log('name-reader', 'warn', 'reader.stderr', { text: d.slice(0, 300) }));
    c.stdin.on('error', () => {}); // a write after the child died: the exit handler deals with it
    c.on('error', (e) => {
      clearTimeout(startTimer);
      if (child === c) fail(`spawn: ${e.message}`);
    });
    c.on('exit', (code, signal) => {
      clearTimeout(startTimer);
      if (child !== c) return;
      child = null;
      failAll('reader-exit');
      if (stopped) return;
      exits++;
      log('name-reader', 'warn', 'reader.exit', { code, signal, exits });
      if (st === 'failed') return;
      if (exits >= 2) {
        fail('exited twice');
        return;
      }
      log('name-reader', 'info', 'reader.restart', {});
      setState('starting');
      launch();
    });
  };
  launch();

  return {
    read: (w, h, rgba) => (st === 'ready' ? send(w, h, rgba) : Promise.reject(new Error('reader-down'))),
    state: () => st,
    onState: (cb) => listeners.push(cb),
    pid: () => child?.pid,
    stop: () => {
      stopped = true;
      failAll('reader-stopped');
      const c = child;
      child = null;
      if (c && c.exitCode === null) {
        try {
          c.stdin.end();
        } catch {
          /* already closed */
        }
        try {
          c.kill();
        } catch {
          /* already gone */
        }
      }
    },
  };
}
