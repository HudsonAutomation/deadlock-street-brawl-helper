import type { MemoryWatchConfig } from '../brawl/memoryWatch';
import { formatGb } from '../brawl/memoryWatch';

export interface MemoryReading {
  at: number;
  game: { name: string; workingSet: number; privateBytes: number } | null;
  app: { workingSet: number; privateBytes: number };
  warning: string | null;
}

export function MemoryPanel(props: {
  config: MemoryWatchConfig;
  reading: MemoryReading | null;
  onChange: (next: MemoryWatchConfig) => void;
}) {
  const set = (patch: Partial<MemoryWatchConfig>) => props.onChange({ ...props.config, ...patch });
  const game = props.reading?.game ?? null;
  return (
    <section className="panel" aria-label="Memory">
      <h2>Memory</h2>
      <p>Reads process memory totals only. It does not read or change the game.</p>
      <p>
        Deadlock:{' '}
        {game
          ? `${game.name}, private ${formatGb(game.privateBytes)}, working set ${formatGb(game.workingSet)}`
          : 'not running'}
      </p>
      <p>
        Deadlock Assistant: private {formatGb(props.reading?.app.privateBytes ?? null)}, working set{' '}
        {formatGb(props.reading?.app.workingSet ?? null)}
      </p>
      {props.reading?.warning && <p className="problem">{props.reading.warning}</p>}
      <label>
        <input
          type="checkbox"
          checked={props.config.enabled}
          onChange={(event) => set({ enabled: event.target.checked })}
        />
        Warn when memory is high
      </label>
      <label>
        Deadlock warning at
        <input
          type="number"
          min={1}
          step={0.5}
          value={props.config.gameGb}
          onChange={(event) => set({ gameGb: Number(event.target.value) || props.config.gameGb })}
        />
        GB
      </label>
      <label>
        Deadlock Assistant warning at
        <input
          type="number"
          min={0.5}
          step={0.1}
          value={props.config.appGb}
          onChange={(event) => set({ appGb: Number(event.target.value) || props.config.appGb })}
        />
        GB
      </label>
      <label>
        Warn again after another
        <input
          type="number"
          min={0.5}
          step={0.5}
          value={props.config.stepGb}
          onChange={(event) => set({ stepGb: Number(event.target.value) || props.config.stepGb })}
        />
        GB
      </label>
    </section>
  );
}
