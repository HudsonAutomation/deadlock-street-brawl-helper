import { useEffect, useState } from 'react';
import type { Ability, Hero, Item } from './types';
import { img, loadCore, type Manifest } from './data/load';
import { BrawlView } from './components/BrawlView';
import { MyPicksPanel } from './components/MyPicksPanel';
import { TierList } from './components/TierList';
import { debugDefault } from './brawl/debugMode';
import { DEFAULT_MY_PICKS, isMyPicksStore } from './brawl/myPicks';
import { TitleBar } from './components/TitleBar';
import { MemoryPanel, type MemoryReading } from './components/MemoryPanel';
import { DEFAULT_MEMORY_WATCH, isMemoryWatchConfig, type MemoryWatchConfig } from './brawl/memoryWatch';
import { usePersisted, isNumber, isString } from './hooks/usePersisted';

const INFERNUS = 1;

const TABS = [
  { key: 'advisor', label: 'Draft advisor' },
  { key: 'picks', label: 'My Picks' },
  { key: 'tiers', label: 'Street Brawl Tier List' },
  { key: 'memory', label: 'Memory' },
] as const;
type Tab = (typeof TABS)[number]['key'];
const isTab = (v: unknown): v is Tab => isString(v) && TABS.some((t) => t.key === v);

export default function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [heroes, setHeroes] = useState<Hero[]>([]);
  const [abilities, setAbilities] = useState<Ability[]>([]);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [heroId, setHeroId] = usePersisted('heroId', isNumber, INFERNUS);
  const [tab, setTab] = usePersisted<Tab>('tab', isTab, 'advisor');
  const [memoryConfig, setMemoryConfig] = usePersisted<MemoryWatchConfig>(
    'memoryWatch',
    isMemoryWatchConfig,
    DEFAULT_MEMORY_WATCH,
  );
  const [memoryReading, setMemoryReading] = useState<MemoryReading | null>(null);
  const [myPicks, setMyPicks] = usePersisted('myPicks', isMyPicksStore, DEFAULT_MY_PICKS);
  const [heroNotRead, setHeroNotRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [debug, setDebug] = useState(() => debugDefault(__APP_VERSION__, import.meta.env.DEV)); // Debug panel: on in dev and rc builds
  const [now] = useState(Date.now);
  const [changeHero, setChangeHero] = useState(false);
  const [heroPinned, setHeroPinned] = useState(false); // the user chose a hero: the scoreboard read no longer overrides it
  const [heroSource, setHeroSource] = useState<'detected' | 'manual'>('manual');
  const [heroGuessed, setHeroGuessed] = useState(false); // no loading-screen name this match: the hero is a portrait guess
  const handleHero = (id: number, source: 'detected' | 'manual' = 'manual') => {
    setHeroId(id);
    setHeroSource(source);
  };

  useEffect(() => {
    loadCore()
      .then(([i, h, a, m]) => {
        setItems(i);
        setHeroes([...h].sort((a, b) => a.name.localeCompare(b.name)));
        setAbilities(a);
        setManifest(m);
      })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    window.brawlAPI?.setMemoryConfig(memoryConfig);
  }, [memoryConfig]);

  useEffect(() => {
    const api = window.brawlAPI;
    if (!api?.getMemory) return;
    void api.getMemory().then((row) => setMemoryReading(row as MemoryReading));
    return api.onMemory?.((row) => setMemoryReading(row as MemoryReading));
  }, []);

  // Ctrl+Shift+D (and the tray's "Debug panel" entry) toggles the Debug panel.
  useEffect(() => {
    if (!__DEV_TOOLS__) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDebug((d) => !d);
      }
    };
    window.addEventListener('keydown', onKey);
    const off = window.brawlAPI?.onDebugToggle?.(() => setDebug((d) => !d));
    return () => {
      window.removeEventListener('keydown', onKey);
      off?.();
    };
  }, []);

  const hero = heroes.find((h) => h.id === heroId);

  if (error)
    return (
      <>
        <TitleBar debug={debug} />
        <div className="error">{error}</div>
      </>
    );
  if (!hero)
    return (
      <>
        <TitleBar debug={debug} />
        <div className="loading">Loading snapshots…</div>
      </>
    );

  const fetchedAt = manifest?.brawl?.fetched_at ?? manifest?.fetched_at;
  const fetchedDate = fetchedAt?.slice(0, 10);
  const ageDays = fetchedAt ? Math.floor((now - Date.parse(fetchedAt)) / 86400000) : null;
  const stale = ageDays !== null && ageDays > 14;
  const heroKnown = !heroNotRead && (heroPinned || heroSource === 'detected' || heroGuessed);
  const pickHeroId = heroKnown ? hero.id : myPicks.fallbackHeroId;

  return (
    <>
      <TitleBar debug={debug} />
      <header className="app-header">
        {tab === 'advisor' && <img className="hero-portrait" src={img(hero.images.small)} alt="" />}
        <div>
          <h1>
            {tab === 'advisor'
              ? hero.name
              : tab === 'picks'
                ? 'My Picks'
                : tab === 'memory'
                  ? 'Memory'
                  : 'Street Brawl Tier List'}
            {tab === 'advisor' && heroGuessed && !heroPinned ? (
              <span className="hero-auto-badge hero-guessed-badge" title="Guessed from the scoreboard portraits">
                guessed
              </span>
            ) : (
              tab === 'advisor' &&
              heroSource === 'detected' && (
                <span className="hero-auto-badge" title="Read from the loading screen">
                  auto
                </span>
              )
            )}
          </h1>
          {tab === 'advisor' ? (
            heroSource === 'detected' && !changeHero ? (
              <button className="link-btn" onClick={() => setChangeHero(true)}>
                change
              </button>
            ) : (
              <>
                <select
                  className="hero-select"
                  value={heroId}
                  onChange={(e) => {
                    setHeroPinned(true);
                    handleHero(Number(e.target.value), 'manual');
                  }}
                  aria-label="Select hero"
                >
                  {heroes.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
                {heroPinned && (
                  <button
                    className="link-btn"
                    onClick={() => {
                      setHeroPinned(false);
                      setChangeHero(false);
                    }}
                  >
                    auto-detect
                  </button>
                )}
              </>
            )
          ) : tab === 'tiers' ? (
            <div className="sub">
              Heroes and items graded by win rate and usage, data from the 30 days to {fetchedDate}
              {ageDays !== null && (
                <span className={stale ? 'stale' : ''}>
                  {' '}
                  ({ageDays} day{ageDays === 1 ? '' : 's'} old)
                </span>
              )}
            </div>
          ) : null}
        </div>
      </header>
      <nav className="tabs" role="tablist" aria-label="View">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={tab === t.key ? 'active' : ''}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {/* BrawlView stays mounted on both tabs: it owns the capture loop and the hidden <video>. */}
      <div hidden={tab !== 'advisor'}>
        <BrawlView
          pinned={heroPinned}
          hero={hero}
          heroes={heroes}
          items={items}
          abilities={abilities}
          onHero={handleHero}
          onGuessed={setHeroGuessed}
          debug={debug}
          myPicks={myPicks}
          pickHeroId={pickHeroId}
          onHeroNotRead={setHeroNotRead}
        />
      </div>
      <div hidden={tab !== 'picks'}>
        <MyPicksPanel
          heroes={heroes}
          items={items}
          store={myPicks}
          setStore={setMyPicks}
          liveHeroId={pickHeroId}
          heroNotRead={!heroKnown}
        />
      </div>
      {/* Kept mounted too: unmounting refetched the tier list, flashed "Loading…" and reset its filters on every switch. */}
      <div hidden={tab !== 'tiers'}>
        <TierList heroes={heroes} items={items} />
      </div>
      <div hidden={tab !== 'memory'}>
        <MemoryPanel config={memoryConfig} reading={memoryReading} onChange={setMemoryConfig} />
      </div>
      {memoryReading?.warning && tab !== 'memory' && <p className="problem">{memoryReading.warning}</p>}
      <footer>
        Data: deadlock-api.com (aggregate analytics, assets). See the{' '}
        <a href="https://github.com/Gidntsquia/deadlock-street-brawl-helper/wiki/Street-Brawl-Advisor">
          Street Brawl Advisor
        </a>{' '}
        wiki page for the scoring function.
      </footer>
    </>
  );
}
