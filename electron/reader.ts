import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface, type Interface } from 'node:readline'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { log } from '../src/core/log'
import { ReadError, ReadQueue, type OcrRow } from '../src/core/readQueue'

export type ReaderStatus = 'starting' | 'ready' | 'failed' | 'off'

export interface ReaderHandle {
  status: ReaderStatus
  detail?: string
  read(id: string, width: number, height: number, rgba: string, timeoutMs?: number): Promise<OcrRow>
  retry(): Promise<void>
  pid(): number | null
  stop(): void
}

const here = dirname(fileURLToPath(import.meta.url))

function helperPath(): string {
  const beside = join(process.resourcesPath ?? '', 'ocr-helper.ps1')
  if (existsSync(beside)) return beside
  return join(here, 'ocr-helper.ps1')
}

export function startReader(onWindows: boolean, devTools: boolean): ReaderHandle {
  if (!onWindows) {
    return {
      status: 'off',
      detail: 'not-windows',
      read: async () => {
        throw new ReadError('down')
      },
      retry: async () => {},
      pid: () => null,
      stop: () => {},
    }
  }
  let child: ChildProcessWithoutNullStreams | null = null
  let lines: Interface | null = null
  let status: ReaderStatus = 'starting'
  let exits = 0
  let stopped = false
  let manual = false
  let readyTimer: NodeJS.Timeout | null = null
  let api: ReaderHandle
  const queue = new ReadQueue({
    write: (line) => {
      if (!child?.stdin.writable) throw new ReadError('down')
      return child.stdin.write(line)
    },
    onDrain: (cb) => {
      child?.stdin.once('drain', cb)
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => {
      if (timer) clearTimeout(timer as NodeJS.Timeout)
    },
  })

  const launch = () => {
    lines?.close()
    const script = helperPath()
    child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stderr.resume()
    lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      try {
        const row = JSON.parse(line) as OcrRow
        if (row && typeof row.id === 'string') queue.settle({ id: row.id, text: row.text ?? '', ms: row.ms ?? 0 })
      } catch {
        /* a banner line from the host is not a result */
      }
    })
    child.on('exit', () => {
      if (manual) {
        manual = false
        return
      }
      queue.failAll(stopped ? 'down' : 'exit')
      if (stopped) return
      exits += 1
      if (exits === 1) {
        log('reader.exit', { exits })
        log('reader.restart', {})
        launch()
        void api.read('warm', 160, 48, warm, 15000).then(markReady, markFailed)
        return
      }
      status = 'failed'
      log('reader.failed', { exits })
    })
  }

  const markReady = () => {
    status = 'ready'
    if (readyTimer) clearTimeout(readyTimer)
    log('reader.ready', { ms: Date.now() - started })
  }
  const markFailed = (error: unknown) => {
    if (stopped || status === 'ready') return
    if (exits === 1 && status === 'starting') return
    status = 'failed'
    if (readyTimer) clearTimeout(readyTimer)
    log('reader.failed', { reason: error instanceof ReadError ? error.code : 'warm' })
  }

  const started = Date.now()
  launch()
  const warm = Buffer.alloc(160 * 48 * 4, 255).toString('base64')
  readyTimer = setTimeout(() => {
    if (status === 'starting') {
      status = 'failed'
      log('reader.failed', { reason: 'start-timeout' })
    }
  }, 15000)

  api = {
    get status() {
      return status
    },
    read(id, width, height, rgba, timeoutMs) {
      if (status === 'failed' || stopped || !child) return Promise.reject(new ReadError('down'))
      return queue.submit(id, width, height, rgba, timeoutMs)
    },
    async retry() {
      if (stopped) return
      if (!devTools && status !== 'failed') return
      manual = true
      child?.kill()
      exits = Math.max(0, exits - 1)
      status = 'starting'
      launch()
      void api.read('warm', 160, 48, warm, 15000).then(markReady, markFailed)
    },
    pid: () => child?.pid ?? null,
    stop() {
      stopped = true
      if (readyTimer) clearTimeout(readyTimer)
      readyTimer = null
      queue.failAll('down')
      lines?.close()
      lines = null
      child?.kill()
      child = null
    },
  }
  void api.read('warm', 160, 48, warm, 15000).then(markReady, markFailed)
  return api
}
