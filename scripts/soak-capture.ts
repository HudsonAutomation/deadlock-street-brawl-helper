/**
 * Shows capture memory stays flat. This does not open a game window.
 * It runs the same loop the app uses, with a fake grabber, for several hundred frames.
 *
 *   npm run soak:capture
 */
import { BufferPool } from '../src/core/bufferPool'
import { CaptureLoop, type GameTarget } from '../src/core/captureLoop'

const pool = new BufferPool()
const game: GameTarget = { x: 0, y: 0, width: 2560, height: 1440, foreground: true, id: 'soak' }
const loop = new CaptureLoop({
  source: {
    target: () => game,
    grab(_x, _y, width, height) {
      const buffer = pool.acquire(width, height)
      if (buffer) buffer.bgra[0] = 1
      return buffer
    },
    close() {},
  },
  probe: true,
  schedule: () => 0,
  cancel: () => {},
  onEvent: () => {},
})
loop.wanted = true
loop.pace = 'draft'
loop.step()
const before = pool.stats()
const bytes = process.memoryUsage().arrayBuffers
for (let i = 0; i < 400; i++) loop.step()
const after = pool.stats()
const grew = process.memoryUsage().arrayBuffers - bytes
const report = { before, after, arrayBuffersGrew: grew }
console.log(JSON.stringify(report))
const flat = after.bytes === before.bytes && after.allocated === before.allocated && after.inUse === 0 && grew < 1024 * 1024
if (!flat) process.exit(1)
