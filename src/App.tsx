import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { auth, onAuthStateChanged, signInLocalAccount, signOutLocalAccount, type LocalUser as User } from './services/localAuth';
import { Activity, BarChart3, Clock3, Crosshair, Layers, Maximize2, MoreHorizontal, Palette, RotateCcw, Search, Star, User as UserIcon, Wallet, X } from 'lucide-react';
import { PanelLoadVeil, usePanelBoot } from './components/PanelLoadVeil';
import { AssetSearchModal } from './components/AssetSearchModal';
import { AuthAccountModal } from './components/AuthAccountModal';
import { CandleColorModal } from './components/CandleColorModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IndicatorLibraryModal } from './components/IndicatorLibraryModal';
import { PaperTradingModal } from './components/PaperTradingModal';
import { AssetHomeScreen } from './components/AssetHomeScreen';
import { AccountOverviewScreen } from './components/AccountOverviewScreen';
import { TerminalChart, type TerminalChartHandle } from './components/TerminalChart';
import { type FinInstrument } from './services/financialSources';
import { fetchFinCandles, fetchFinQuote } from './services/financialAdapters';
import { INDICATOR_CATALOG } from './indicators/calculations';
import { type IndicatorDefinition, type IndicatorInstance } from './indicators/types';
import {
  ALL_TIMEFRAMES,
  TIMEFRAME_SECONDS,
  fetch24hrTicker,
  fetchKlines,
  fetchSymbolMeta,
  formatCompactVolume,
  formatPrice,
  getBackupCandles,
  getCachedKlines,
  getCachedTickerSync,
  getStaleCachedKlines,
  getSupportedTimeframes,
  getSyncedBinanceNowMs,
  inferPrecisionFromCandles,
  loadIdbKlinesFallback,
  prefetchKlines,
  resetNetworkCooldowns,
  saveBackupCandles,
  subscribeMarketStream,
  warmupSymbolsBackground,
} from './services/binanceApi';
import {
  DEFAULT_PAPER_BALANCE,
  MAX_MULTI_POSITIONS_PER_SUBMIT,
  advanceOrderEnvelopeTracker,
  applyAssetOrderTargets,
  closePaperOrder,
  createOrderEnvelopeTracker,
  createPaperOrders,
  evaluateAutoTriggers,
  getPaperAssetKey,
  type OrderEnvelopeTracker,
  type OrderPriceEnvelope,
} from './services/paperTradingEngine';
import {
  clearIndicatorDeletionSync,
  clearWatchlistDeletionSync,
  createDefaultIndicators,
  loadIndicatorsDeletedSync,
  loadLocalIndicatorsSync,
  loadLocalPaperTradingStateSync,
  loadLocalWatchlistSync,
  loadLocalWorkspacePrefSync,
  loadPaperTradingStateFromIdb,
  loadWatchlistDeletedSync,
  loadWorkspaceBackupFromIdb,
  mergeIndicatorInstancesAcrossTiers,
  mergeIndicatorParamPatch,
  mergePaperOrderLists,
  mergeWatchlistItemsAcrossTiers,
  recordIndicatorDeletionSync,
  recordWatchlistDeletionSync,
  sanitizeLocalWatchlistItems,
  sanitizeSavedIndicatorsList,
  saveLocalIndicatorsSync,
  saveLocalPaperTradingStateDual,
  saveLocalWatchlistSync,
  saveLocalWorkspacePrefSync,
  saveWorkspaceBackupToIdb,
  type IndicatorTierSource,
} from './services/paperStorage';
import {
  enqueueLocalPaperWrite,
  enqueueLocalWorkspaceWrite,
  fetchLocalPaperState,
  getLocalDbStatus,
  hasPendingLocalWrite,
  fetchLocalWorkspace,
  flushLocalWrites,
  hasPendingLocalPaperWrite,
  memoryPaperStore,
  resetLocalDbBackoff,
  shouldSkipLocalDbAttempt,
} from './services/localPersistence';
import {
  clearLocalWorkspaceCaches,
  computeIndicatorsListSignature,
  deleteLocalWatchlistItem,
  ensureLocalProfile,
  fetchAllLocalWorkspaceOnce,
  createLocalPaperOrdersBatch,
  settleLocalPaperOrdersBatch,
  updateLocalPaperOrderTargetsBatch,
  saveLocalPaperAccountBalance,
  saveLocalWorkspacePreference,
  subscribeLocalPaperTrading,
  subscribeLocalWorkspace,
  saveLocalIndicatorsToDb,
  upsertLocalWatchlistItem,
  type WatchlistRecord,
} from './services/localWorkspaceDb';
import {
  DEFAULT_CANDLE_COLORS,
  sanitizeCandleColors,
  type Candle,
  type CandleColorConfig,
  type LiveTicker,
  type MarketType,
  type SymbolAsset,
  type Timeframe,
} from './types/market';
import { type PaperOrder, type PaperOrderSide } from './types/paperTrading';
import {
  isTimeframeSupportedForMarket,
  safeJsonParse,
  validateAddIndicatorAction,
  validateAuthPhotoUrl,
  validateCandleColorsInput,
  validateClosePaperOrderAction,
  validateIndicatorUpdateAction,
  validateLastActivity,
  validateMarket,
  validateOpenPaperOrderInput,
  validatePaperBalanceUpdate,
  validateRemoveIndicatorAction,
  validateSymbol,
  validateSymbolAsset,
  validateTargetsForOrdersDetailed,
  validateTimeframeForMarket,
  validateToggleIndicatorAction,
  validateWatchlistItemInput,
} from './validation/index';
import { installDeviceScaleEngine } from './services/deviceScale';

type MainScreen = 'assets' | 'chart' | 'trade' | 'history' | 'account';
const LOCAL_MAIN_SCREEN_KEY = 'pm_terminal_main_screen_v6';
const LOCAL_CROSSHAIR_KEY = 'pm_chart_crosshair_enabled_v1';
const SCREEN_TRANSITION_MS = 480;
const SCREEN_TRANSITION_SWAP_MS = 170;
const SCREEN_META: Record<MainScreen, { label: string }> = {
  assets: { label: 'Aset' },
  chart: { label: 'Chart' },
  trade: { label: 'Trade' },
  history: { label: 'Riwayat' },
  account: { label: 'Akun' },
};

function readMainScreen(): MainScreen {
  if (typeof window === 'undefined') return 'chart';
  try {
    const raw = window.localStorage.getItem(LOCAL_MAIN_SCREEN_KEY);
    return raw === 'chart' || raw === 'trade' || raw === 'history' || raw === 'account' || raw === 'assets' ? raw : 'chart';
  } catch {
    return 'chart';
  }
}

/** Crosshair is enabled by default; an explicit local preference survives reloads. */
function readCrosshairPreference(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(LOCAL_CROSSHAIR_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

function saveCrosshairPreference(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_CROSSHAIR_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private/restricted browsing contexts.
  }
}

function resolveTimeframeForMarket(tf: Timeframe, market: MarketType): Timeframe {
  return isTimeframeSupportedForMarket(tf, market) ? tf : '1m';
}

function getSafePhotoUrl(rawUrl: string | null | undefined): string | null {
  const res = validateAuthPhotoUrl(rawUrl);
  return res.ok ? res.value : null;
}

// fitur jam WITA dihapus dari aplikasi (permintaan produk).
// Sinkronisasi waktu server tetap berjalan untuk kebutuhan stream kline.

const INITIAL_INDICATORS: IndicatorInstance[] = createDefaultIndicators();

function filterValidIndicators(rawList: unknown): IndicatorInstance[] {
  return sanitizeSavedIndicatorsList(rawList);
}

const INITIAL_BAR_LIMIT = 1000;
const CORE_PREFETCH_TFS: Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

function capCandlesLength(list: Candle[]): Candle[] {
  return list.length > INITIAL_BAR_LIMIT ? list.slice(list.length - INITIAL_BAR_LIMIT) : list;
}

interface FavoriteAssetTarget {
  symbol: string;
  market: MarketType;
}

const LOCAL_FAVORITES_KEY = 'bt_local_favorites_v1';

function getLocalFavorites(): FavoriteAssetTarget[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FavoriteAssetTarget =>
        Boolean(item) &&
        typeof item.symbol === 'string' &&
        (item.market === 'spot' || item.market === 'futures')
    );
  } catch {
    return [];
  }
}

function setLocalFavorites(list: FavoriteAssetTarget[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_FAVORITES_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

interface LastActivity {
  symbol: string;
  market: MarketType;
  timeframe: Timeframe;
}

const LOCAL_LAST_ACTIVITY_KEY = 'bt_last_activity_v2';

function getLastActivity(): LastActivity {
  if (typeof window === 'undefined') return { symbol: 'BTCUSDT', market: 'spot', timeframe: '15m' };
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(LOCAL_LAST_ACTIVITY_KEY); } catch { return { symbol: 'BTCUSDT', market: 'spot', timeframe: '15m' }; }
  if (!raw) return { symbol: 'BTCUSDT', market: 'spot', timeframe: '15m' };
  const parsedRes = safeJsonParse<unknown>(raw, 'lastActivity', 4096);
  if (!parsedRes.ok) return { symbol: 'BTCUSDT', market: 'spot', timeframe: '15m' };
  const actRes = validateLastActivity(parsedRes.value);
  return actRes.ok ? actRes.value : { symbol: 'BTCUSDT', market: 'spot', timeframe: '15m' };
}

function setLastActivity(activity: LastActivity): void {
  if (typeof window === 'undefined') return;
  const actRes = validateLastActivity(activity);
  if (!actRes.ok) return;
  try {
    window.localStorage.setItem(LOCAL_LAST_ACTIVITY_KEY, JSON.stringify(actRes.value));
  } catch {
    // Ignore storage quota errors
  }
}

const LOCAL_CANDLE_COLORS_KEY = 'bt_candle_colors_v1';

function loadSavedCandleColorsSync(): CandleColorConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_CANDLE_COLORS };
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(LOCAL_CANDLE_COLORS_KEY); } catch { return { ...DEFAULT_CANDLE_COLORS }; }
  if (!raw) return { ...DEFAULT_CANDLE_COLORS };
  const parsedRes = safeJsonParse<unknown>(raw, 'candleColors', 4096);
  if (!parsedRes.ok) return { ...DEFAULT_CANDLE_COLORS };
  const validRes = validateCandleColorsInput(parsedRes.value);
  return sanitizeCandleColors(validRes.ok ? validRes.value : parsedRes.value);
}

function saveCandleColorsSync(colors: CandleColorConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_CANDLE_COLORS_KEY, JSON.stringify(colors));
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const [activeScreen, setActiveScreen] = useState<MainScreen>(() => readMainScreen());
  useEffect(() => {
    try { window.localStorage.setItem(LOCAL_MAIN_SCREEN_KEY, activeScreen); } catch { /* local screen restore is best effort */ }
  }, [activeScreen]);
  const [crosshairEnabled, setCrosshairEnabled] = useState<boolean>(() => readCrosshairPreference());
  useEffect(() => { saveCrosshairPreference(crosshairEnabled); }, [crosshairEnabled]);

  // Device scale engine: maps the real viewport to the logical design width
  // and drives the pm-tier / pm-orient / pm-short classes on <html>.
  useEffect(() => installDeviceScaleEngine(), []);

  // UI sound feedback is synthesized (no audio assets) and always on: every
  // button press plays a sound via the global capture listener (soundEngine).

  const [initialActivity] = useState(() => getLastActivity());
  const [symbol, setSymbol] = useState(initialActivity.symbol);
  const [market, setMarket] = useState<MarketType>(initialActivity.market);
  const [timeframe, setTimeframe] = useState<Timeframe>(initialActivity.timeframe);
  useEffect(() => {
    setLastActivity({ symbol, market, timeframe });
  }, [symbol, market, timeframe]);
  const [pricePrecision, setPricePrecision] = useState(2);
  const [tickSize, setTickSize] = useState(0.01);

  const [candles, setCandles] = useState<Candle[]>([]);
  const candlesRef = useRef<Candle[]>(candles);
  candlesRef.current = candles;
  const [candlesContextKey, setCandlesContextKey] = useState('');
  const candlesContextKeyRef = useRef(candlesContextKey);
  candlesContextKeyRef.current = candlesContextKey;
  const [liveVerifiedContextKey, setLiveVerifiedContextKey] = useState('');
  const [liveVerifiedTickerKey, setLiveVerifiedTickerKey] = useState('');
  const [ticker, setTicker] = useState<{ value: LiveTicker; market: MarketType } | null>(null);
  // aset non-Binance (OKX, Kraken, Frankfurter, …).
  const [finInstrument, setFinInstrument] = useState<FinInstrument | null>(null);
  const finInstrumentRef = useRef<FinInstrument | null>(null);
  finInstrumentRef.current = finInstrument;
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  // mode pencarian – 'assets' (lengkap & detail, Workspace Aset) atau
  // 'chart' (ringkas & kosong tanpa pengelompokan, langsung dari Chart).
  const [searchMode, setSearchMode] = useState<'assets' | 'chart'>('assets');
  const openAssetSearch = useCallback((mode: 'assets' | 'chart') => {
    setSearchMode(mode);
    setIsSearchOpen(true);
  }, []);
  const [assetHomeView, setAssetHomeView] = useState<'all' | 'ranking' | 'favorites'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<
    'connecting' | 'live' | 'reconnecting' | 'error'
  >('connecting');

  const [isIndicatorsOpen, setIsIndicatorsOpen] = useState(false);
  const [isCandleColorOpen, setIsCandleColorOpen] = useState(false);
  const [isTradeWorkspaceOpen, setIsTradeWorkspaceOpen] = useState(activeScreen === 'trade' || activeScreen === 'history');
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const [isQuickActionsOpen, setIsQuickActionsOpen] = useState(false);
  const [editingIndicatorId, setEditingIndicatorId] = useState<string | null>(null);
  // Workspace transition: a brief premium loading veil between workspaces.
  const [screenTransition, setScreenTransition] = useState<{ label: string; phase: 'in' | 'out' } | null>(null);
  const screenTransitionTimersRef = useRef<number[]>([]);
  const clearScreenTransitionTimers = useCallback(() => {
    const timers = screenTransitionTimersRef.current;
    screenTransitionTimersRef.current = [];
    timers.forEach((timer) => window.clearTimeout(timer));
  }, []);
  const navigateMainScreen = useCallback((screen: MainScreen) => {
    clearScreenTransitionTimers();
    const label = SCREEN_META[screen]?.label ?? '';
    setScreenTransition({ label, phase: 'in' });
    screenTransitionTimersRef.current.push(window.setTimeout(() => {
      setActiveScreen(screen);
      setIsSearchOpen(false);
      setIsIndicatorsOpen(false);
      setIsCandleColorOpen(false);
      setIsTradeWorkspaceOpen(screen === 'trade' || screen === 'history');
      setIsAccountOpen(false);
      setIsQuickActionsOpen(false);
    }, SCREEN_TRANSITION_SWAP_MS));
    screenTransitionTimersRef.current.push(window.setTimeout(() => {
      setScreenTransition((current) => (current ? { ...current, phase: 'out' } : current));
    }, SCREEN_TRANSITION_MS - 170));
    screenTransitionTimersRef.current.push(window.setTimeout(() => {
      setScreenTransition(null);
    }, SCREEN_TRANSITION_MS));
  }, [clearScreenTransitionTimers]);
  useEffect(() => clearScreenTransitionTimers, [clearScreenTransitionTimers]);
  const [candleColors, setCandleColors] = useState<CandleColorConfig>(() =>
    loadSavedCandleColorsSync()
  );

  useEffect(() => {
    saveCandleColorsSync(candleColors);
  }, [candleColors]);

  const appRootRef = useRef<HTMLDivElement>(null);
  const chartHandleRef = useRef<TerminalChartHandle>(null);

  const [activeIndicators, setActiveIndicators] = useState<IndicatorInstance[]>(() => {
    const saved = loadLocalIndicatorsSync();
    return saved ? filterValidIndicators(saved.indicators) : INITIAL_INDICATORS;
  });
  const latestIndicatorsRef = useRef<IndicatorInstance[]>(activeIndicators);
  latestIndicatorsRef.current = activeIndicators;
  const userMutatedIndicatorsRef = useRef(false);
  const userMutatedWatchlistRef = useRef(false);
  const userMutatedWorkspaceRef = useRef(false);
  const userMutatedCandleColorsRef = useRef(false);
  const hasSavedIndicatorsTierRef = useRef(false);
  const hydratedScopedWorkspaceUidRef = useRef<string | null>(null);
  const lastLocalIndicatorEditAtMsRef = useRef(0);
  const hasSettledAuthIndicatorsHydrationRef = useRef(false);
  const pendingWorkspaceBackupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingIndicatorLocalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Paper Trading State (device-only: runtime memory -> IndexedDB -> LocalStorage)
  const initialLocalPaper = useMemo(() => {
    const local = loadLocalPaperTradingStateSync();
    memoryPaperStore.init(local.orders, local.balance, local.initialBalance);
    return local;
  }, []);
  const [paperBalance, setPaperBalance] = useState<number>(initialLocalPaper.balance);
  const [paperInitialBalance, setPaperInitialBalance] = useState<number>(
    initialLocalPaper.initialBalance
  );
  const [paperOrders, setPaperOrders] = useState<PaperOrder[]>(initialLocalPaper.orders);
  const [paperLivePrices, setPaperLivePrices] = useState<Record<string, number>>({});
  const latestPaperLivePricesRef = useRef<Record<string, number>>(paperLivePrices);
  latestPaperLivePricesRef.current = paperLivePrices;
  const paperPriceUpdatedAtRef = useRef<Record<string, number>>({});
  // Perf guards: throttle per-tick React state churn + reuse the filtered open-order list.
  const paperLiveStateSyncAtRef = useRef(0);
  const lastPaperEvalRunAtRef = useRef(0);
  const openOrdersCacheRef = useRef<{ source: PaperOrder[]; open: PaperOrder[] }>({
    source: [],
    open: [],
  });
  const latestPaperRef = useRef({
    balance: paperBalance,
    initialBalance: paperInitialBalance,
    orders: paperOrders,
  });
  latestPaperRef.current = {
    balance: paperBalance,
    initialBalance: paperInitialBalance,
    orders: paperOrders,
  };
  const hasHydratedIdbRef = useRef(false);
  const guestMutatedBeforeIdbRef = useRef(false);
  const settlingPaperIdsRef = useRef<Set<string>>(new Set());
  const recentlySettledOrdersRef = useRef<Map<string, PaperOrder>>(new Map());
  const postEntryEnvelopesRef = useRef<Map<string, OrderEnvelopeTracker>>(new Map());
  const latestCandlesMetaRef = useRef<{ assetKey: string; candles: Candle[] }>({
    assetKey: '',
    candles: [],
  });
  const evaluateAndSettlePaperOrdersSyncRef = useRef<
    (feedUpdate?: {
      assetKey: string;
      price?: number;
      updatedAtMs?: number;
      candleBars?: ReadonlyArray<Candle>;
    }) => void
  >(() => {});
  const initializedLocalPaperUidRef = useRef<string | null>(null);
  const authSessionGenRef = useRef(0);
  const prevAuthUidRef = useRef<string | null>(null);
  const localDbHydratedUidRef = useRef<string | null>(null);
  const localAttachedUidRef = useRef<string | null>(null);
  const attachLocalSubscriptionsRef = useRef<(() => void) | null>(null);
  const paperWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueuePaperWrite = useCallback((task: () => Promise<void>) => {
    const next = paperWriteQueueRef.current.then(task, task);
    paperWriteQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const enqueueBatchedPaperWrite = useCallback(
    (task: () => Promise<void>) => enqueuePaperWrite(task),
    [enqueuePaperWrite]
  );

  const commitPaperMemoryAndLocal = useCallback(
    (balance: number, initialBalance: number, orders: PaperOrder[], uid?: string | null) => {
      memoryPaperStore.init(orders, balance, initialBalance);
      saveLocalPaperTradingStateDual(
        {
          balance,
          initialBalance,
          orders,
          updatedAtMs: Date.now(),
        },
        uid ?? undefined
      );
    },
    []
  );

  const persistPaperLocal = useCallback(
    (
      targetUser: User | null,
      payload: {
        balance?: number;
        initialBalance?: number;
        orders?: PaperOrder[];
        auditAction?: string;
        auditDetails?: string;
      }
    ) => {
      if (!targetUser || !targetUser.isLocalAccount) return;
      resetLocalDbBackoff();
      enqueueLocalPaperWrite(targetUser.uid, payload);
      void flushLocalWrites(targetUser.uid);
    },
    []
  );

  // akun lokal & Local Persistence State (non-blocking: chart always mounts immediately)
  const [user, setUser] = useState<User | null>(null);
  const latestUserRef = useRef<User | null>(user);
  latestUserRef.current = user;
  const [authLoading, setAuthLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState<'local' | 'saving' | 'error'>('local');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistRecord[]>([]);
  const latestWatchlistRef = useRef<WatchlistRecord[]>(watchlist);
  latestWatchlistRef.current = watchlist;
  const latestCandleColorsRef = useRef<CandleColorConfig>(candleColors);
  latestCandleColorsRef.current = candleColors;
  const [localFavorites, setLocalFavoritesState] = useState<FavoriteAssetTarget[]>(() =>
    getLocalFavorites()
  );
  const latestLocalFavoritesRef = useRef<FavoriteAssetTarget[]>(localFavorites);
  latestLocalFavoritesRef.current = localFavorites;
  const mergedGuestFavoritesRef = useRef<string | null>(null);

  const loadingMoreRef = useRef(false);
  const hasMoreHistoryRef = useRef(true);
  const historyAbortRef = useRef<AbortController | null>(null);
  const historyContextKey = `${symbol}:${market}:${timeframe}`;
  const historyContextKeyRef = useRef(historyContextKey);
  historyContextKeyRef.current = historyContextKey;
  const [reloadNonce, setReloadNonce] = useState(0);
  const prevAssetRef = useRef<{ symbol: string; market: MarketType }>({
    symbol: 'BTCUSDT',
    market: 'spot',
  });

  // Local persistence coordination refs (prevents echo writes & handles debounced updates)
  const isHydratingWorkspaceRef = useRef(false);
  const isHydratingIndicatorsRef = useRef(false);
  const hasWorkspaceSnapshotRef = useRef(false);
  const hasIndicatorsSnapshotRef = useRef(false);
  const knownLocalIndicatorSigsRef = useRef<Map<string, string>>(new Map());
  const lastPersistedWorkspaceSigRef = useRef<string | null>(null);
  const lastPersistedIndicatorsSigRef = useRef<string | null>(null);
  const latestLocalStateRef = useRef({
    symbol,
    market,
    timeframe,
    pricePrecision,
    activeIndicators,
  });
  latestLocalStateRef.current = {
    symbol,
    market,
    timeframe,
    pricePrecision,
    activeIndicators,
  };

  // sumber non-Binance membatasi timeframe per kemampuan penyedia.
  const supportedTimeframes = useMemo(() => {
    if (finInstrument) {
      const labels = ALL_TIMEFRAMES.filter((item) => finInstrument.tfs.includes(item.value));
      return labels.length > 0 ? labels : getSupportedTimeframes(market);
    }
    return getSupportedTimeframes(market);
  }, [market, finInstrument]);

  // Listen to akun lokal state and attach real-time database lokal workspace listeners
  useEffect(() => {
    let unsubWorkspace: (() => void) | null = null;
    let unsubPaper: (() => void) | null = null;
    let activeRun = true;

    const unsubAuth = onAuthStateChanged(auth, (nextUser) => {
      if (unsubWorkspace) {
        unsubWorkspace();
        unsubWorkspace = null;
      }
      if (unsubPaper) {
        unsubPaper();
        unsubPaper = null;
      }

      authSessionGenRef.current += 1;
      const myGen = authSessionGenRef.current;
      const nextUid = nextUser?.uid ?? null;
      if (prevAuthUidRef.current !== nextUid) {
        clearLocalWorkspaceCaches();
        guestMutatedBeforeIdbRef.current = false;
        userMutatedWatchlistRef.current = false;
        hydratedScopedWorkspaceUidRef.current = null;
        if (nextUid !== null) {
          userMutatedIndicatorsRef.current = false;
          userMutatedWorkspaceRef.current = false;
          userMutatedCandleColorsRef.current = false;
          hasSavedIndicatorsTierRef.current = false;
        }
        prevAuthUidRef.current = nextUid;
      }
      localDbHydratedUidRef.current = null;
      localAttachedUidRef.current = null;
      attachLocalSubscriptionsRef.current = null;

      hasWorkspaceSnapshotRef.current = false;
      hasIndicatorsSnapshotRef.current = false;
      hasSettledAuthIndicatorsHydrationRef.current = false;
      knownLocalIndicatorSigsRef.current = new Map();
      lastPersistedWorkspaceSigRef.current = null;
      lastPersistedIndicatorsSigRef.current = null;

      const applyHydratedIndicators = (next: IndicatorInstance[]) => {
        const clean = filterValidIndicators(next);
        latestIndicatorsRef.current = clean;
        setActiveIndicators(clean);
        return clean;
      };
      const withIdbTimeout = <T,>(promise: Promise<T | null>, ms = 1500): Promise<T | null> =>
        Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

      if (!nextUser) {
        setUser(null);
        latestUserRef.current = null;
        setAuthLoading(false);
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice(null);
        setWatchlist([]);
        mergedGuestFavoritesRef.current = null;
        settlingPaperIdsRef.current.clear();
        recentlySettledOrdersRef.current.clear();
        initializedLocalPaperUidRef.current = null;

        memoryPaperStore.setScope(null);
        const localPaper = loadLocalPaperTradingStateSync();
        memoryPaperStore.init(localPaper.orders, localPaper.balance, localPaper.initialBalance);
        latestPaperRef.current = {
          balance: localPaper.balance,
          initialBalance: localPaper.initialBalance,
          orders: localPaper.orders,
        };
        setPaperBalance(localPaper.balance);
        setPaperInitialBalance(localPaper.initialBalance);
        setPaperOrders(localPaper.orders);
        hasHydratedIdbRef.current = false;

        void loadPaperTradingStateFromIdb().then((idbState) => {
          if (!activeRun || myGen !== authSessionGenRef.current) {
            hasHydratedIdbRef.current = true;
            return;
          }
          if (idbState) {
            const idbUpdatedAt = idbState.updatedAtMs ?? 0;
            const liveSnap = latestPaperRef.current;
            const mergedOrders = mergePaperOrderLists(liveSnap.orders, idbState.orders);
            const adoptIdbBalance =
              !guestMutatedBeforeIdbRef.current &&
              (idbState.orders.length > liveSnap.orders.length ||
                idbUpdatedAt >= (localPaper.updatedAtMs ?? 0));
            const nextBalance = adoptIdbBalance ? idbState.balance : liveSnap.balance;
            const nextInitial = adoptIdbBalance
              ? idbState.initialBalance
              : liveSnap.initialBalance;
            memoryPaperStore.init(mergedOrders, nextBalance, nextInitial);
            latestPaperRef.current = {
              balance: nextBalance,
              initialBalance: nextInitial,
              orders: mergedOrders,
            };
            setPaperBalance(nextBalance);
            setPaperInitialBalance(nextInitial);
            setPaperOrders(mergedOrders);
          }
          hasHydratedIdbRef.current = true;
        });

        const guestLocalInd = loadLocalIndicatorsSync();
        if (guestLocalInd && !userMutatedIndicatorsRef.current) {
          hasSavedIndicatorsTierRef.current = true;
          applyHydratedIndicators(guestLocalInd.indicators);
        }

        const guestWlTombstones = loadWatchlistDeletedSync('guest');
        const guestIndTombstones = loadIndicatorsDeletedSync('guest');

        void loadWorkspaceBackupFromIdb('guest').then((backup) => {
          if (!activeRun || myGen !== authSessionGenRef.current || !backup) return;

          let hasLsActivity = false;
          try { hasLsActivity = typeof window !== 'undefined' && Boolean(window.localStorage.getItem(LOCAL_LAST_ACTIVITY_KEY)); } catch { hasLsActivity = false; }
          if (!hasLsActivity && !userMutatedWorkspaceRef.current && backup.symbol) {
            setSymbol(backup.symbol);
            setMarket(backup.market === 'futures' ? 'futures' : 'spot');
            if (backup.timeframe) setTimeframe(backup.timeframe as Timeframe);
          }

          if (backup.candleColorsJson && !userMutatedCandleColorsRef.current) {
            let hasLsColors = false;
            try { hasLsColors = typeof window !== 'undefined' && Boolean(window.localStorage.getItem(LOCAL_CANDLE_COLORS_KEY)); } catch { hasLsColors = false; }
            if (!hasLsColors) {
              try {
                const parsedColors = sanitizeCandleColors(JSON.parse(backup.candleColorsJson));
                setCandleColors(parsedColors);
                saveCandleColorsSync(parsedColors);
              } catch {
                // Ignore malformed candle colors backup
              }
            }
          }

          if (backup.watchlistJson && !userMutatedWatchlistRef.current) {
            try {
              const parsedWl = JSON.parse(backup.watchlistJson) as unknown;
              if (Array.isArray(parsedWl)) {
                const idbWl = sanitizeLocalWatchlistItems(parsedWl);
                const lsWl = getLocalFavorites().map((f) => ({
                  id: `${f.symbol}_${f.market}`,
                  symbol: f.symbol,
                  market: f.market,
                  note: '',
                  updatedAtMs: 0,
                }));
                const mergedGuestWl = mergeWatchlistItemsAcrossTiers(
                  [lsWl, idbWl],
                  guestWlTombstones
                );
                const targets = mergedGuestWl.map((w) => ({ symbol: w.symbol, market: w.market }));
                latestLocalFavoritesRef.current = targets;
                setLocalFavoritesState(targets);
                setLocalFavorites(targets);
              }
            } catch {
              // Ignore malformed guest watchlist backup
            }
          }

          if (!userMutatedIndicatorsRef.current && backup.indicatorsJson) {
            try {
              const parsedInd = JSON.parse(backup.indicatorsJson) as unknown;
              if (Array.isArray(parsedInd)) {
                const idbInds = filterValidIndicators(parsedInd);
                const mergedGuestInds = guestLocalInd
                  ? mergeIndicatorInstancesAcrossTiers(
                      [
                        { items: guestLocalInd.indicators, updatedAtMs: guestLocalInd.updatedAtMs },
                        { items: idbInds, updatedAtMs: backup.updatedAtMs ?? 0 },
                      ],
                      guestIndTombstones
                    )
                  : idbInds;
                hasSavedIndicatorsTierRef.current = true;
                applyHydratedIndicators(mergedGuestInds);
                saveLocalIndicatorsSync({
                  indicators: mergedGuestInds,
                  updatedAtMs: Math.max(guestLocalInd?.updatedAtMs ?? 0, backup.updatedAtMs ?? Date.now()),
                  dirtyLocalSave: false,
                });
              }
            } catch {
              // Ignore malformed IDB backup
            }
          }
        });
        return;
      }

      if (!nextUser.isLocalAccount) {
        setUser(nextUser);
        latestUserRef.current = nextUser;
        setAuthLoading(false);
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice(null);
        return;
      }

      setUser(nextUser);
      latestUserRef.current = nextUser;
      setAuthLoading(false);
      setSyncStatus('saving');
      setSyncError(null);
      setLocalNotice(null);

      // Phase 1 (<2ms): Scope Memory RAM & hydrate fast user-scoped local snapshots
      const scopedLocalPref = loadLocalWorkspacePrefSync(nextUser.uid);
      if (scopedLocalPref && !userMutatedWorkspaceRef.current) {
        isHydratingWorkspaceRef.current = true;
        setSymbol(scopedLocalPref.symbol);
        setMarket(scopedLocalPref.market);
        setTimeframe(
          resolveTimeframeForMarket(scopedLocalPref.timeframe as Timeframe, scopedLocalPref.market)
        );
        if (scopedLocalPref.candleColorsJson && !userMutatedCandleColorsRef.current) {
          try {
            setCandleColors(sanitizeCandleColors(JSON.parse(scopedLocalPref.candleColorsJson)));
          } catch {
            // Ignore
          }
        }
        setTimeout(() => {
          isHydratingWorkspaceRef.current = false;
        }, 0);
      }
      hydratedScopedWorkspaceUidRef.current = nextUser.uid;

      const scopedLocalIndicators = loadLocalIndicatorsSync(nextUser.uid);
      if (scopedLocalIndicators) {
        hasSavedIndicatorsTierRef.current = true;
        applyHydratedIndicators(scopedLocalIndicators.indicators);
      }

      const wlTombstonesInit = loadWatchlistDeletedSync(nextUser.uid);
      const scopedLocalWatchlist = loadLocalWatchlistSync(nextUser.uid);
      const guestSeedWl = getLocalFavorites().map((f) => ({
        id: `${f.symbol}_${f.market}`,
        symbol: f.symbol,
        market: f.market,
        note: '',
        updatedAtMs: 0,
      }));
      const phase1Watchlist = mergeWatchlistItemsAcrossTiers(
        [scopedLocalWatchlist?.items ?? [], guestSeedWl],
        wlTombstonesInit
      );
      if (phase1Watchlist.length > 0 || scopedLocalWatchlist) {
        latestWatchlistRef.current = phase1Watchlist;
        setWatchlist(phase1Watchlist);
      }

      memoryPaperStore.setScope(nextUser.uid);
      const scopedLocalPaper = loadLocalPaperTradingStateSync(nextUser.uid);
      memoryPaperStore.init(
        scopedLocalPaper.orders,
        scopedLocalPaper.balance,
        scopedLocalPaper.initialBalance
      );
      latestPaperRef.current = {
        balance: scopedLocalPaper.balance,
        initialBalance: scopedLocalPaper.initialBalance,
        orders: scopedLocalPaper.orders,
      };
      setPaperBalance(scopedLocalPaper.balance);
      setPaperInitialBalance(scopedLocalPaper.initialBalance);
      setPaperOrders(scopedLocalPaper.orders);
      hasHydratedIdbRef.current = false;

      // Phase 2 (~5ms): Hydrate full unlimited dataset from user-scoped IndexedDB
      const idbPaperPromise = withIdbTimeout(loadPaperTradingStateFromIdb(nextUser.uid));
      const idbWorkspacePromise = withIdbTimeout(loadWorkspaceBackupFromIdb(nextUser.uid));

      void idbPaperPromise.then((idbState) => {
        if (
          !activeRun ||
          myGen !== authSessionGenRef.current ||
          auth.currentUser?.uid !== nextUser.uid
        ) {
          return;
        }
        if (idbState) {
          const liveSnap = latestPaperRef.current;
          const mergedOrders = mergePaperOrderLists(liveSnap.orders, idbState.orders);
          const localPaperAlreadyHydrated = localDbHydratedUidRef.current === nextUser.uid;
          const adoptIdbBalance =
            !localPaperAlreadyHydrated &&
            ((idbState.updatedAtMs ?? 0) >= (scopedLocalPaper.updatedAtMs ?? 0) ||
              idbState.orders.length > liveSnap.orders.length);
          const nextBal = adoptIdbBalance ? idbState.balance : liveSnap.balance;
          const nextInit = adoptIdbBalance ? idbState.initialBalance : liveSnap.initialBalance;
          memoryPaperStore.init(mergedOrders, nextBal, nextInit);
          latestPaperRef.current = {
            balance: nextBal,
            initialBalance: nextInit,
            orders: mergedOrders,
          };
          setPaperBalance(nextBal);
          setPaperInitialBalance(nextInit);
          setPaperOrders(mergedOrders);
        }
        hasHydratedIdbRef.current = true;
      });

      void idbWorkspacePromise.then((wsBackup) => {
        if (
          !activeRun ||
          myGen !== authSessionGenRef.current ||
          auth.currentUser?.uid !== nextUser.uid ||
          !wsBackup
        ) {
          return;
        }
        if (
          !hasWorkspaceSnapshotRef.current &&
          !userMutatedWorkspaceRef.current &&
          (!scopedLocalPref || (wsBackup.updatedAtMs ?? 0) > scopedLocalPref.updatedAtMs)
        ) {
          setSymbol((prev) => (prev === wsBackup.symbol ? prev : wsBackup.symbol));
          setMarket((prev) =>
            wsBackup.market === 'futures' || wsBackup.market === 'spot' ? wsBackup.market : prev
          );
          setTimeframe((prev) => (wsBackup.timeframe ? (wsBackup.timeframe as Timeframe) : prev));
        }
        if (
          wsBackup.candleColorsJson &&
          !userMutatedCandleColorsRef.current &&
          (!scopedLocalPref?.candleColorsJson ||
            (wsBackup.updatedAtMs ?? 0) > (scopedLocalPref?.updatedAtMs ?? 0))
        ) {
          try {
            setCandleColors(sanitizeCandleColors(JSON.parse(wsBackup.candleColorsJson)));
          } catch {
            // Ignore malformed candleColors IDB backup
          }
        }
        const latestLocalInd = loadLocalIndicatorsSync(nextUser.uid);
        if (
          !hasIndicatorsSnapshotRef.current &&
          !userMutatedIndicatorsRef.current &&
          wsBackup.indicatorsJson
        ) {
          try {
            const parsedInd = JSON.parse(wsBackup.indicatorsJson) as unknown;
            if (Array.isArray(parsedInd)) {
              const idbInds = filterValidIndicators(parsedInd);
              const indTombstones = loadIndicatorsDeletedSync(nextUser.uid);
              const merged = latestLocalInd
                ? mergeIndicatorInstancesAcrossTiers(
                    [
                      { items: latestIndicatorsRef.current, updatedAtMs: latestLocalInd.updatedAtMs },
                      { items: idbInds, updatedAtMs: wsBackup.updatedAtMs ?? 0 },
                    ],
                    indTombstones
                  )
                : idbInds;
              hasSavedIndicatorsTierRef.current = true;
              const clean = applyHydratedIndicators(merged);
              saveLocalIndicatorsSync(
                {
                  indicators: clean,
                  updatedAtMs: Math.max(latestLocalInd?.updatedAtMs ?? 0, wsBackup.updatedAtMs || Date.now()),
                  dirtyLocalSave: Boolean(latestLocalInd?.dirtyLocalSave),
                },
                nextUser.uid
              );
            }
          } catch {
            // Ignore malformed IDB backup
          }
        }
        if (wsBackup.watchlistJson && !userMutatedWatchlistRef.current) {
          try {
            const parsedWl = JSON.parse(wsBackup.watchlistJson) as unknown;
            if (Array.isArray(parsedWl)) {
              const idbWl = sanitizeLocalWatchlistItems(parsedWl);
              const curTombstones = loadWatchlistDeletedSync(nextUser.uid);
              const mergedWl = mergeWatchlistItemsAcrossTiers(
                [latestWatchlistRef.current, idbWl],
                curTombstones
              );
              latestWatchlistRef.current = mergedWl;
              setWatchlist(mergedWl);
              saveLocalWatchlistSync(
                {
                  items: mergedWl,
                  updatedAtMs: Math.max(
                    loadLocalWatchlistSync(nextUser.uid)?.updatedAtMs ?? 0,
                    wsBackup.updatedAtMs || Date.now()
                  ),
                  dirtyLocalSave: Boolean(loadLocalWatchlistSync(nextUser.uid)?.dirtyLocalSave),
                },
                nextUser.uid
              );
            }
          } catch {
            // Ignore malformed IDB backup
          }
        }
      });

      // Phase 3: Flush queued local mutations and reconcile device-local storage copies
      // (IndexedDB, LocalStorage, and runtime memory) and restore missing local records safely.
      void (async () => {
        resetLocalDbBackoff();
        const [, idbPaper, wsBackup] = await Promise.all([
          flushLocalWrites(nextUser.uid).catch(() => false),
          idbPaperPromise,
          idbWorkspacePromise,
        ]);

        const localUid = nextUser.uid;
        if (
          !activeRun ||
          myGen !== authSessionGenRef.current ||
          auth.currentUser?.uid !== nextUser.uid
        ) {
          return;
        }

        const [localPaperRes, localWorkspaceRes, localSnapshotRes] = await Promise.allSettled([
          fetchLocalPaperState(localUid),
          fetchLocalWorkspace(localUid),
          fetchAllLocalWorkspaceOnce(nextUser.uid),
        ]);

        if (
          !activeRun ||
          myGen !== authSessionGenRef.current ||
          auth.currentUser?.uid !== nextUser.uid
        ) {
          return;
        }

        const storedPaper = localPaperRes.status === 'fulfilled' ? localPaperRes.value : null;
        const storedWorkspace = localWorkspaceRes.status === 'fulfilled' ? localWorkspaceRes.value : null;
        const localSnapshot = localSnapshotRes.status === 'fulfilled' ? localSnapshotRes.value : null;

        // 1. PAPER TRADING: Aggregate orders from local runtime, IndexedDB and LocalStorage backups
        const liveSnap = latestPaperRef.current;
        let mergedOrders = liveSnap.orders;
        if (idbPaper && idbPaper.orders.length > 0) {
          mergedOrders = mergePaperOrderLists(mergedOrders, idbPaper.orders);
        }
        if (storedPaper && storedPaper.orders.length > 0) {
          mergedOrders = mergePaperOrderLists(mergedOrders, storedPaper.orders);
        }
        if (localSnapshot && localSnapshot.paperOrders.length > 0) {
          mergedOrders = mergePaperOrderLists(mergedOrders, localSnapshot.paperOrders);
        }
        const finalMergedOrders = mergedOrders.map(
          (o) => recentlySettledOrdersRef.current.get(o.orderId) ?? o
        );

        if (storedPaper) {
          localDbHydratedUidRef.current = nextUser.uid;
        }

        const localPaperAccount = localSnapshot?.paperAccount ?? null;
        const localHasPending =
          hasPendingLocalPaperWrite(nextUser.uid) || recentlySettledOrdersRef.current.size > 0;
        const localIsCustom =
          liveSnap.balance !== 10000 ||
          liveSnap.initialBalance !== 10000 ||
          liveSnap.orders.length > 0 ||
          (idbPaper !== null &&
            (idbPaper.balance !== 10000 ||
              idbPaper.initialBalance !== 10000 ||
              idbPaper.orders.length > 0));
        const localSeedBal =
          idbPaper &&
          ((idbPaper.updatedAtMs ?? 0) >= (scopedLocalPaper.updatedAtMs ?? 0) ||
            idbPaper.orders.length > scopedLocalPaper.orders.length)
            ? idbPaper.balance
            : liveSnap.balance;
        const localSeedInit =
          idbPaper &&
          ((idbPaper.updatedAtMs ?? 0) >= (scopedLocalPaper.updatedAtMs ?? 0) ||
            idbPaper.orders.length > scopedLocalPaper.orders.length)
            ? idbPaper.initialBalance
            : liveSnap.initialBalance;

        const storedPaperIsCustom = Boolean(
          storedPaper &&
            (storedPaper.balance !== 10000 ||
              storedPaper.initialBalance !== 10000 ||
              storedPaper.orders.length > 0)
        );
        const localAccountIsCustom = Boolean(
          localPaperAccount && (localPaperAccount.balance !== 10000 || localPaperAccount.initialBalance !== 10000)
        );

        let nextBal = localSeedBal;
        let nextInit = localSeedInit;
        if (localHasPending) {
          nextBal = localSeedBal;
          nextInit = localSeedInit;
        } else if (storedPaperIsCustom && storedPaper) {
          nextBal = storedPaper.balance;
          nextInit = storedPaper.initialBalance;
        } else if (localAccountIsCustom && localPaperAccount) {
          nextBal = localPaperAccount.balance;
          nextInit = localPaperAccount.initialBalance;
        } else if (localIsCustom) {
          nextBal = localSeedBal;
          nextInit = localSeedInit;
        } else if (storedPaper) {
          nextBal = storedPaper.balance;
          nextInit = storedPaper.initialBalance;
        } else if (localPaperAccount) {
          nextBal = localPaperAccount.balance;
          nextInit = localPaperAccount.initialBalance;
        }

        memoryPaperStore.init(finalMergedOrders, nextBal, nextInit);
        latestPaperRef.current = {
          balance: nextBal,
          initialBalance: nextInit,
          orders: finalMergedOrders,
        };
        setPaperBalance(nextBal);
        setPaperInitialBalance(nextInit);
        setPaperOrders(finalMergedOrders);
        saveLocalPaperTradingStateDual(
          {
            balance: nextBal,
            initialBalance: nextInit,
            orders: finalMergedOrders,
            updatedAtMs: Date.now(),
          },
          nextUser.uid
        );

        // Backfill database lokal if missing orders or balance differs from merged state
        if (storedPaper) {
          const storedIds = new Set(storedPaper.orders.map((o) => o.orderId));
          const missingInLocalLedger = finalMergedOrders.filter((o) => !storedIds.has(o.orderId));
          const balanceDiffers =
            storedPaper.balance !== nextBal || storedPaper.initialBalance !== nextInit;
          if (missingInLocalLedger.length > 0 || balanceDiffers) {
            persistPaperLocal(nextUser, {
              balance: nextBal,
              initialBalance: nextInit,
              orders: missingInLocalLedger,
              auditAction: 'MERGE_LOCAL_RECORDS',
            });
          }
        } else if (finalMergedOrders.length > 0 || nextBal !== 10000 || nextInit !== 10000) {
          persistPaperLocal(nextUser, {
            balance: nextBal,
            initialBalance: nextInit,
            orders: finalMergedOrders,
            auditAction: 'BACKFILL_LOCAL_RECORDS',
          });
        }

        if (!localPaperAccount || localPaperAccount.balance !== nextBal || localPaperAccount.initialBalance !== nextInit) {
          void enqueuePaperWrite(() =>
            saveLocalPaperAccountBalance(nextUser.uid, nextBal, nextInit)
          ).catch(() => undefined);
        }

        // 2. INDICATORS: Aggregate from all local persisted copies
        const latestLocalInd = loadLocalIndicatorsSync(nextUser.uid);
        let idbInds: IndicatorInstance[] | null = null;
        if (wsBackup?.indicatorsJson) {
          try {
            const parsed = JSON.parse(wsBackup.indicatorsJson) as unknown;
            if (Array.isArray(parsed)) idbInds = filterValidIndicators(parsed);
          } catch {
            // Ignore malformed JSON
          }
        }
        let workspaceBackupIndicators: IndicatorInstance[] | null = null;
        if (storedWorkspace?.indicatorsJson) {
          try {
            const parsed = JSON.parse(storedWorkspace.indicatorsJson) as unknown;
            if (Array.isArray(parsed)) workspaceBackupIndicators = filterValidIndicators(parsed);
          } catch {
            // Ignore malformed JSON
          }
        }
        const localSnapshotIndicators = localSnapshot?.indicators ?? null;
        if (localSnapshot && localSnapshot.indicatorSigs.size > 0 && knownLocalIndicatorSigsRef.current.size === 0) {
          knownLocalIndicatorSigsRef.current = localSnapshot.indicatorSigs;
        }

        const indTombstones = loadIndicatorsDeletedSync(nextUser.uid);
        const indicatorSources: IndicatorTierSource[] = [];
        if (latestLocalInd || userMutatedIndicatorsRef.current) {
          indicatorSources.push({
            items: latestIndicatorsRef.current,
            updatedAtMs: latestLocalInd?.updatedAtMs ?? Date.now(),
          });
        }
        if (idbInds !== null) {
          indicatorSources.push({
            items: idbInds,
            updatedAtMs: wsBackup?.updatedAtMs ?? 0,
          });
        }
        if (workspaceBackupIndicators !== null) {
          indicatorSources.push({
            items: workspaceBackupIndicators,
            updatedAtMs: storedWorkspace?.updatedAtMs ?? 0,
          });
        }
        if (localSnapshotIndicators !== null) {
          indicatorSources.push({
            items: localSnapshotIndicators,
            updatedAtMs: 0,
          });
        }

        const hasAnySavedIndicators = indicatorSources.length > 0;
        hasSavedIndicatorsTierRef.current = hasAnySavedIndicators;

        const mergedInds = hasAnySavedIndicators
          ? mergeIndicatorInstancesAcrossTiers(indicatorSources, indTombstones)
          : latestIndicatorsRef.current;

        isHydratingIndicatorsRef.current = true;
        hasIndicatorsSnapshotRef.current = true;
        hasSettledAuthIndicatorsHydrationRef.current = true;
        const cleanMergedInds = applyHydratedIndicators(mergedInds);
        const mergedIndSig = computeIndicatorsListSignature(cleanMergedInds);
        const snapshotIndicatorSignature = localSnapshotIndicators ? computeIndicatorsListSignature(localSnapshotIndicators) : '';
        saveLocalIndicatorsSync(
          {
            indicators: cleanMergedInds,
            updatedAtMs: Date.now(),
            dirtyLocalSave: mergedIndSig !== snapshotIndicatorSignature,
          },
          nextUser.uid
        );
        setTimeout(() => {
          isHydratingIndicatorsRef.current = false;
        }, 0);

        if (localSnapshotIndicators === null || mergedIndSig !== snapshotIndicatorSignature) {
          void saveLocalIndicatorsToDb(
            nextUser.uid,
            cleanMergedInds,
            knownLocalIndicatorSigsRef.current
          )
            .then((nextSigs) => {
              knownLocalIndicatorSigsRef.current = nextSigs;
              if (computeIndicatorsListSignature(latestIndicatorsRef.current) === mergedIndSig) {
                lastPersistedIndicatorsSigRef.current = mergedIndSig;
                saveLocalIndicatorsSync(
                  {
                    indicators: latestIndicatorsRef.current,
                    updatedAtMs: Date.now(),
                    dirtyLocalSave: false,
                  },
                  nextUser.uid
                );
              }
            })
            .catch(() => undefined);
        } else if (mergedIndSig === snapshotIndicatorSignature) {
          lastPersistedIndicatorsSigRef.current = mergedIndSig;
        }

        // 3. WATCHLIST: Merge local IndexedDB, LocalStorage and guest favourites
        const wlTombstones = loadWatchlistDeletedSync(nextUser.uid);
        const latestLocalWl = loadLocalWatchlistSync(nextUser.uid)?.items ?? [];
        let idbWl: WatchlistRecord[] = [];
        if (wsBackup?.watchlistJson) {
          try {
            const parsed = JSON.parse(wsBackup.watchlistJson) as unknown;
            if (Array.isArray(parsed)) idbWl = sanitizeLocalWatchlistItems(parsed);
          } catch {
            // Ignore malformed JSON
          }
        }
        let workspaceBackupWatchlist: WatchlistRecord[] = [];
        if (storedWorkspace?.watchlistJson) {
          try {
            const parsed = JSON.parse(storedWorkspace.watchlistJson) as unknown;
            if (Array.isArray(parsed)) workspaceBackupWatchlist = sanitizeLocalWatchlistItems(parsed);
          } catch {
            // Ignore malformed JSON
          }
        }
        const localSnapshotWatchlist = localSnapshot?.watchlist ?? [];
        const guestWl = getLocalFavorites().map((f) => ({
          id: `${f.symbol}_${f.market}`,
          symbol: f.symbol,
          market: f.market,
          note: '',
          updatedAtMs: 0,
        }));

        const mergedWl = mergeWatchlistItemsAcrossTiers(
          [latestWatchlistRef.current, latestLocalWl, idbWl, workspaceBackupWatchlist, localSnapshotWatchlist, guestWl],
          wlTombstones
        );
        mergedGuestFavoritesRef.current = nextUser.uid;
        latestWatchlistRef.current = mergedWl;
        setWatchlist(mergedWl);
        saveLocalWatchlistSync(
          {
            items: mergedWl,
            updatedAtMs: Date.now(),
            dirtyLocalSave: false,
          },
          nextUser.uid
        );

        if (true) {
          const snapshotWatchlistKeys = new Set(localSnapshotWatchlist.map((w) => `${w.symbol}_${w.market}`));
          for (const item of mergedWl) {
            if (!snapshotWatchlistKeys.has(`${item.symbol}_${item.market}`)) {
              void upsertLocalWatchlistItem(nextUser.uid, item.symbol, item.market, item.note).catch(
                () => undefined
              );
            }
          }
        }

        // 4. WORKSPACE PREFERENCES & CANDLE COLORS across ALL tiers
        const localWsMeta = loadLocalWorkspacePrefSync(nextUser.uid);
        let resolvedSymbol = latestLocalStateRef.current.symbol;
        let resolvedMarket = latestLocalStateRef.current.market;
        let resolvedTimeframe = latestLocalStateRef.current.timeframe;
        let resolvedColors = latestCandleColorsRef.current;

        if (!userMutatedWorkspaceRef.current && !localWsMeta?.dirtyLocalSave) {
          if (storedWorkspace && storedWorkspace.symbol) {
            resolvedSymbol = storedWorkspace.symbol;
            resolvedMarket = storedWorkspace.market === 'futures' ? 'futures' : 'spot';
            resolvedTimeframe = (storedWorkspace.timeframe as Timeframe) || '15m';
          } else if (localSnapshot?.workspace) {
            resolvedSymbol = localSnapshot.workspace.symbol;
            resolvedMarket = localSnapshot.workspace.market;
            resolvedTimeframe = localSnapshot.workspace.timeframe;
          } else if (wsBackup?.symbol) {
            resolvedSymbol = wsBackup.symbol;
            resolvedMarket = wsBackup.market === 'futures' ? 'futures' : 'spot';
            resolvedTimeframe = (wsBackup.timeframe as Timeframe) || '15m';
          } else if (localWsMeta?.symbol) {
            resolvedSymbol = localWsMeta.symbol;
            resolvedMarket = localWsMeta.market;
            resolvedTimeframe = localWsMeta.timeframe as Timeframe;
          }
        }

        if (!userMutatedCandleColorsRef.current) {
          const colorCandidateJson =
            storedWorkspace?.candleColorsJson ??
            wsBackup?.candleColorsJson ??
            localWsMeta?.candleColorsJson;
          if (colorCandidateJson) {
            try {
              resolvedColors = sanitizeCandleColors(JSON.parse(colorCandidateJson));
            } catch {
              // Ignore malformed JSON
            }
          }
        }

        resolvedTimeframe = resolveTimeframeForMarket(resolvedTimeframe, resolvedMarket);
        isHydratingWorkspaceRef.current = true;
        hasWorkspaceSnapshotRef.current = true;
        setSymbol(resolvedSymbol);
        setMarket(resolvedMarket);
        setTimeframe(resolvedTimeframe);
        setCandleColors(resolvedColors);
        setLastActivity({
          symbol: resolvedSymbol,
          market: resolvedMarket,
          timeframe: resolvedTimeframe,
        });
        saveCandleColorsSync(resolvedColors);
        const resolvedColorsJson = JSON.stringify(resolvedColors);
        saveLocalWorkspacePrefSync(
          {
            symbol: resolvedSymbol,
            market: resolvedMarket,
            timeframe: resolvedTimeframe,
            candleColorsJson: resolvedColorsJson,
            updatedAtMs: Date.now(),
            dirtyLocalSave: false,
          },
          nextUser.uid
        );
        setTimeout(() => {
          isHydratingWorkspaceRef.current = false;
        }, 0);

        const resolvedIndJson = JSON.stringify(mergedInds);
        const resolvedWlJson = JSON.stringify(mergedWl);
        void saveWorkspaceBackupToIdb(nextUser.uid, {
          symbol: resolvedSymbol,
          market: resolvedMarket,
          timeframe: resolvedTimeframe,
          indicatorsJson: resolvedIndJson,
          watchlistJson: resolvedWlJson,
          candleColorsJson: resolvedColorsJson,
          updatedAtMs: Date.now(),
        });

        const workspaceBackupIndicatorSignature = workspaceBackupIndicators ? computeIndicatorsListSignature(workspaceBackupIndicators) : '';
        const workspaceBackupWatchlistIds = new Set(workspaceBackupWatchlist.map((w) => w.id));
        const missingWorkspaceBackupWatchlistItems = mergedWl.some((w) => !workspaceBackupWatchlistIds.has(w.id));
        if (
          !storedWorkspace ||
          workspaceBackupIndicatorSignature !== mergedIndSig ||
          missingWorkspaceBackupWatchlistItems ||
          !storedWorkspace.candleColorsJson
        ) {
          enqueueLocalWorkspaceWrite(nextUser.uid, {
            symbol: resolvedSymbol,
            market: resolvedMarket,
            timeframe: resolvedTimeframe,
            indicatorsJson: resolvedIndJson,
            watchlistJson: resolvedWlJson,
            candleColorsJson: resolvedColorsJson,
          });
          void flushLocalWrites(nextUser.uid).catch(() => undefined);
        }

        // Workspace lokal telah direkonsiliasi. Penulisan lokal
        // hanya dianggap selesai setelah IndexedDB atau LocalStorage mengonfirmasi penulisan.
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice('Data lokal siap dan tersimpan pada perangkat.');
      })().catch(() => {
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice('Database lokal belum dapat dimuat sepenuhnya. Periksa ruang penyimpanan perangkat.');
      });

      const attachSubscriptions = () => {
        if (
          !activeRun ||
          myGen !== authSessionGenRef.current ||
          auth.currentUser?.uid !== nextUser.uid
        ) {
          return;
        }
        if (localAttachedUidRef.current === nextUser.uid) {
          return;
        }
        localAttachedUidRef.current = nextUser.uid;
        if (unsubWorkspace) {
          unsubWorkspace();
          unsubWorkspace = null;
        }
        if (unsubPaper) {
          unsubPaper();
          unsubPaper = null;
        }
        unsubWorkspace = subscribeLocalWorkspace(nextUser.uid, {
          onWorkspace: (pref) => {
            if (finInstrumentRef.current) {
              // mode aset sumber katalog – snapshot Binance tidak menimpa.
              hasWorkspaceSnapshotRef.current = true;
              return;
            }
            if (!pref) {
              hasWorkspaceSnapshotRef.current = true;
              const snap = latestLocalStateRef.current;
              const initialSig = `${snap.symbol}|${snap.market}|${snap.timeframe}`;
              void saveLocalWorkspacePreference(nextUser.uid, {
                symbol: snap.symbol,
                market: snap.market,
                timeframe: snap.timeframe,
              })
                .then(() => {
                  lastPersistedWorkspaceSigRef.current = initialSig;
                  if (activeRun) {
                    setSyncStatus('local');
                    setSyncError(null);
                    setLocalNotice(null);
                  }
                })
                .catch(() => {
                  if (!activeRun) return;
                  setSyncStatus('local');
                  setSyncError(null);
                  setLocalNotice('Preferensi belum selesai ditulis ke penyimpanan lokal.');
                });
              return;
            }
            // Guard pantulan tulis-lokal: setelah snapshot awal terpasang, state
            // memori adalah sumber kebenaran. Tulisan tertunda yang masih membawa
            // snapshot lama (mis. antrean simpan indikator yang dipicu tepat
            // sebelum pengguna memindah timeframe) tidak boleh mengembalikan
            // symbol/market/timeframe ke pilihan sebelumnya – tegaskan kembali
            // pilihan terbaru ke basis data, bukan sebaliknya.
            const liveSnap = latestLocalStateRef.current;
            const prefSig = `${pref.symbol}|${pref.market}|${pref.timeframe}`;
            const liveSig = `${liveSnap.symbol}|${liveSnap.market}|${liveSnap.timeframe}`;
            if (
              hasWorkspaceSnapshotRef.current &&
              userMutatedWorkspaceRef.current &&
              prefSig !== liveSig
            ) {
              lastPersistedWorkspaceSigRef.current = liveSig;
              void saveLocalWorkspacePreference(nextUser.uid, {
                symbol: liveSnap.symbol,
                market: liveSnap.market,
                timeframe: liveSnap.timeframe,
              }).catch(() => undefined);
              return;
            }
            isHydratingWorkspaceRef.current = true;
            hasWorkspaceSnapshotRef.current = true;
            lastPersistedWorkspaceSigRef.current = `${pref.symbol}|${pref.market}|${pref.timeframe}`;
            setSymbol((prev) => (prev === pref.symbol ? prev : pref.symbol));
            setMarket((prev) => (prev === pref.market ? prev : pref.market));
            setTimeframe((prev) => {
              const nextTf = resolveTimeframeForMarket(pref.timeframe, pref.market);
              return prev === nextTf ? prev : nextTf;
            });
            saveLocalWorkspacePrefSync(
              {
                symbol: pref.symbol,
                market: pref.market,
                timeframe: pref.timeframe,
                candleColorsJson: JSON.stringify(latestCandleColorsRef.current),
                updatedAtMs: Date.now(),
                dirtyLocalSave: false,
              },
              nextUser.uid
            );
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice(null);
            setTimeout(() => {
              isHydratingWorkspaceRef.current = false;
            }, 0);
          },
          onIndicators: (storedIndicators, storedIndicatorSignatures) => {
            knownLocalIndicatorSigsRef.current = storedIndicatorSignatures;
            hasSettledAuthIndicatorsHydrationRef.current = true;

            const localIndMeta = loadLocalIndicatorsSync(nextUser.uid);
            const currentLocal = latestIndicatorsRef.current;
            const currentSig = computeIndicatorsListSignature(currentLocal);
            const storedIndicatorSignature = computeIndicatorsListSignature(storedIndicators);
            const hasLegacyDocs = Array.from(storedIndicatorSignatures.values()).some(
              (sig) => sig === '__legacy_removed__'
            );
            const recentLocalEdit =
              lastLocalIndicatorEditAtMsRef.current > 0 &&
              Date.now() - lastLocalIndicatorEditAtMsRef.current < 15_000;
            const localHasPendingChanges = Boolean(
              localIndMeta?.dirtyLocalSave ||
                userMutatedIndicatorsRef.current ||
                (recentLocalEdit && currentSig !== storedIndicatorSignature)
            );

            if (localHasPendingChanges) {
              hasIndicatorsSnapshotRef.current = true;
              if (currentSig === storedIndicatorSignature) {
                lastPersistedIndicatorsSigRef.current = currentSig;
                saveLocalIndicatorsSync(
                  {
                    indicators: currentLocal,
                    updatedAtMs: Date.now(),
                    dirtyLocalSave: false,
                  },
                  nextUser.uid
                );
              } else if (true) {
                setSyncStatus('saving');
                void saveLocalIndicatorsToDb(
                  nextUser.uid,
                  currentLocal,
                  knownLocalIndicatorSigsRef.current
                )
                  .then((nextSigs) => {
                    knownLocalIndicatorSigsRef.current = nextSigs;
                    if (computeIndicatorsListSignature(latestIndicatorsRef.current) === currentSig) {
                      lastPersistedIndicatorsSigRef.current = currentSig;
                      saveLocalIndicatorsSync(
                        {
                          indicators: latestIndicatorsRef.current,
                          updatedAtMs: Date.now(),
                          dirtyLocalSave: false,
                        },
                        nextUser.uid
                      );
                      setSyncStatus('local');
                      setSyncError(null);
                      setLocalNotice(null);
                    }
                  })
                  .catch(() => {
                    setSyncStatus('local');
                    setSyncError(null);
                    setLocalNotice('Indikator belum selesai ditulis ke penyimpanan lokal.');
                  });
              } else {
                setSyncStatus('local');
                setSyncError(null);
                setLocalNotice('Database indikator lokal tidak tersedia. Periksa ruang penyimpanan.');
              }
              if (currentSig === storedIndicatorSignature) {
                setSyncStatus('local');
                setSyncError(null);
                setLocalNotice(null);
              }
              return;
            }

            if (storedIndicators.length === 0) {
              hasIndicatorsSnapshotRef.current = true;
              const resolvedInds =
                localIndMeta && localIndMeta.indicators.length === 0 && !hasLegacyDocs
                  ? []
                  : currentLocal.length > 0
                    ? currentLocal
                    : INITIAL_INDICATORS;
              const resolvedSig = computeIndicatorsListSignature(resolvedInds);
              isHydratingIndicatorsRef.current = true;
              applyHydratedIndicators(resolvedInds);
              saveLocalIndicatorsSync(
                {
                  indicators: resolvedInds,
                  updatedAtMs: Date.now(),
                  dirtyLocalSave: false,
                },
                nextUser.uid
              );
              setTimeout(() => {
                isHydratingIndicatorsRef.current = false;
              }, 0);

              if (resolvedInds.length > 0 || hasLegacyDocs) {
                void saveLocalIndicatorsToDb(
                  nextUser.uid,
                  resolvedInds,
                  knownLocalIndicatorSigsRef.current
                )
                  .then((nextSigs) => {
                    knownLocalIndicatorSigsRef.current = nextSigs;
                    if (computeIndicatorsListSignature(latestIndicatorsRef.current) === resolvedSig) {
                      lastPersistedIndicatorsSigRef.current = resolvedSig;
                      saveLocalIndicatorsSync(
                        {
                          indicators: latestIndicatorsRef.current,
                          updatedAtMs: Date.now(),
                          dirtyLocalSave: false,
                        },
                        nextUser.uid
                      );
                    }
                  })
                  .then(() => {
                    setSyncStatus('local');
                    setSyncError(null);
                    setLocalNotice(null);
                  })
                  .catch(() => {
                    setSyncStatus('local');
                    setSyncError(null);
                    setLocalNotice('Indikator belum selesai ditulis ke penyimpanan lokal.');
                  });
                setSyncStatus('saving');
              } else {
                lastPersistedIndicatorsSigRef.current = resolvedSig;
                setSyncStatus('local');
                setSyncError(null);
                setLocalNotice(null);
              }
              return;
            }

            const indTombstones = loadIndicatorsDeletedSync(nextUser.uid);
            const finalIndicators = hasSavedIndicatorsTierRef.current
              ? mergeIndicatorInstancesAcrossTiers(
                  [
                    { items: currentLocal, updatedAtMs: localIndMeta?.updatedAtMs ?? 0 },
                    { items: storedIndicators, updatedAtMs: 0 },
                  ],
                  indTombstones
                )
              : storedIndicators;

            isHydratingIndicatorsRef.current = true;
            hasIndicatorsSnapshotRef.current = true;
            hasSavedIndicatorsTierRef.current = true;
            const cleanFinalIndicators = applyHydratedIndicators(finalIndicators);
            const finalSig = computeIndicatorsListSignature(cleanFinalIndicators);
            lastPersistedIndicatorsSigRef.current = finalSig;
            saveLocalIndicatorsSync(
              {
                indicators: cleanFinalIndicators,
                updatedAtMs: Date.now(),
                dirtyLocalSave: false,
              },
              nextUser.uid
            );
            setTimeout(() => {
              isHydratingIndicatorsRef.current = false;
            }, 0);
            if (hasLegacyDocs || finalSig !== storedIndicatorSignature) {
              setSyncStatus('saving');
              void saveLocalIndicatorsToDb(nextUser.uid, cleanFinalIndicators, storedIndicatorSignatures)
                .then((nextSigs) => {
                  knownLocalIndicatorSigsRef.current = nextSigs;
                  setSyncStatus('local');
                  setSyncError(null);
                  setLocalNotice(null);
                })
                .catch(() => {
                  setSyncStatus('local');
                  setSyncError(null);
                  setLocalNotice('Indikator belum selesai ditulis ke penyimpanan lokal.');
                });
            } else {
              setSyncStatus('local');
              setSyncError(null);
              setLocalNotice(null);
            }
          },
          onWatchlist: (items) => {
            const curTombstones = loadWatchlistDeletedSync(nextUser.uid);
            const guestItems =
              mergedGuestFavoritesRef.current !== nextUser.uid
                ? getLocalFavorites().map((f) => ({
                    id: `${f.symbol}_${f.market}`,
                    symbol: f.symbol,
                    market: f.market,
                    note: '',
                    updatedAtMs: 0,
                  }))
                : [];
            mergedGuestFavoritesRef.current = nextUser.uid;
            const mergedWl = mergeWatchlistItemsAcrossTiers(
              [latestWatchlistRef.current, items, guestItems],
              curTombstones
            );
            latestWatchlistRef.current = mergedWl;
            setWatchlist(mergedWl);
            saveLocalWatchlistSync(
              {
                items: mergedWl,
                updatedAtMs: Date.now(),
                dirtyLocalSave: false,
              },
              nextUser.uid
            );
            if (true) {
              const existingKeys = new Set(items.map((w) => `${w.symbol}_${w.market}`));
              for (const w of mergedWl) {
                if (!existingKeys.has(`${w.symbol}_${w.market}`)) {
                  void upsertLocalWatchlistItem(nextUser.uid, w.symbol, w.market, w.note).catch(
                    () => undefined
                  );
                }
              }
            }
          },
          onSyncError: () => {
            if (!activeRun || myGen !== authSessionGenRef.current) return;
            localAttachedUidRef.current = null;
            if (unsubWorkspace) {
              unsubWorkspace();
              unsubWorkspace = null;
            }
            if (unsubPaper) {
              unsubPaper();
              unsubPaper = null;
            }
            hasWorkspaceSnapshotRef.current = true;
            hasIndicatorsSnapshotRef.current = true;
            hasSettledAuthIndicatorsHydrationRef.current = true;
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice('Database lokal tidak dapat dibaca. Periksa izin dan kapasitas browser.');
          },
        });

        unsubPaper = subscribeLocalPaperTrading(nextUser.uid, {
          onAccount: (acc) => {
            if (!activeRun || myGen !== authSessionGenRef.current) return;
            if (!acc) {
              if (initializedLocalPaperUidRef.current === nextUser.uid) return;
              initializedLocalPaperUidRef.current = nextUser.uid;
              const snap = latestPaperRef.current;
              persistPaperLocal(nextUser, {
                balance: snap.balance,
                initialBalance: snap.initialBalance,
                orders: snap.orders,
                auditAction: 'INITIAL_LOCAL_LOAD',
              });
              void enqueuePaperWrite(() =>
                saveLocalPaperAccountBalance(nextUser.uid, snap.balance, snap.initialBalance)
              ).catch(() => undefined);
              return;
            }
            const curSnap = latestPaperRef.current;
            const localLedgerAhead =
              recentlySettledOrdersRef.current.size > 0 ||
              hasPendingLocalPaperWrite(nextUser.uid) ||
              (localDbHydratedUidRef.current === nextUser.uid &&
                (curSnap.balance !== acc.balance || curSnap.initialBalance !== acc.initialBalance));
            if (localLedgerAhead) {
              if (curSnap.balance !== acc.balance || curSnap.initialBalance !== acc.initialBalance) {
                void enqueuePaperWrite(() =>
                  saveLocalPaperAccountBalance(nextUser.uid, curSnap.balance, curSnap.initialBalance)
                ).catch(() => undefined);
              }
              return;
            }
            memoryPaperStore.setBalance(acc.balance, acc.initialBalance);
            latestPaperRef.current = {
              ...curSnap,
              balance: acc.balance,
              initialBalance: acc.initialBalance,
            };
            setPaperBalance(acc.balance);
            setPaperInitialBalance(acc.initialBalance);
            saveLocalPaperTradingStateDual(
              {
                balance: acc.balance,
                initialBalance: acc.initialBalance,
                orders: curSnap.orders,
                updatedAtMs: Date.now(),
              },
              nextUser.uid
            );
          },
          onSyncError: () => {
            if (!activeRun || myGen !== authSessionGenRef.current) return;
            localAttachedUidRef.current = null;
            if (unsubWorkspace) {
              unsubWorkspace();
              unsubWorkspace = null;
            }
            if (unsubPaper) {
              unsubPaper();
              unsubPaper = null;
            }
            hasWorkspaceSnapshotRef.current = true;
            hasIndicatorsSnapshotRef.current = true;
            hasSettledAuthIndicatorsHydrationRef.current = true;
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice('Database lokal tidak dapat dibaca. Periksa izin dan kapasitas browser.');
          },
        });
      };

      attachLocalSubscriptionsRef.current = attachSubscriptions;

      ensureLocalProfile(nextUser)
        .catch(() => {
          if (!activeRun || myGen !== authSessionGenRef.current) return;
          setSyncStatus('local');
          setSyncError(null);
          setLocalNotice('Profil lokal belum dapat diperbarui. Periksa izin penyimpanan perangkat.');
        })
        .finally(() => {
          attachSubscriptions();
        });
    });

    return () => {
      activeRun = false;
      attachLocalSubscriptionsRef.current = null;
      localAttachedUidRef.current = null;
      if (unsubWorkspace) unsubWorkspace();
      if (unsubPaper) unsubPaper();
      unsubAuth();
    };
  }, [enqueuePaperWrite, persistPaperLocal]);

  // Continuous device-local persistence recovery loop: reconcile IndexedDB and LocalStorage snapshots
  useEffect(() => {
    if (!user || !user.isLocalAccount) return;
    let cancelled = false;
    let recoveryInFlight = false;

    const runAutoRecovery = async () => {
      if (cancelled || recoveryInFlight || auth.currentUser?.uid !== user.uid) return;
      recoveryInFlight = true;
      try {
        // 1. Flush queued device-local writes automatically
        if (!shouldSkipLocalDbAttempt()) {
          await flushLocalWrites(user.uid).catch(() => false);
        }

        // If initial login could not hydrate local paper state, retry reading the device database
        if (!cancelled && localDbHydratedUidRef.current !== user.uid && !shouldSkipLocalDbAttempt()) {
          if (!cancelled) {
            const storedPaper = await fetchLocalPaperState(user.uid).catch(() => null);
            if (storedPaper && !cancelled) {
              localDbHydratedUidRef.current = user.uid;
              const snap = latestPaperRef.current;
              const merged = mergePaperOrderLists(snap.orders, storedPaper.orders);
              const nextBal =
                snap.balance !== 10000 || snap.orders.length > storedPaper.orders.length
                  ? snap.balance
                  : storedPaper.balance;
              const nextInit =
                snap.initialBalance !== 10000 || snap.orders.length > storedPaper.orders.length
                  ? snap.initialBalance
                  : storedPaper.initialBalance;
              if (
                merged.length !== snap.orders.length ||
                nextBal !== snap.balance ||
                nextInit !== snap.initialBalance
              ) {
                memoryPaperStore.init(merged, nextBal, nextInit);
                latestPaperRef.current = {
                  balance: nextBal,
                  initialBalance: nextInit,
                  orders: merged,
                };
                setPaperBalance(nextBal);
                setPaperInitialBalance(nextInit);
                setPaperOrders(merged);
                saveLocalPaperTradingStateDual(
                  {
                    balance: nextBal,
                    initialBalance: nextInit,
                    orders: merged,
                    updatedAtMs: Date.now(),
                  },
                  user.uid
                );
              }
            }
          }
        }

        if (cancelled) return;

        // 2. Check if local database became available after 'unavailable' cooldown or daily UTC quota reset
        if (true) {
          await ensureLocalProfile(user).catch(() => {});
          if (cancelled) return;

          if (localAttachedUidRef.current !== user.uid) {
            attachLocalSubscriptionsRef.current?.();
          }

          const localWs = loadLocalWorkspacePrefSync(user.uid);
          const snap = latestLocalStateRef.current;
          const wsSig = `${snap.symbol}|${snap.market}|${snap.timeframe}`;
          if (finInstrumentRef.current) {
            // jangan menulis snapshot aset sumber katalog ke basis lokal.
          } else if (localWs?.dirtyLocalSave || (hasWorkspaceSnapshotRef.current && wsSig !== lastPersistedWorkspaceSigRef.current)) {
            await saveLocalWorkspacePreference(user.uid, {
              symbol: snap.symbol,
              market: snap.market,
              timeframe: snap.timeframe,
            })
              .then(() => {
                lastPersistedWorkspaceSigRef.current = wsSig;
                saveLocalWorkspacePrefSync(
                  {
                    symbol: snap.symbol,
                    market: snap.market,
                    timeframe: snap.timeframe,
                    candleColorsJson: JSON.stringify(latestCandleColorsRef.current),
                    updatedAtMs: Date.now(),
                    dirtyLocalSave: false,
                  },
                  user.uid
                );
              })
              .catch(() => undefined);
          }

          const localInd = loadLocalIndicatorsSync(user.uid);
          const curInds = latestIndicatorsRef.current;
          const indSig = computeIndicatorsListSignature(curInds);
          if (localInd?.dirtyLocalSave || (hasIndicatorsSnapshotRef.current && indSig !== lastPersistedIndicatorsSigRef.current)) {
            await saveLocalIndicatorsToDb(user.uid, curInds, knownLocalIndicatorSigsRef.current)
              .then((nextSigs) => {
                knownLocalIndicatorSigsRef.current = nextSigs;
                if (computeIndicatorsListSignature(latestIndicatorsRef.current) === indSig) {
                  lastPersistedIndicatorsSigRef.current = indSig;
                  saveLocalIndicatorsSync(
                    {
                      indicators: latestIndicatorsRef.current,
                      updatedAtMs: Date.now(),
                      dirtyLocalSave: false,
                    },
                    user.uid
                  );
                }
              })
              .catch(() => undefined);
          }

          const localWl = loadLocalWatchlistSync(user.uid);
          if (localWl?.dirtyLocalSave) {
            for (const item of latestWatchlistRef.current) {
              await upsertLocalWatchlistItem(user.uid, item.symbol, item.market, item.note).catch(
                () => undefined
              );
            }
            saveLocalWatchlistSync(
              {
                items: latestWatchlistRef.current,
                updatedAtMs: Date.now(),
                dirtyLocalSave: false,
              },
              user.uid
            );
          }
        }
      } finally {
        recoveryInFlight = false;
      }
    };

    const onOnline = () => {
      resetLocalDbBackoff();
      void runAutoRecovery();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void runAutoRecovery();
      }
    };
    const onFocus = () => {
      void runAutoRecovery();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    const retryInterval = setInterval(() => {
      void runAutoRecovery();
    }, 20_000);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(retryInterval);
    };
  }, [user]);

  const flushIndicatorSyncNow = useCallback(() => {
    if (pendingWorkspaceBackupTimerRef.current) {
      clearTimeout(pendingWorkspaceBackupTimerRef.current);
      pendingWorkspaceBackupTimerRef.current = null;
    }
    if (pendingIndicatorLocalTimerRef.current) {
      clearTimeout(pendingIndicatorLocalTimerRef.current);
      pendingIndicatorLocalTimerRef.current = null;
    }

    const curUser = latestUserRef.current;
    const verifiedUser = curUser && curUser.isLocalAccount ? curUser : null;
    const scopeKey = verifiedUser ? verifiedUser.uid : 'guest';
    const snap = latestLocalStateRef.current;
    const currentInds = latestIndicatorsRef.current;
    const indicatorsJson = JSON.stringify(currentInds);
    const effectiveWatchlistForBackup = verifiedUser
      ? latestWatchlistRef.current
      : latestLocalFavoritesRef.current.map((f) => ({
          id: `${f.symbol}_${f.market}`,
          symbol: f.symbol,
          market: f.market,
          note: '',
          updatedAtMs: 0,
        }));
    const watchlistJson = JSON.stringify(effectiveWatchlistForBackup);
    const candleColorsJson = JSON.stringify(latestCandleColorsRef.current);
    saveLocalIndicatorsSync(
      {
        indicators: currentInds,
        updatedAtMs: Date.now(),
        dirtyLocalSave: Boolean(
          verifiedUser &&
            computeIndicatorsListSignature(currentInds) !== lastPersistedIndicatorsSigRef.current
        ),
      },
      verifiedUser?.uid
    );
    if (verifiedUser) {
      saveLocalWatchlistSync(
        {
          items: latestWatchlistRef.current,
          updatedAtMs: Date.now(),
          dirtyLocalSave: false,
        },
        verifiedUser.uid
      );
      if (hydratedScopedWorkspaceUidRef.current === verifiedUser.uid) {
        saveLocalWorkspacePrefSync(
          {
            symbol: snap.symbol,
            market: snap.market,
            timeframe: snap.timeframe,
            candleColorsJson,
            updatedAtMs: Date.now(),
            dirtyLocalSave: false,
          },
          verifiedUser.uid
        );
      }
    }
    void saveWorkspaceBackupToIdb(scopeKey, {
      symbol: snap.symbol,
      market: snap.market,
      timeframe: snap.timeframe,
      indicatorsJson,
      watchlistJson,
      candleColorsJson,
      updatedAtMs: Date.now(),
    });

    if (verifiedUser) {
      enqueueLocalWorkspaceWrite(verifiedUser.uid, {
        symbol: snap.symbol,
        market: snap.market,
        timeframe: snap.timeframe,
        indicatorsJson,
        watchlistJson,
        candleColorsJson,
      });
      void flushLocalWrites(verifiedUser.uid);

      const sig = computeIndicatorsListSignature(currentInds);
      if (
        sig !== lastPersistedIndicatorsSigRef.current &&
        (hasIndicatorsSnapshotRef.current || userMutatedIndicatorsRef.current)
      ) {
        void saveLocalIndicatorsToDb(
          verifiedUser.uid,
          currentInds,
          knownLocalIndicatorSigsRef.current
        )
          .then((nextSigs) => {
            knownLocalIndicatorSigsRef.current = nextSigs;
            if (computeIndicatorsListSignature(latestIndicatorsRef.current) === sig) {
              lastPersistedIndicatorsSigRef.current = sig;
              saveLocalIndicatorsSync(
                {
                  indicators: latestIndicatorsRef.current,
                  updatedAtMs: Date.now(),
                  dirtyLocalSave: false,
                },
                verifiedUser.uid
              );
            }
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice(null);
          })
          .catch(() => {
            // The local persistence layer confirms durable writes before returning.
            // Report storage failures explicitly; never claim a write succeeded when it did not.
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice('Perubahan belum selesai ditulis ke penyimpanan lokal.');
          });
      }
    }
  }, []);

  // Flush pending indicator & workspace changes immediately if user switches away or closes tab
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIndicatorSyncNow();
      }
    };
    const onPageHide = () => {
      flushIndicatorSyncNow();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
    };
  }, [flushIndicatorSyncNow]);

  // Persist workspace, indicators, watchlist and candle colors across IndexedDB + LocalStorage
  useEffect(() => {
    if (authLoading) return;
    const verifiedUid = user && user.isLocalAccount ? user.uid : null;
    const scopeKey = verifiedUid ?? 'guest';
    const indicatorsJson = JSON.stringify(activeIndicators);
    const effectiveWatchlistForBackup = verifiedUid
      ? watchlist
      : localFavorites.map((f) => ({
          id: `${f.symbol}_${f.market}`,
          symbol: f.symbol,
          market: f.market,
          note: '',
          updatedAtMs: 0,
        }));
    const watchlistJson = JSON.stringify(effectiveWatchlistForBackup);
    const candleColorsJson = JSON.stringify(candleColors);
    const canPersistIndicatorsLocally =
      !verifiedUid ||
      hasSettledAuthIndicatorsHydrationRef.current ||
      userMutatedIndicatorsRef.current ||
      Boolean(loadLocalIndicatorsSync(verifiedUid));

    // Synchronous local journal first: keep the latest user-visible state in
    // localStorage before debounced IndexedDB / LocalStorage writes.
    // Persist a fast local snapshot before debounced IndexedDB writes.
    const snapshotNow = Date.now();
    const workspaceSig = `${symbol}|${market}|${timeframe}`;
    const indicatorsSig = computeIndicatorsListSignature(activeIndicators);
    const mayWriteWorkspaceSnapshot =
      (!verifiedUid || hydratedScopedWorkspaceUidRef.current === verifiedUid) &&
      !isHydratingWorkspaceRef.current;
    if (verifiedUid && mayWriteWorkspaceSnapshot) {
      saveLocalWorkspacePrefSync(
        {
          symbol,
          market,
          timeframe,
          candleColorsJson,
          updatedAtMs: snapshotNow,
          dirtyLocalSave: Boolean(verifiedUid && hasWorkspaceSnapshotRef.current && workspaceSig !== lastPersistedWorkspaceSigRef.current),
        },
        verifiedUid ?? undefined
      );
    }
    if (canPersistIndicatorsLocally && !isHydratingIndicatorsRef.current) {
      saveLocalIndicatorsSync(
        {
          indicators: activeIndicators,
          updatedAtMs: snapshotNow,
          dirtyLocalSave: Boolean(verifiedUid && indicatorsSig !== lastPersistedIndicatorsSigRef.current),
        },
        verifiedUid ?? undefined
      );
    }
    if (!verifiedUid || hydratedScopedWorkspaceUidRef.current === verifiedUid) {
      saveLocalWatchlistSync(
        {
          items: effectiveWatchlistForBackup,
          updatedAtMs: snapshotNow,
          dirtyLocalSave: false,
        },
        verifiedUid ?? undefined
      );
    }

    if (pendingWorkspaceBackupTimerRef.current) {
      clearTimeout(pendingWorkspaceBackupTimerRef.current);
    }
    const timer = setTimeout(() => {
      pendingWorkspaceBackupTimerRef.current = null;
      if (canPersistIndicatorsLocally) {
        void saveWorkspaceBackupToIdb(scopeKey, {
          symbol,
          market,
          timeframe,
          indicatorsJson,
          watchlistJson,
          candleColorsJson,
          updatedAtMs: Date.now(),
        });
      }
      if (user && user.isLocalAccount) {
        enqueueLocalWorkspaceWrite(user.uid, {
          symbol,
          market,
          timeframe,
          indicatorsJson: canPersistIndicatorsLocally ? indicatorsJson : undefined,
          watchlistJson,
          candleColorsJson,
        });
        void flushLocalWrites(user.uid);
      }
    }, 200);
    pendingWorkspaceBackupTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (pendingWorkspaceBackupTimerRef.current === timer) {
        pendingWorkspaceBackupTimerRef.current = null;
      }
    };
  }, [authLoading, user, symbol, market, timeframe, activeIndicators, watchlist, localFavorites, candleColors]);

  // Debounced persist of active symbol / market / timeframe to the device-local database
  useEffect(() => {
    if (!user || !user.isLocalAccount) return;
    // aset sumber katalog non-Binance tidak dipersist (snapshot terakhir
    // tetap aset Binance; restorasi reload kembali ke sana).
    if (finInstrumentRef.current) return;
    if (!hasWorkspaceSnapshotRef.current || isHydratingWorkspaceRef.current) return;

    const sig = `${symbol}|${market}|${timeframe}`;
    if (sig === lastPersistedWorkspaceSigRef.current) return;

    setSyncStatus('saving');
    const timer = setTimeout(() => {
      void saveLocalWorkspacePreference(user.uid, { symbol, market, timeframe })
        .then(() => {
          lastPersistedWorkspaceSigRef.current = sig;
          setSyncStatus('local');
          setSyncError(null);
          setLocalNotice(null);
        })
        .catch(() => {
          setSyncStatus('local');
          setSyncError(null);
          setLocalNotice('Perubahan belum selesai ditulis ke penyimpanan lokal.');
        });
    }, 650);

    return () => clearTimeout(timer);
  }, [user, symbol, market, timeframe]);

  // Fast-debounced persist of indicator configs & params to the device-local database
  useEffect(() => {
    if (!user || !user.isLocalAccount) return;
    if (isHydratingIndicatorsRef.current) return;
    if (!hasIndicatorsSnapshotRef.current && !userMutatedIndicatorsRef.current) return;

    const sig = computeIndicatorsListSignature(activeIndicators);
    if (sig === lastPersistedIndicatorsSigRef.current) return;

    setSyncStatus('saving');
    if (pendingIndicatorLocalTimerRef.current) {
      clearTimeout(pendingIndicatorLocalTimerRef.current);
    }
    const timer = setTimeout(() => {
      pendingIndicatorLocalTimerRef.current = null;
      void saveLocalIndicatorsToDb(
        user.uid,
        activeIndicators,
        knownLocalIndicatorSigsRef.current
      )
        .then((nextSigs) => {
          knownLocalIndicatorSigsRef.current = nextSigs;
          if (computeIndicatorsListSignature(latestIndicatorsRef.current) === sig) {
            lastPersistedIndicatorsSigRef.current = sig;
            saveLocalIndicatorsSync(
              {
                indicators: latestIndicatorsRef.current,
                updatedAtMs: Date.now(),
                dirtyLocalSave: false,
              },
              user.uid
            );
          }
          setSyncStatus('local');
          setSyncError(null);
          setLocalNotice(null);
        })
        .catch(() => {
          setSyncStatus('local');
          setSyncError(null);
          setLocalNotice('Perubahan belum selesai ditulis ke penyimpanan lokal.');
        });
    }, 250);
    pendingIndicatorLocalTimerRef.current = timer;

    return () => {
      clearTimeout(timer);
      if (pendingIndicatorLocalTimerRef.current === timer) {
        pendingIndicatorLocalTimerRef.current = null;
      }
    };
  }, [user, activeIndicators]);

  // Warm up Binance symbol catalog silently during browser idle time
  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => warmupSymbolsBackground(), { timeout: 1500 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(warmupSymbolsBackground, 800);
    return () => clearTimeout(timer);
  }, []);

  // Global keyboard shortcut '/' or Cmd/Ctrl+K – arahkan ke GERBANG TUNGGAL
  // pencarian aset: navigasi Workspace Aset (bukan membuka modal dari mana pun).
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (isInput) return;

      if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        // kontekstual – di Chart buka pencarian mode chart; di layar
        // lain antar ke Workspace Aset (mode lengkap).
        if (activeScreen === 'chart') {
          openAssetSearch('chart');
        } else {
          setAssetHomeView('all');
          navigateMainScreen('assets');
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [navigateMainScreen, activeScreen, openAssetSearch]);

  // Fast stale-while-revalidate loader + coalesced low-CPU live stream
  useEffect(() => {
    // saat aset dari sumber katalog non-Binance aktif, pipeline Binance
    // (klines REST + WS stream) dilewati sepenuhnya – data diambil adapter.
    if (finInstrumentRef.current) return;
    let cancelled = false;
    const controller = new AbortController();
    historyAbortRef.current?.abort();
    historyAbortRef.current = null;
    hasMoreHistoryRef.current = true;
    loadingMoreRef.current = false;

    const isSameAssetSwitch =
      prevAssetRef.current.symbol === symbol && prevAssetRef.current.market === market;
    prevAssetRef.current = { symbol, market };

    if (!isSameAssetSwitch) {
      setLiveVerifiedTickerKey('');
      const syncTicker = getCachedTickerSync(symbol, market);
      if (syncTicker) {
        setTicker({ value: syncTicker, market });
      } else {
        setTicker(null);
      }
    }
    const currentContextKey = `${symbol}:${market}:${timeframe}`;
    const freshCachedCandles =
      reloadNonce === 0 ? getCachedKlines(symbol, timeframe, market, INITIAL_BAR_LIMIT) : null;
    const staleFallbackCandles =
      freshCachedCandles && freshCachedCandles.length > 0
        ? null
        : getStaleCachedKlines(symbol, timeframe, market, INITIAL_BAR_LIMIT) ??
          getBackupCandles(symbol, timeframe, market);
    const seedCandles = freshCachedCandles ?? staleFallbackCandles;

    setLiveVerifiedContextKey('');

    if (seedCandles && seedCandles.length > 0) {
      const cappedSeed = capCandlesLength(seedCandles);
      setCandles(cappedSeed);
      setCandlesContextKey(currentContextKey);
      setLoading(false);
      setError(null);
      const refinedCached = inferPrecisionFromCandles(cappedSeed);
      setPricePrecision((prev) => Math.max(prev, refinedCached.pricePrecision));
    } else {
      if (!isSameAssetSwitch) {
        setCandles([]);
        setCandlesContextKey('');
      }
      setLoading(true);
      setError(null);
    }
    let autoRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let backfillRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let recoveredViaStream = false;
    let hasCandlesInCtx = Boolean(seedCandles && seedCandles.length > 0);
    // True once a full-history fetch delivered bars in this context. The low-data
    // watchdog only fires when history never arrived (silently failed backfill),
    // so symbols with genuinely short history are never reloaded in a loop.
    let historyFetchSettledWithBars = hasCandlesInCtx && Boolean(seedCandles && seedCandles.length >= 100);

    // Heals residual "one-candle chart" states: the live stream can verify a
    // context with a single bar while the REST history fetch was aborted or
    // failed silently. If the context is still current but barely has bars
    // 12s later, force one full reload instead of waiting for a manual switch.
    let lowDataWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
    const armLowDataWatchdog = () => {
      if (lowDataWatchdogTimer) clearTimeout(lowDataWatchdogTimer);
      lowDataWatchdogTimer = setTimeout(() => {
        if (cancelled || controller.signal.aborted) return;
        if (historyFetchSettledWithBars) return;
        if (candlesContextKeyRef.current !== currentContextKey) return;
        if (candlesRef.current.length >= 50) return;
        setReloadNonce((n) => n + 1);
      }, 12_000);
    };
    armLowDataWatchdog();

    if (!hasCandlesInCtx) {
      void loadIdbKlinesFallback(symbol, timeframe, market).then((idbCandles) => {
        if (cancelled || hasCandlesInCtx || !idbCandles || idbCandles.length === 0) return;
        hasCandlesInCtx = true;
        const cappedIdb = capCandlesLength(idbCandles);
        setCandles(cappedIdb);
        setCandlesContextKey(currentContextKey);
        setLoading(false);
        setError(null);
        const refined = inferPrecisionFromCandles(cappedIdb);
        setPricePrecision((prev) => Math.max(prev, refined.pricePrecision));
      });
    }

    const fetchFreshCandles = freshCachedCandles
      ? fetchKlines(symbol, timeframe, market, 50, undefined, true, controller.signal)
      : fetchKlines(
          symbol,
          timeframe,
          market,
          INITIAL_BAR_LIMIT,
          undefined,
          reloadNonce > 0,
          controller.signal
        );

    Promise.allSettled([
      fetchSymbolMeta(symbol, market, controller.signal),
      fetchFreshCandles,
      fetch24hrTicker(symbol, market, controller.signal),
    ]).then(([metaRes, klinesRes, tickerRes]) => {
      if (cancelled || controller.signal.aborted) return;

      if (klinesRes.status === 'rejected') {
        if (!hasCandlesInCtx && !recoveredViaStream) {
          setCandles([]);
          setCandlesContextKey('');
          setError(
            klinesRes.reason instanceof Error
              ? klinesRes.reason.message
              : 'Gagal memuat data pasar live'
          );
          // Auto-schedule recovery retry (1.2s -> 2.5s -> 5s -> 8s) so transient drops heal automatically
          const delayMs = Math.min(8_000, Math.round(1_200 * Math.pow(1.6, Math.min(reloadNonce, 5))));
          autoRetryTimer = setTimeout(() => {
            if (!cancelled) {
              setReloadNonce((n) => n + 1);
            }
          }, delayMs);
        }
        setLoading(false);
        return;
      }

      const fetched = klinesRes.value;
      const mergedCandles = (() => {
        if (!freshCachedCandles || fetched.length === 0) return capCandlesLength(fetched);
        const firstFreshTime = fetched[0].time;
        let cut = freshCachedCandles.length;
        while (cut > 0 && freshCachedCandles[cut - 1].time >= firstFreshTime) cut -= 1;
        return capCandlesLength([...freshCachedCandles.slice(0, cut), ...fetched]);
      })();

      const rawMeta =
        metaRes.status === 'fulfilled'
          ? metaRes.value
          : { pricePrecision: 2, tickSize: 0.01 };
      const refinedMeta = inferPrecisionFromCandles(mergedCandles, rawMeta);
      if (mergedCandles.length > 0) {
        hasCandlesInCtx = true;
        historyFetchSettledWithBars = true;
      }
      setError(null);
      setPricePrecision(refinedMeta.pricePrecision);
      setTickSize(refinedMeta.tickSize);
      setCandles((prev) => {
        if (!freshCachedCandles || prev.length === 0 || mergedCandles.length === 0) {
          return mergedCandles;
        }
        const lastMergedTime = mergedCandles[mergedCandles.length - 1].time;
        const newerLiveBars = prev.filter((c) => c.time > lastMergedTime);
        if (newerLiveBars.length === 0) return mergedCandles;
        return capCandlesLength([...mergedCandles, ...newerLiveBars]);
      });
      setCandlesContextKey(currentContextKey);
      if (mergedCandles.length > 0) {
        paperPriceUpdatedAtRef.current[getPaperAssetKey(symbol, market)] = Date.now();
        setLiveVerifiedContextKey(currentContextKey);
        // Backup persistence is handled by the 3s throttled candle-backup effect;
        // skipping the synchronous write here keeps symbol/timeframe switches snappy.
      }
      if (tickerRes.status === 'fulfilled' && tickerRes.value.symbol === symbol) {
        paperPriceUpdatedAtRef.current[getPaperAssetKey(symbol, market)] = Date.now();
        setLiveVerifiedTickerKey(`${symbol}:${market}`);
        setTicker({ value: tickerRes.value, market });
        setLiveVerifiedContextKey(currentContextKey);
      }
      setLoading(false);

      // Quietly prefetch core timeframes immediately after active chart settles
      setTimeout(() => {
        if (cancelled) return;
        for (const tfPref of CORE_PREFETCH_TFS) {
          if (tfPref !== timeframe) {
            prefetchKlines(symbol, tfPref, market, INITIAL_BAR_LIMIT);
          }
        }
      }, 120);
    });

    const tfSec = TIMEFRAME_SECONDS[timeframe] ?? 900;

    // Stream directly without artificial throttling while keeping latest-event ordering lossless
    let pendingCandle: { candle: Candle; isClosed: boolean; eventTimeMs: number } | null = null;
    let pendingSyncBars: { bars: Candle[]; savedAtMs: number } | null = null;
    let pendingTrade: {
      price: number;
      timeMs: number;
      eventTimeMs: number;
      qtyDelta: number;
      quoteDelta: number;
    } | null = null;
    let pendingTicker: { ticker: LiveTicker; eventTimeMs: number } | null = null;
    let lastKlineEventMs = 0;
    let lastTradeEventMs = 0;
    let sentVerifiedTickerKey = '';
    let sentVerifiedContextKey = '';

    // Coalesce live WebSocket bursts into one React commit per ~150ms instead of
    // re-rendering the whole app for every aggTrade/kline frame (up to 100+/sec
    // on liquid pairs). Latest-event-wins semantics below keep the data lossless;
    // trade volume deltas accumulate while waiting so nothing is dropped.
    let liveFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLiveFlush = () => {
      if (cancelled || liveFlushTimer) return;
      liveFlushTimer = setTimeout(() => {
        liveFlushTimer = null;
        flushLiveUpdates();
      }, 150);
    };

    const flushLiveUpdates = () => {
      if (cancelled) return;

      const candlePatch = pendingCandle;
      const syncPatch = pendingSyncBars;
      const tradePatch = pendingTrade;
      const tickerPatch = pendingTicker;
      pendingCandle = null;
      pendingSyncBars = null;
      pendingTrade = null;
      pendingTicker = null;

      if (candlePatch && candlePatch.eventTimeMs > lastKlineEventMs) {
        lastKlineEventMs = candlePatch.eventTimeMs;
      }
      if (tradePatch && tradePatch.eventTimeMs > lastTradeEventMs) {
        lastTradeEventMs = tradePatch.eventTimeMs;
      }

      if (syncPatch || candlePatch || tradePatch) {
        const shouldHealFromEmpty =
          !hasCandlesInCtx && Boolean((syncPatch && syncPatch.bars.length > 0) || candlePatch);
        if (shouldHealFromEmpty) {
          hasCandlesInCtx = true;
        }
        setCandles((prev) => {
          if (prev.length === 0) {
            if (syncPatch && syncPatch.bars.length > 0) {
              return capCandlesLength(syncPatch.bars);
            }
            if (candlePatch) {
              return [candlePatch.candle];
            }
            return prev;
          }
          let next = prev;

          if (syncPatch && syncPatch.bars.length > 0) {
            const recentBars = syncPatch.bars;
            const lastPrev = next[next.length - 1];
            const firstRecentTime = recentBars[0].time;
            let cutIdx = next.length;
            while (cutIdx > 0 && next[cutIdx - 1].time >= firstRecentTime) {
              cutIdx -= 1;
            }
            const merged = [...next.slice(0, cutIdx), ...recentBars];
            if (merged.length > 0 && merged[merged.length - 1].time >= lastPrev.time) {
              const mergedTail = merged[merged.length - 1];
              if (
                mergedTail.time === lastPrev.time &&
                lastTradeEventMs > syncPatch.savedAtMs
              ) {
                merged[merged.length - 1] = {
                  ...mergedTail,
                  high: Math.max(mergedTail.high, lastPrev.high),
                  low: Math.min(mergedTail.low, lastPrev.low),
                  close: lastPrev.close,
                };
              }
              next = merged;
            }
          }

          if (candlePatch) {
            const c = candlePatch.candle;
            const last = next[next.length - 1];
            if (c.time === last.time) {
              if (next === prev) next = prev.slice();
              const hasNewerLiveTrade = !candlePatch.isClosed && lastTradeEventMs > candlePatch.eventTimeMs;
              next[next.length - 1] = hasNewerLiveTrade
                ? {
                    ...c,
                    high: Math.max(c.high, last.high),
                    low: Math.min(c.low, last.low),
                    close: last.close,
                    closeTimeMs: c.closeTimeMs ?? last.closeTimeMs,
                  }
                : {
                    ...c,
                    closeTimeMs: c.closeTimeMs ?? last.closeTimeMs,
                  };
            } else if (c.time > last.time) {
              next = [...next, c];
            }
          }

          if (tradePatch) {
            const last = next[next.length - 1];
            const lastCloseMs = last.closeTimeMs ?? (Number(last.time) + tfSec) * 1000;

            if (tradePatch.timeMs >= lastCloseMs) {
              const durMs = tfSec * 1000;
              const steps = Math.floor((tradePatch.timeMs - lastCloseMs) / durMs);
              const nextOpenMs = lastCloseMs + steps * durMs;
              const nextCloseMs = nextOpenMs + durMs;
              const nextTime = Math.floor(nextOpenMs / 1000) as Candle['time'];
              if (nextTime > last.time) {
                next = [
                  ...next,
                  {
                    time: nextTime,
                    open: last.close,
                    high: Math.max(last.close, tradePatch.price),
                    low: Math.min(last.close, tradePatch.price),
                    close: tradePatch.price,
                    volume: tradePatch.qtyDelta,
                    quoteVolume: tradePatch.quoteDelta,
                    volumeKind: 'trade',
                    closeTimeMs: nextCloseMs,
                  },
                ];
              } else {
                if (next === prev) next = prev.slice();
                next[next.length - 1] = {
                  ...last,
                  high: Math.max(last.high, tradePatch.price),
                  low: Math.min(last.low, tradePatch.price),
                  close: tradePatch.price,
                  volume: last.volume + tradePatch.qtyDelta,
                  quoteVolume: last.quoteVolume + tradePatch.quoteDelta,
                };
              }
            } else {
              if (next === prev) next = prev.slice();
              next[next.length - 1] = {
                ...last,
                high: Math.max(last.high, tradePatch.price),
                low: Math.min(last.low, tradePatch.price),
                close: tradePatch.price,
                volume: last.volume + tradePatch.qtyDelta,
                quoteVolume: last.quoteVolume + tradePatch.quoteDelta,
              };
            }
          }

          return capCandlesLength(next);
        });
        if (shouldHealFromEmpty && !recoveredViaStream) {
          recoveredViaStream = true;
          if (autoRetryTimer) {
            clearTimeout(autoRetryTimer);
            autoRetryTimer = null;
          }
          setError(null);
          setLoading(false);
          setCandlesContextKey(currentContextKey);
          paperPriceUpdatedAtRef.current[getPaperAssetKey(symbol, market)] = Date.now();
          setLiveVerifiedContextKey(currentContextKey);
          // Backfill full 1000-bar history now that live stream connectivity succeeded.
          // A silent failure here used to leave the chart with a single live bar, so
          // retry a few times before the low-data watchdog takes over.
          const runHistoryBackfill = (attemptNo: number) => {
            fetchKlines(symbol, timeframe, market, INITIAL_BAR_LIMIT, undefined, true, controller.signal)
              .then((fullBars) => {
                if (cancelled || controller.signal.aborted || fullBars.length === 0) return;
                if (fullBars.length >= 50) {
                  historyFetchSettledWithBars = true;
                }
                const refinedFull = inferPrecisionFromCandles(fullBars);
                setPricePrecision((prev) => Math.max(prev, refinedFull.pricePrecision));
                setTickSize(refinedFull.tickSize);
                setCandles((prev) => {
                  const lastFullTime = fullBars[fullBars.length - 1].time;
                  const newer = prev.filter((c) => c.time > lastFullTime);
                  return capCandlesLength(newer.length > 0 ? [...fullBars, ...newer] : fullBars);
                });
                setCandlesContextKey(currentContextKey);
                paperPriceUpdatedAtRef.current[getPaperAssetKey(symbol, market)] = Date.now();
                setLiveVerifiedContextKey(currentContextKey);
              })
              .catch(() => {
                if (cancelled || controller.signal.aborted) return;
                if (attemptNo < 3) {
                  backfillRetryTimer = setTimeout(() => {
                    if (!cancelled && !controller.signal.aborted) {
                      runHistoryBackfill(attemptNo + 1);
                    }
                  }, 1200 * attemptNo);
                }
              });
          };
          runHistoryBackfill(1);
        }
      }

      if (tickerPatch || tradePatch || candlePatch || syncPatch) {
        const activeAssetKey = getPaperAssetKey(symbol, market);
        const eventNowMs = Date.now();
        paperPriceUpdatedAtRef.current[activeAssetKey] = eventNowMs;
        if (tickerPatch || tradePatch || candlePatch) {
          const verifiedTickerKey = `${symbol}:${market}`;
          if (sentVerifiedTickerKey !== verifiedTickerKey) {
            sentVerifiedTickerKey = verifiedTickerKey;
            setLiveVerifiedTickerKey(verifiedTickerKey);
          }
          if (sentVerifiedContextKey !== currentContextKey) {
            sentVerifiedContextKey = currentContextKey;
            setLiveVerifiedContextKey(currentContextKey);
          }
        }

        const useTradePrice =
          tradePatch &&
          (!candlePatch || tradePatch.eventTimeMs >= candlePatch.eventTimeMs) &&
          (!tickerPatch || tradePatch.eventTimeMs >= tickerPatch.eventTimeMs);

        let syncLivePx: number | undefined;
        if (useTradePrice) {
          syncLivePx = tradePatch.price;
        } else if (
          candlePatch &&
          (!tickerPatch || candlePatch.eventTimeMs >= tickerPatch.eventTimeMs)
        ) {
          syncLivePx = candlePatch.candle.close;
        } else if (tickerPatch && tickerPatch.ticker.symbol === symbol) {
          syncLivePx = tickerPatch.ticker.lastPrice;
        } else if (tradePatch) {
          syncLivePx = tradePatch.price;
        } else if (syncPatch && syncPatch.bars.length > 0) {
          syncLivePx = syncPatch.bars[syncPatch.bars.length - 1].close;
        }

        if (typeof syncLivePx === 'number' && Number.isFinite(syncLivePx) && syncLivePx > 0) {
          latestPaperLivePricesRef.current = {
            ...latestPaperLivePricesRef.current,
            [activeAssetKey]: syncLivePx,
          };
        }

        const syncCandleBars: Candle[] = [];
        if (syncPatch && syncPatch.bars.length > 0) {
          syncCandleBars.push(...syncPatch.bars);
        }
        if (candlePatch) {
          syncCandleBars.push(candlePatch.candle);
        }
        evaluateAndSettlePaperOrdersSyncRef.current({
          assetKey: activeAssetKey,
          price: syncLivePx,
          updatedAtMs: eventNowMs,
          candleBars: syncCandleBars.length > 0 ? syncCandleBars : undefined,
        });

        if (tickerPatch || tradePatch || candlePatch) {
          setTicker((prev) => {
            if (tickerPatch) {
              const t = tickerPatch.ticker;
              if (t.symbol !== symbol) return prev;
              const prevSameAsset =
                prev && prev.market === market && prev.value.symbol === symbol ? prev.value : null;
              const newestStreamPriceMs = Math.max(lastTradeEventMs, lastKlineEventMs);
              let latestPx = t.lastPrice;
              if (useTradePrice) {
                latestPx = tradePatch.price;
              } else if (candlePatch && candlePatch.eventTimeMs > tickerPatch.eventTimeMs) {
                latestPx = candlePatch.candle.close;
              } else if (prevSameAsset && tickerPatch.eventTimeMs < newestStreamPriceMs) {
                // Preserve fresher real-time trade/kline price over slower 1s @ticker snapshot
                latestPx = prevSameAsset.lastPrice;
              }
              const open24h = t.lastPrice - t.priceChange;
              const nextChange = open24h > 0 ? latestPx - open24h : t.priceChange;
              const nextPct =
                open24h > 0 ? (nextChange / open24h) * 100 : t.priceChangePercent;
              const nextValue = {
                ...t,
                lastPrice: latestPx,
                priceChange: nextChange,
                priceChangePercent: nextPct,
                highPrice: t.highPrice > 0 ? Math.max(t.highPrice, latestPx) : latestPx,
                lowPrice: t.lowPrice > 0 ? Math.min(t.lowPrice, latestPx) : latestPx,
              };
              // Skip the state churn entirely when the 1s ticker snapshot changed nothing.
              if (
                prevSameAsset &&
                prevSameAsset.lastPrice === nextValue.lastPrice &&
                prevSameAsset.priceChange === nextValue.priceChange &&
                prevSameAsset.priceChangePercent === nextValue.priceChangePercent &&
                prevSameAsset.highPrice === nextValue.highPrice &&
                prevSameAsset.lowPrice === nextValue.lowPrice
              ) {
                return prev;
              }
              return { value: nextValue, market };
            }
            if (!prev || prev.market !== market || prev.value.symbol !== symbol) return prev;
            const nextPx = useTradePrice
              ? tradePatch.price
              : candlePatch && candlePatch.eventTimeMs >= lastTradeEventMs && candlePatch.eventTimeMs >= lastKlineEventMs
              ? candlePatch.candle.close
              : tradePatch?.price ?? prev.value.lastPrice;
            const open24h = prev.value.lastPrice - prev.value.priceChange;
            const nextChange = open24h > 0 ? nextPx - open24h : prev.value.priceChange;
            const nextPct =
              open24h > 0 ? (nextChange / open24h) * 100 : prev.value.priceChangePercent;
            if (
              prev.value.lastPrice === nextPx &&
              prev.value.priceChange === nextChange &&
              prev.value.priceChangePercent === nextPct
            ) {
              return prev;
            }
            return {
              ...prev,
              value: {
                ...prev.value,
                lastPrice: nextPx,
                priceChange: nextChange,
                priceChangePercent: nextPct,
                highPrice: prev.value.highPrice > 0 ? Math.max(prev.value.highPrice, nextPx) : nextPx,
                lowPrice: prev.value.lowPrice > 0 ? Math.min(prev.value.lowPrice, nextPx) : nextPx,
              },
            };
          });
        }
      }
    };

    const unsubscribe = subscribeMarketStream(symbol, timeframe, market, {
      onCandle: (liveCandle, isClosed, eventTimeMs = Date.now()) => {
        if (cancelled) return;
        pendingCandle = { candle: liveCandle, isClosed, eventTimeMs };
        scheduleLiveFlush();
      },
      onCandlesSync: (recentBars, savedAtMs = Date.now()) => {
        if (cancelled || recentBars.length === 0) return;
        pendingSyncBars = { bars: recentBars, savedAtMs };
        scheduleLiveFlush();
      },
      onTradePrice: (price, tradeTimeMs, qty = 0, eventTimeMs = Date.now()) => {
        if (cancelled) return;
        const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
        // Accumulate deltas so coalescing multiple trades per flush keeps volume exact.
        pendingTrade = {
          price,
          timeMs: tradeTimeMs,
          eventTimeMs,
          qtyDelta: (pendingTrade?.qtyDelta ?? 0) + safeQty,
          quoteDelta: (pendingTrade?.quoteDelta ?? 0) + price * safeQty,
        };
        scheduleLiveFlush();
      },
      onTicker: (liveTicker, eventTimeMs = Date.now()) => {
        if (cancelled) return;
        pendingTicker = { ticker: liveTicker, eventTimeMs };
        scheduleLiveFlush();
      },
      onStatusChange: (status) => {
        if (!cancelled) setStreamStatus(status);
      },
    });

    const handleOnlineRecover = () => {
      if (cancelled) return;
      resetNetworkCooldowns();
      setError((prevErr) => {
        if (prevErr) {
          setReloadNonce((n) => n + 1);
        }
        return prevErr;
      });
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnlineRecover);
    }

    return () => {
      cancelled = true;
      if (autoRetryTimer) clearTimeout(autoRetryTimer);
      if (backfillRetryTimer) clearTimeout(backfillRetryTimer);
      if (lowDataWatchdogTimer) clearTimeout(lowDataWatchdogTimer);
      if (liveFlushTimer) {
        clearTimeout(liveFlushTimer);
        liveFlushTimer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnlineRecover);
      }
      controller.abort();
      if (historyAbortRef.current) {
        historyAbortRef.current.abort();
        historyAbortRef.current = null;
      }
      loadingMoreRef.current = false;
      unsubscribe();
    };
  }, [symbol, market, timeframe, reloadNonce]);

  // loader + poller untuk aset dari sumber katalog API non-Binance.
  // Polling (bukan WebSocket) sesuai batas rate limit per penyedia; hasil
  // quote dianggap verified karena memang berasal dari sumber resminya.
  useEffect(() => {
    const inst = finInstrument;
    if (!inst) return;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const contextKey = `${inst.symbol}:spot:${timeframe}`;
    setLiveVerifiedContextKey('');
    setLiveVerifiedTickerKey('');
    setError(null);
    setLoading(true);
    setCandles([]);
    setCandlesContextKey('');

    const applyQuote = (price: number, changePctHint?: number) => {
      if (cancelled || !Number.isFinite(price) || price <= 0) return;
      const ref = latestCandlesMetaRef.current?.candles ?? [];
      const lastC = ref[ref.length - 1];
      const prevC = ref[ref.length - 2];
      const changePct = Number.isFinite(changePctHint)
        ? (changePctHint as number)
        : prevC && prevC.close > 0
        ? ((price - prevC.close) / prevC.close) * 100
        : 0;
      setTicker({
        value: {
          symbol: inst.symbol,
          lastPrice: price,
          priceChange: prevC ? price - prevC.close : 0,
          priceChangePercent: changePct,
          highPrice: lastC?.high ?? price,
          lowPrice: lastC?.low ?? price,
          volume: lastC?.volume ?? 0,
          quoteVolume: lastC?.quoteVolume ?? 0,
        },
        market: 'spot',
      });
      setLiveVerifiedTickerKey(`${inst.symbol}:spot`);
      setLiveVerifiedContextKey(contextKey);
    };

    const loadCandles = async () => {
      try {
        const list = await fetchFinCandles(inst, timeframe, 400);
        if (cancelled) return;
        if (list.length === 0) throw new Error('Sumber tidak mengembalikan candle untuk timeframe ini.');
        const capped = capCandlesLength(list);
        setCandles(capped);
        setCandlesContextKey(contextKey);
        const refined = inferPrecisionFromCandles(capped);
        setPricePrecision((prevPrecision) => Math.max(prevPrecision, refined.pricePrecision));
        setLoading(false);
        setError(null);
        const lastClose = capped[capped.length - 1]?.close;
        if (Number.isFinite(lastClose)) applyQuote(lastClose as number);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setCandles([]);
        setCandlesContextKey('');
        setError(`Gagal memuat data ${inst.symbol}: ${(err as Error).message}`);
      }
    };

    void loadCandles();
    const poll = async () => {
      if (cancelled) return;
      try {
        const q = await fetchFinQuote(inst);
        applyQuote(q.price, q.changePct);
      } catch { /* poll berikutnya mencoba lagi; state terakhir dipertahankan */ }
      finally {
        if (!cancelled) pollTimer = setTimeout(poll, inst.seriesKind === 'close' ? 60_000 : 10_000);
      }
    };
    pollTimer = setTimeout(poll, 1_500);

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [finInstrument, timeframe]);

  const handleLoadMoreHistory = useCallback(() => {
    const currentCandles = candlesRef.current;
    if (
      loadingMoreRef.current ||
      !hasMoreHistoryRef.current ||
      currentCandles.length === 0 ||
      currentCandles.length >= INITIAL_BAR_LIMIT
    ) {
      return;
    }
    loadingMoreRef.current = true;
    const requestContextKey = `${symbol}:${market}:${timeframe}`;
    const oldestTimeMs = currentCandles[0].time * 1000 - 1;
    const requestController = new AbortController();
    historyAbortRef.current = requestController;

    fetchKlines(
      symbol,
      timeframe,
      market,
      INITIAL_BAR_LIMIT,
      oldestTimeMs,
      false,
      requestController.signal
    )
      .then((older) => {
        if (
          requestController.signal.aborted ||
          historyContextKeyRef.current !== requestContextKey
        ) return;
        if (older.length < 10) hasMoreHistoryRef.current = false;
        if (older.length > 0) {
          setCandles((prev) => {
            if (prev.length === 0) return older.slice(-INITIAL_BAR_LIMIT);
            const firstPrevTime = prev[0].time;
            const uniqueOlder = older.filter((c) => c.time < firstPrevTime);
            if (uniqueOlder.length === 0) return prev;
            return [...uniqueOlder, ...prev].slice(0, INITIAL_BAR_LIMIT);
          });
        }
      })
      .catch(() => {
        if (requestController.signal.aborted) return;
      })
      .finally(() => {
        if (historyAbortRef.current === requestController) {
          historyAbortRef.current = null;
          loadingMoreRef.current = false;
        }
      });
  }, [symbol, timeframe, market]);

  const handlePrefetchTimeframe = useCallback(
    (tf: Timeframe) => {
      prefetchKlines(symbol, tf, market, INITIAL_BAR_LIMIT);
    },
    [symbol, market]
  );

  const handleRetryChart = useCallback(() => {
    resetNetworkCooldowns();
    setReloadNonce((n) => n + 1);
  }, []);

  const handleSelectAsset = useCallback((asset: SymbolAsset) => {
    const res = validateSymbolAsset(asset);
    if (!res.ok) return;
    userMutatedWorkspaceRef.current = true;
    setFinInstrument(null);
    setSymbol(res.value.symbol);
    setMarket(res.value.market);
    setTimeframe((prev) => resolveTimeframeForMarket(prev, res.value.market));
    setPricePrecision(res.value.pricePrecision);
    setTickSize(res.value.tickSize);
  }, []);

  /** pilih aset dari sumber katalog API non-Binance. */
  const handleSelectFinInstrument = useCallback((inst: FinInstrument) => {
    userMutatedWorkspaceRef.current = true;
    setFinInstrument(inst);
    setSymbol(inst.symbol);
    setMarket('spot');
    const finLabels = ALL_TIMEFRAMES.filter((item) => inst.tfs.includes(item.value));
    const lastTf = finLabels[finLabels.length - 1]?.value ?? '1d';
    setTimeframe((prev) => (finLabels.some((l) => l.value === prev) ? prev : lastTf));
  }, []);

  const handleSelectTimeframe = useCallback(
    (tf: Timeframe) => {
      const res = validateTimeframeForMarket(tf, market);
      if (!res.ok) return;
      userMutatedWorkspaceRef.current = true;
      setTimeframe(res.value);
    },
    [market]
  );

  const applyIndicatorMutation = useCallback(
    (mutator: (prev: IndicatorInstance[]) => IndicatorInstance[]) => {
      const prev = latestIndicatorsRef.current;
      const next = filterValidIndicators(mutator(prev));
      const nowMs = Date.now();
      const curUser = latestUserRef.current;
      const verifiedUid = curUser && curUser.isLocalAccount ? curUser.uid : undefined;
      const tombstoneScope = verifiedUid ?? 'guest';

      const nextInstanceIds = new Set(next.map((i) => i.instanceId));
      const nextIds = new Set(next.map((i) => i.id));
      for (const oldInst of prev) {
        if (!nextInstanceIds.has(oldInst.instanceId)) {
          recordIndicatorDeletionSync(oldInst.instanceId, tombstoneScope);
        }
        if (!nextIds.has(oldInst.id)) {
          recordIndicatorDeletionSync(oldInst.id, tombstoneScope);
        }
      }
      for (const newInst of next) {
        clearIndicatorDeletionSync(newInst.instanceId, tombstoneScope);
        clearIndicatorDeletionSync(newInst.id, tombstoneScope);
      }

      latestIndicatorsRef.current = next;
      userMutatedIndicatorsRef.current = true;
      hasSavedIndicatorsTierRef.current = true;
      lastLocalIndicatorEditAtMsRef.current = nowMs;
      setActiveIndicators(next);

      // Sync journaling is owned by the workspace persistence effect that runs
      // on every activeIndicators change; writing here duplicated the serialization
      // on every indicator toggle/param edit.
    },
    []
  );

  const handleAddIndicator = useCallback(
    (def: IndicatorDefinition) => {
      applyIndicatorMutation((prev) => {
        const addRes = validateAddIndicatorAction({
          indicatorId: def.id,
          existingIndicators: prev,
          allowMultiple: def.allowMultiple,
        });
        if (!addRes.ok) {
          return prev;
        }
        return [
          ...prev,
          {
            instanceId: `${def.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            id: def.id,
            name: def.name,
            visible: true,
            params: { ...def.defaultParams },
          },
        ];
      });
    },
    [applyIndicatorMutation]
  );

  const handleRemoveIndicator = useCallback(
    (instanceId: string) => {
      applyIndicatorMutation((prev) => {
        const rmRes = validateRemoveIndicatorAction({
          instanceId,
          existingIndicators: prev,
        });
        if (!rmRes.ok) return prev;
        return prev.filter((i) => i.instanceId !== rmRes.value.target.instanceId);
      });
    },
    [applyIndicatorMutation]
  );

  const handleToggleIndicatorVisibility = useCallback(
    (instanceId: string) => {
      applyIndicatorMutation((prev) => {
        const tgRes = validateToggleIndicatorAction({
          instanceId,
          existingIndicators: prev,
        });
        if (!tgRes.ok) return prev;
        return prev.map((i) =>
          i.instanceId === tgRes.value.target.instanceId
            ? { ...i, visible: tgRes.value.nextVisible }
            : i
        );
      });
    },
    [applyIndicatorMutation]
  );

  const handleUpdateIndicatorParams = useCallback(
    (instanceId: string, paramPatch: Record<string, number | boolean | string>) => {
      applyIndicatorMutation((prev) => {
        const upRes = validateIndicatorUpdateAction({
          instanceId,
          rawPatch: paramPatch,
          existingIndicators: prev,
        });
        if (!upRes.ok) return prev;
        return prev.map((i) =>
          i.instanceId === upRes.value.target.instanceId
            ? { ...i, params: upRes.value.mergedParams }
            : i
        );
      });
    },
    [applyIndicatorMutation]
  );

  const handleLocalSignIn = useCallback(async (email: string, password: string, displayName: string, createAccount: boolean) => {
    setSyncError(null);
    await signInLocalAccount({ email, password, displayName, createAccount });
  }, []);

  const handleSignOut = useCallback(async () => {
    await signOutLocalAccount();
  }, []);

  const isLocalSignedIn = Boolean(user && user.isLocalAccount);

  const favoriteTargets = useMemo<FavoriteAssetTarget[]>(() => {
    if (isLocalSignedIn) {
      return watchlist.map((w) => ({ symbol: w.symbol, market: w.market }));
    }
    return localFavorites;
  }, [isLocalSignedIn, watchlist, localFavorites]);

  const effectiveWatchlist = useMemo<WatchlistRecord[]>(() => {
    if (isLocalSignedIn) return watchlist;
    return localFavorites.map((f) => ({
      id: `${f.symbol}_${f.market}`,
      symbol: f.symbol,
      market: f.market,
      note: '',
      updatedAtMs: 0,
    }));
  }, [isLocalSignedIn, watchlist, localFavorites]);

  const isCurrentInWatchlist = useMemo(
    () => favoriteTargets.some((w) => w.symbol === symbol && w.market === market),
    [favoriteTargets, symbol, market]
  );

  const handleToggleFavoriteAsset = useCallback(
    async (targetSym: string, targetMkt: MarketType) => {
      const itemRes = validateWatchlistItemInput({ symbol: targetSym, market: targetMkt, note: '' });
      if (!itemRes.ok) return;
      const validSym = itemRes.value.symbol;
      const validMkt = itemRes.value.market;

      if (!user || !user.isLocalAccount) {
        userMutatedWatchlistRef.current = true;
        setLocalFavoritesState((prev) => {
          const exists = prev.some((w) => w.symbol === validSym && w.market === validMkt);
          if (exists) {
            recordWatchlistDeletionSync(validSym, validMkt, 'guest');
          } else {
            clearWatchlistDeletionSync(validSym, validMkt, 'guest');
          }
          const next = exists
            ? prev.filter((w) => !(w.symbol === validSym && w.market === validMkt))
            : [{ symbol: validSym, market: validMkt }, ...prev].slice(0, 64);
          latestLocalFavoritesRef.current = next;
          setLocalFavorites(next);
          return next;
        });
        return;
      }

      userMutatedWatchlistRef.current = true;
      const prevList = latestWatchlistRef.current;
      const wasInWatchlist = prevList.some(
        (w) => w.symbol === validSym && w.market === validMkt
      );
      if (wasInWatchlist) {
        recordWatchlistDeletionSync(validSym, validMkt, user.uid);
      } else {
        clearWatchlistDeletionSync(validSym, validMkt, user.uid);
      }
      const nextList: WatchlistRecord[] = wasInWatchlist
        ? prevList.filter((w) => !(w.symbol === validSym && w.market === validMkt))
        : [
            {
              id: itemRes.value.id,
              symbol: validSym,
              market: validMkt,
              note: itemRes.value.note,
              updatedAtMs: Date.now(),
            },
            ...prevList,
          ];
      latestWatchlistRef.current = nextList;
      setWatchlist(nextList);
      saveLocalWatchlistSync(
        {
          items: nextList,
          updatedAtMs: Date.now(),
          dirtyLocalSave: true,
        },
        user.uid
      );
      enqueueLocalWorkspaceWrite(user.uid, {
        watchlistJson: JSON.stringify(nextList),
      });
      void flushLocalWrites(user.uid);

      try {
        setSyncStatus('saving');
        if (wasInWatchlist) {
          await deleteLocalWatchlistItem(user.uid, validSym, validMkt);
        } else {
          await upsertLocalWatchlistItem(user.uid, validSym, validMkt, '');
        }
        saveLocalWatchlistSync(
          {
            items: latestWatchlistRef.current,
            updatedAtMs: Date.now(),
            dirtyLocalSave: false,
          },
          user.uid
        );
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice(null);
      } catch {
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice('Daftar aset belum selesai ditulis ke penyimpanan lokal.');
      }
    },
    [user]
  );

  const handleToggleCurrentWatchlist = useCallback(async () => {
    await handleToggleFavoriteAsset(symbol, market);
  }, [handleToggleFavoriteAsset, symbol, market]);

  const handleRemoveWatchlistItem = useCallback(
    async (sym: string, mkt: MarketType) => {
      const itemRes = validateWatchlistItemInput({ symbol: sym, market: mkt });
      if (!itemRes.ok) return;
      const validSym = itemRes.value.symbol;
      const validMkt = itemRes.value.market;

      if (!user || !user.isLocalAccount) {
        userMutatedWatchlistRef.current = true;
        recordWatchlistDeletionSync(validSym, validMkt, 'guest');
        setLocalFavoritesState((prev) => {
          const next = prev.filter((w) => !(w.symbol === validSym && w.market === validMkt));
          latestLocalFavoritesRef.current = next;
          setLocalFavorites(next);
          return next;
        });
        return;
      }
      userMutatedWatchlistRef.current = true;
      recordWatchlistDeletionSync(validSym, validMkt, user.uid);
      const nextList = latestWatchlistRef.current.filter(
        (w) => !(w.symbol === validSym && w.market === validMkt)
      );
      latestWatchlistRef.current = nextList;
      setWatchlist(nextList);
      saveLocalWatchlistSync(
        {
          items: nextList,
          updatedAtMs: Date.now(),
          dirtyLocalSave: true,
        },
        user.uid
      );
      enqueueLocalWorkspaceWrite(user.uid, {
        watchlistJson: JSON.stringify(nextList),
      });
      void flushLocalWrites(user.uid);

      try {
        await deleteLocalWatchlistItem(user.uid, validSym, validMkt);
        saveLocalWatchlistSync(
          {
            items: latestWatchlistRef.current,
            updatedAtMs: Date.now(),
            dirtyLocalSave: false,
          },
          user.uid
        );
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice(null);
      } catch {
        setSyncStatus('local');
        setSyncError(null);
        setLocalNotice('Daftar aset belum selesai ditulis ke penyimpanan lokal.');
      }
    },
    [user]
  );

  const handleSelectWatchlistAsset = useCallback((sym: string, mkt: MarketType) => {
    const sRes = validateSymbol(sym);
    const mRes = validateMarket(mkt);
    if (!sRes.ok || !mRes.ok) return;
    userMutatedWorkspaceRef.current = true;
    setSymbol(sRes.value);
    setMarket(mRes.value);
    setTimeframe((prev) => resolveTimeframeForMarket(prev, mRes.value));
  }, []);

  const handleResetChartDefault = useCallback(() => {
    chartHandleRef.current?.resetToDefaultView();
  }, []);

  const expectedCandlesKey = `${symbol}:${market}:${timeframe}`;
  const expectedTickerKey = `${symbol}:${market}`;
  const hasMatchedCandles = candlesContextKey === expectedCandlesKey && candles.length > 0;
  const hasVerifiedCandlesPrice = hasMatchedCandles && liveVerifiedContextKey === expectedCandlesKey;
  const activeTicker =
    ticker?.value.symbol === symbol && ticker.market === market ? ticker.value : null;
  const hasVerifiedTickerPrice =
    Boolean(activeTicker) && liveVerifiedTickerKey === expectedTickerKey;
  const currentPrice =
    activeTicker?.lastPrice ??
    (hasMatchedCandles ? candles[candles.length - 1].close : undefined) ??
    0;
  if (hasMatchedCandles) {
    latestCandlesMetaRef.current = {
      assetKey: getPaperAssetKey(symbol, market),
      candles,
    };
  }
  const isUp = (activeTicker?.priceChangePercent ?? 0) >= 0;

  // Persist active OHLC changes to IndexedDB/localStorage at a bounded cadence.
  // This covers live WebSocket updates as well as completed candles without
  // writing synchronously into localStorage on every market tick.
  const lastCandlePersistAtRef = useRef(0);
  useEffect(() => {
    if (!hasMatchedCandles) return;
    const elapsed = Date.now() - lastCandlePersistAtRef.current;
    const delay = Math.max(0, 3_000 - elapsed);
    // Read the live candle array from the ref inside the timer instead of keeping
    // `candles` in deps – otherwise this effect re-scheduled itself on every tick.
    const timer = window.setTimeout(() => {
      const snapshot = candlesRef.current;
      if (snapshot.length === 0) return;
      saveBackupCandles(symbol, timeframe, market, snapshot);
      lastCandlePersistAtRef.current = Date.now();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [hasMatchedCandles, symbol, timeframe, market]);

  // Always keep Memory (RAM) + Local (IndexedDB unlimited + compact localStorage) synchronized
  useEffect(() => {
    if (!hasHydratedIdbRef.current && !guestMutatedBeforeIdbRef.current) return;
    const scopeKey = isLocalSignedIn && user ? user.uid : undefined;
    commitPaperMemoryAndLocal(paperBalance, paperInitialBalance, paperOrders, scopeKey);
  }, [isLocalSignedIn, user, paperBalance, paperInitialBalance, paperOrders, commitPaperMemoryAndLocal]);

  // Core synchronous + effect-driven auto SL/TP/LIQ trigger evaluator (captures live ticks AND post-entry wicks)
  const evaluateAndSettlePaperOrdersSync = useCallback(
    (feedUpdate?: {
      assetKey: string;
      price?: number;
      updatedAtMs?: number;
      candleBars?: ReadonlyArray<Candle>;
    }) => {
      const snap = latestPaperRef.current;
      // Cache the status==='open' filter keyed by the orders array identity: the full
      // history can hold thousands of orders and re-filtering it on every tick was O(n)
      // per trade message.
      const ordersSnapshot = snap.orders;
      let cachedOpen = openOrdersCacheRef.current;
      if (cachedOpen.source !== ordersSnapshot) {
        cachedOpen = {
          source: ordersSnapshot,
          open: ordersSnapshot.filter((o) => o.status === 'open'),
        };
        openOrdersCacheRef.current = cachedOpen;
      }
      const openOrders = cachedOpen.open.filter(
        (o) =>
          o.status === 'open' &&
          !settlingPaperIdsRef.current.has(o.orderId) &&
          !recentlySettledOrdersRef.current.has(o.orderId)
      );
      if (openOrders.length === 0) return;

      const openIdSet = new Set(openOrders.map((o) => o.orderId));
      for (const trackedId of postEntryEnvelopesRef.current.keys()) {
        if (!openIdSet.has(trackedId)) {
          postEntryEnvelopesRef.current.delete(trackedId);
        }
      }

      const nowMs = Date.now();
      const chartMeta = latestCandlesMetaRef.current;
      const envelopeMap: Record<string, OrderPriceEnvelope> = {};

      for (const order of openOrders) {
        const assetKey = getPaperAssetKey(order.symbol, order.market);
        let tracker = postEntryEnvelopesRef.current.get(order.orderId);
        if (!tracker) {
          const matchingChartTail =
            chartMeta.assetKey === assetKey && chartMeta.candles.length > 0
              ? chartMeta.candles[chartMeta.candles.length - 1]
              : null;
          tracker = createOrderEnvelopeTracker(
            order.orderId,
            order.entryPrice,
            order.openedAtMs,
            matchingChartTail && Number(matchingChartTail.time) * 1000 <= order.openedAtMs
              ? matchingChartTail
              : null
          );
          postEntryEnvelopesRef.current.set(order.orderId, tracker);
        }
        const barsForOrder: Candle[] = [];
        if (feedUpdate?.assetKey === assetKey && feedUpdate.candleBars && feedUpdate.candleBars.length > 0) {
          barsForOrder.push(...feedUpdate.candleBars);
        } else if (chartMeta.assetKey === assetKey && chartMeta.candles.length > 0) {
          const tailStart = Math.max(0, chartMeta.candles.length - 8);
          for (let i = tailStart; i < chartMeta.candles.length; i++) {
            barsForOrder.push(chartMeta.candles[i]);
          }
        }

        const livePx =
          feedUpdate?.assetKey === assetKey &&
          typeof feedUpdate.price === 'number' &&
          Number.isFinite(feedUpdate.price) &&
          feedUpdate.price > 0
            ? feedUpdate.price
            : latestPaperLivePricesRef.current[assetKey];
        const evtMs =
          (feedUpdate?.assetKey === assetKey ? feedUpdate.updatedAtMs : undefined) ??
          paperPriceUpdatedAtRef.current[assetKey] ??
          nowMs;

        const env = advanceOrderEnvelopeTracker(tracker, {
          livePrice: livePx,
          eventTimeMs: evtMs,
          candleBars: barsForOrder,
        });
        if (env) {
          envelopeMap[order.orderId] = env;
        }
      }

      const { triggeredClosed } = evaluateAutoTriggers(
        openOrders,
        latestPaperLivePricesRef.current,
        nowMs,
        paperPriceUpdatedAtRef.current,
        envelopeMap
      );
      if (triggeredClosed.length === 0) return;

      const closedMap = new Map(triggeredClosed.map((c) => [c.orderId, c]));
      for (const c of triggeredClosed) {
        settlingPaperIdsRef.current.add(c.orderId);
        recentlySettledOrdersRef.current.set(c.orderId, c);
        postEntryEnvelopesRef.current.delete(c.orderId);
      }

      const pnlDelta = triggeredClosed.reduce((sum, c) => sum + c.realizedPnlUsd, 0);
      const nextBalance = Math.max(
        0,
        Number((latestPaperRef.current.balance + pnlDelta).toFixed(2))
      );

      const nextOrders = latestPaperRef.current.orders.map((o) => closedMap.get(o.orderId) ?? o);
      latestPaperRef.current = {
        ...latestPaperRef.current,
        balance: nextBalance,
        orders: nextOrders,
      };
      guestMutatedBeforeIdbRef.current = true;
      setPaperBalance(nextBalance);
      setPaperOrders(nextOrders);
      // Durability is handled centrally by the paper-commit echo effect (fires on
      // paperBalance/paperOrders changes); committing twice here serialized the
      // whole order ledger back-to-back on every auto settlement.

      const currentUser = latestUserRef.current;
      if (currentUser && currentUser.isLocalAccount) {
        const uid = currentUser.uid;
        const initBal = latestPaperRef.current.initialBalance;

        persistPaperLocal(currentUser, {
          balance: nextBalance,
          initialBalance: initBal,
          orders: triggeredClosed,
          auditAction: 'AUTO_SETTLE',
          auditDetails: `Count: ${triggeredClosed.length}`,
        });

        if (true) {
          void enqueuePaperWrite(() =>
            settleLocalPaperOrdersBatch(uid, triggeredClosed, nextBalance, initBal)
          )
            .catch(() => {
              setSyncStatus('local');
              setSyncError(null);
              setLocalNotice('Riwayat posisi belum selesai ditulis ke database lokal.');
            })
            .finally(() => {
              for (const c of triggeredClosed) {
                settlingPaperIdsRef.current.delete(c.orderId);
              }
            });
        } else {
          for (const c of triggeredClosed) {
            settlingPaperIdsRef.current.delete(c.orderId);
          }
        }
      } else {
        for (const c of triggeredClosed) {
          settlingPaperIdsRef.current.delete(c.orderId);
        }
      }
    },
    [enqueuePaperWrite, persistPaperLocal]
  );
  evaluateAndSettlePaperOrdersSyncRef.current = evaluateAndSettlePaperOrdersSync;

  // Keep verified live mark price for currently active symbol saved into paperLivePrices
  useEffect(() => {
    if (!hasVerifiedTickerPrice && !hasVerifiedCandlesPrice) return;
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return;
    const key = getPaperAssetKey(symbol, market);
    const nowMs = Date.now();
    paperPriceUpdatedAtRef.current[key] = nowMs;
    latestPaperLivePricesRef.current = {
      ...latestPaperLivePricesRef.current,
      [key]: currentPrice,
    };
    // The ref above already feeds the settlement evaluator; throttle the React
    // state copy (only consumed for modal display) to ~1Hz to avoid one extra
    // full render per live tick.
    if (nowMs - paperLiveStateSyncAtRef.current >= 1000) {
      paperLiveStateSyncAtRef.current = nowMs;
      setPaperLivePrices((prev) =>
        prev[key] === currentPrice ? prev : { ...prev, [key]: currentPrice }
      );
    }
    evaluateAndSettlePaperOrdersSync({
      assetKey: key,
      price: currentPrice,
      updatedAtMs: nowMs,
      candleBars: hasMatchedCandles ? candles.slice(-8) : undefined,
    });
  }, [
    symbol,
    market,
    currentPrice,
    hasVerifiedTickerPrice,
    hasVerifiedCandlesPrice,
    hasMatchedCandles,
    candles,
    evaluateAndSettlePaperOrdersSync,
  ]);

  // Poll live prices & 1m wick bars for open paper positions on pairs other than the currently viewed chart
  const offChartOpenAssets = useMemo(() => {
    const map = new Map<string, { symbol: string; market: MarketType }>();
    for (const o of paperOrders) {
      if (o.status !== 'open') continue;
      if (o.symbol === symbol && o.market === market) continue;
      const key = getPaperAssetKey(o.symbol, o.market);
      if (!map.has(key)) {
        map.set(key, { symbol: o.symbol, market: o.market });
      }
    }
    return Array.from(map.values());
  }, [paperOrders, symbol, market]);

  useEffect(() => {
    if (offChartOpenAssets.length === 0) return;
    let active = true;
    let pollInFlight = false;
    const poll = async () => {
      if (!active || pollInFlight) return;
      pollInFlight = true;
      try {
        const results = await Promise.allSettled(
          offChartOpenAssets.map(async (item) => {
            const [tickerRes, barsRes] = await Promise.allSettled([
              fetch24hrTicker(item.symbol, item.market),
              fetchKlines(item.symbol, '1m', item.market, 3, undefined, true),
            ]);
            const bars = barsRes.status === 'fulfilled' ? barsRes.value : [];
            let price =
              tickerRes.status === 'fulfilled' && tickerRes.value.symbol === item.symbol
                ? tickerRes.value.lastPrice
                : 0;
            if ((!Number.isFinite(price) || price <= 0) && bars.length > 0) {
              price = bars[bars.length - 1].close;
            }
            if (!Number.isFinite(price) || price <= 0) return null;
            return { key: getPaperAssetKey(item.symbol, item.market), price, bars };
          })
        );
        if (!active) return;
        const pollNowMs = Date.now();
        const updatedEntries: Array<{ key: string; price: number; bars: Candle[] }> = [];
        setPaperLivePrices((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const res of results) {
            if (
              res.status === 'fulfilled' &&
              res.value &&
              Number.isFinite(res.value.price) &&
              res.value.price > 0
            ) {
              paperPriceUpdatedAtRef.current[res.value.key] = pollNowMs;
              latestPaperLivePricesRef.current = {
                ...latestPaperLivePricesRef.current,
                [res.value.key]: res.value.price,
              };
              updatedEntries.push(res.value);
              if (next[res.value.key] !== res.value.price) {
                next[res.value.key] = res.value.price;
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
        for (const entry of updatedEntries) {
          evaluateAndSettlePaperOrdersSync({
            assetKey: entry.key,
            price: entry.price,
            updatedAtMs: pollNowMs,
            candleBars: entry.bars,
          });
        }
      } finally {
        pollInFlight = false;
      }
    };
    const onWake = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void poll();
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 1500);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onWake);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onWake);
    }
    return () => {
      active = false;
      clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onWake);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onWake);
      }
    };
  }, [offChartOpenAssets, evaluateAndSettlePaperOrdersSync]);

  // Backup auto-trigger evaluation on any React state update (order creation, target edit, candle hydration).
  // Rate-limited to ~1Hz: live ticks are already evaluated synchronously from the stream flush,
  // so this backup path no longer needs to re-run on every candle/paperLivePrices identity change.
  useEffect(() => {
    const nowMs = Date.now();
    if (nowMs - lastPaperEvalRunAtRef.current < 1000) return;
    lastPaperEvalRunAtRef.current = nowMs;
    evaluateAndSettlePaperOrdersSync();
  }, [paperOrders, paperLivePrices, candles, evaluateAndSettlePaperOrdersSync]);

  const handleUpdatePaperBalance = useCallback(
    (
      newBalance: number,
      resetInitial = false,
      explicitInitialBalance?: number,
      auditAction?: string,
      auditDetails?: string
    ) => {
      const snap = latestPaperRef.current;
      const lockedMargin = snap.orders
        .filter((o) => o.status === 'open')
        .reduce((sum, o) => sum + o.marginUsd, 0);
      const balRes = validatePaperBalanceUpdate({
        balance: Number(Number(newBalance).toFixed(2)),
        initialBalance:
          explicitInitialBalance !== undefined
            ? Number(Number(explicitInitialBalance).toFixed(2))
            : undefined,
        lockedMargin,
        resetInitial,
      });
      if (!balRes.ok) return;

      const cleanBalance = Number(balRes.value.balance.toFixed(2));
      const nextInitial =
        balRes.value.initialBalance !== undefined
          ? Number(balRes.value.initialBalance.toFixed(2))
          : resetInitial
          ? cleanBalance
          : snap.initialBalance;
      const shouldSyncInitial =
        resetInitial || balRes.value.initialBalance !== undefined;

      guestMutatedBeforeIdbRef.current = true;
      latestPaperRef.current = {
        ...snap,
        balance: cleanBalance,
        initialBalance: nextInitial,
      };
      setPaperBalance(cleanBalance);
      if (shouldSyncInitial) {
        setPaperInitialBalance(nextInitial);
      }

      commitPaperMemoryAndLocal(
        cleanBalance,
        nextInitial,
        latestPaperRef.current.orders,
        user?.isLocalAccount ? user.uid : undefined
      );

      if (user && user.isLocalAccount) {
        persistPaperLocal(user, {
          balance: cleanBalance,
          initialBalance: nextInitial,
          auditAction: auditAction || (resetInitial ? 'RESET_BALANCE' : 'UPDATE_BALANCE'),
          auditDetails: auditDetails || `Balance: ${cleanBalance}`,
        });

        if (true) {
          const uid = user.uid;
          void enqueueBatchedPaperWrite(() =>
            saveLocalPaperAccountBalance(
              uid,
              cleanBalance,
              shouldSyncInitial ? nextInitial : undefined
            )
          ).catch(() => {
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice('Perubahan akun belum selesai tersimpan pada database perangkat.');
          });
        }
      }
    },
    [user, enqueueBatchedPaperWrite, commitPaperMemoryAndLocal, persistPaperLocal]
  );

  const handleOpenPaperOrder = useCallback(
    (params: {
      symbol: string;
      market: MarketType;
      side: PaperOrderSide;
      lots: number;
      count?: number;
      leverage: number;
      entryPrice: number;
      takeProfit?: number | null;
      stopLoss?: number | null;
    }) => {
      const snap = latestPaperRef.current;
      const lockedMargin = snap.orders
        .filter((o) => o.status === 'open')
        .reduce((sum, o) => sum + o.marginUsd, 0);
      const availableBalance = Math.max(0, snap.balance - lockedMargin);

      const orderRes = validateOpenPaperOrderInput({
        symbol: params.symbol,
        market: params.market,
        side: params.side,
        lots: params.lots,
        positionCount: params.count ?? 1,
        leverage: params.leverage,
        entryPrice: params.entryPrice,
        takeProfit: params.takeProfit,
        stopLoss: params.stopLoss,
        availableBalance,
      });
      if (!orderRes.ok) return;

      const valid = orderRes.value;
      const ordersToCreate = createPaperOrders({
        symbol: valid.symbol,
        market: valid.market,
        side: valid.side,
        lotsPerOrder: valid.lots,
        positionCount: valid.positionCount,
        leverage: valid.leverage,
        entryPrice: valid.entryPrice,
        takeProfit: valid.takeProfit,
        stopLoss: valid.stopLoss,
      });

      const totalMargin = ordersToCreate.reduce((sum, o) => sum + o.marginUsd, 0);
      if (totalMargin > availableBalance + 1e-6) {
        return;
      }

      const orderAssetKey = getPaperAssetKey(valid.symbol, valid.market);
      const chartMeta = latestCandlesMetaRef.current;
      const activeBar =
        chartMeta.assetKey === orderAssetKey && chartMeta.candles.length > 0
          ? chartMeta.candles[chartMeta.candles.length - 1]
          : null;
      for (const created of ordersToCreate) {
        postEntryEnvelopesRef.current.set(
          created.orderId,
          createOrderEnvelopeTracker(
            created.orderId,
            valid.entryPrice,
            created.openedAtMs,
            activeBar
          )
        );
      }

      const nextOrders = [...ordersToCreate, ...snap.orders];
      latestPaperRef.current = {
        ...snap,
        orders: nextOrders,
      };
      guestMutatedBeforeIdbRef.current = true;
      setPaperOrders(nextOrders);

      commitPaperMemoryAndLocal(
        snap.balance,
        snap.initialBalance,
        nextOrders,
        user?.isLocalAccount ? user.uid : undefined
      );

      if (user && user.isLocalAccount) {
        persistPaperLocal(user, {
          balance: snap.balance,
          initialBalance: snap.initialBalance,
          orders: ordersToCreate,
          auditAction: ordersToCreate.length === 1 ? 'OPEN_ORDER' : 'OPEN_BATCH_ORDERS',
          auditDetails: `${ordersToCreate.length} x ${valid.symbol} ${valid.side}`,
        });
        if (true) {
          void enqueueBatchedPaperWrite(() => createLocalPaperOrdersBatch(user.uid, ordersToCreate)).catch(() => {
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice('Posisi belum selesai ditulis ke database lokal.');
          });
        }
      }
    },
    [user, enqueueBatchedPaperWrite, commitPaperMemoryAndLocal, persistPaperLocal]
  );

  const handleClosePaperOrder = useCallback(
    (orderId: string, exitPrice: number) => {
      const snap = latestPaperRef.current;
      const target = snap.orders.find(
        (o) => o.orderId === orderId && o.status === 'open'
      );
      if (!target) {
        return;
      }

      const liveMark = latestPaperLivePricesRef.current[getPaperAssetKey(target.symbol, target.market)];
      const safeExit =
        Number.isFinite(liveMark) && liveMark > 0
          ? liveMark
          : target.symbol === symbol && target.market === market && Number.isFinite(currentPrice) && currentPrice > 0
          ? currentPrice
          : Number.isFinite(exitPrice) && exitPrice > 0
          ? exitPrice
          : target.entryPrice;

      const closeRes = validateClosePaperOrderAction({
        orders: snap.orders,
        orderId,
        exitPrice: safeExit,
        closeReason: 'MANUAL',
      });
      if (!closeRes.ok) return;

      settlingPaperIdsRef.current.delete(orderId);
      recentlySettledOrdersRef.current.delete(orderId);

      const closed = closePaperOrder(
        closeRes.value.order,
        closeRes.value.exitPrice,
        closeRes.value.closeReason,
        Date.now()
      );
      recentlySettledOrdersRef.current.set(orderId, closed);
      const nextBalance = Math.max(
        0,
        Number((snap.balance + closed.realizedPnlUsd).toFixed(2))
      );
      const nextOrders = snap.orders.map((o) => (o.orderId === orderId ? closed : o));
      latestPaperRef.current = {
        ...snap,
        balance: nextBalance,
        orders: nextOrders,
      };
      guestMutatedBeforeIdbRef.current = true;

      setPaperBalance(nextBalance);
      setPaperOrders(nextOrders);

      commitPaperMemoryAndLocal(
        nextBalance,
        snap.initialBalance,
        nextOrders,
        user?.isLocalAccount ? user.uid : undefined
      );

      if (user && user.isLocalAccount) {
        const uid = user.uid;
        const initBal = snap.initialBalance;
        persistPaperLocal(user, {
          balance: nextBalance,
          initialBalance: initBal,
          orders: [closed],
          auditAction: 'CLOSE_ORDER',
          auditDetails: `${closed.symbol} PnL: ${closed.realizedPnlUsd.toFixed(2)}`,
        });

        if (true) {
          void enqueueBatchedPaperWrite(() =>
            settleLocalPaperOrdersBatch(uid, [closed], nextBalance, initBal)
          ).catch(() => {
            setSyncStatus('local');
            setSyncError(null);
            setLocalNotice('Penutupan posisi belum selesai ditulis ke database lokal.');
          });
        }
      }
    },
    [symbol, market, currentPrice, user, enqueueBatchedPaperWrite, commitPaperMemoryAndLocal, persistPaperLocal]
  );

  const handleCloseAllPaperOrders = useCallback(() => {
    const snap = latestPaperRef.current;
    const openToClose = snap.orders.filter((o) => o.status === 'open');
    if (openToClose.length === 0) return;

    const nowMs = Date.now();
    const liveMap = latestPaperLivePricesRef.current;
    const closedList = openToClose.map((o) => {
      settlingPaperIdsRef.current.delete(o.orderId);
      recentlySettledOrdersRef.current.delete(o.orderId);
      const key = getPaperAssetKey(o.symbol, o.market);
      const mark =
        liveMap[key] ??
        (o.symbol === symbol && o.market === market && currentPrice > 0
          ? currentPrice
          : o.entryPrice);
      const closed = closePaperOrder(o, mark, 'MANUAL', nowMs);
      recentlySettledOrdersRef.current.set(o.orderId, closed);
      return closed;
    });

    const closedMap = new Map(closedList.map((c) => [c.orderId, c]));
    const totalDelta = closedList.reduce((sum, c) => sum + c.realizedPnlUsd, 0);
    const nextBalance = Math.max(
      0,
      Number((snap.balance + totalDelta).toFixed(2))
    );
    const nextOrders = snap.orders.map((o) => closedMap.get(o.orderId) ?? o);
    latestPaperRef.current = {
      ...snap,
      balance: nextBalance,
      orders: nextOrders,
    };
    guestMutatedBeforeIdbRef.current = true;

    setPaperBalance(nextBalance);
    setPaperOrders(nextOrders);

    commitPaperMemoryAndLocal(
      nextBalance,
      snap.initialBalance,
      nextOrders,
      user?.isLocalAccount ? user.uid : undefined
    );

    if (user && user.isLocalAccount) {
      const uid = user.uid;
      const initBal = snap.initialBalance;
      persistPaperLocal(user, {
        balance: nextBalance,
        initialBalance: initBal,
        orders: closedList,
        auditAction: 'CLOSE_ALL_ORDERS',
        auditDetails: `Closed ${closedList.length} orders, Total PnL: ${totalDelta.toFixed(2)}`,
      });

      if (true) {
        void enqueueBatchedPaperWrite(() =>
          settleLocalPaperOrdersBatch(uid, closedList, nextBalance, initBal)
        ).catch(() => {
          setSyncStatus('local');
          setSyncError(null);
          setLocalNotice('Penutupan posisi belum selesai ditulis ke database lokal.');
        });
      }
    }
  }, [
    symbol,
    market,
    currentPrice,
    user,
    enqueueBatchedPaperWrite,
    commitPaperMemoryAndLocal,
    persistPaperLocal,
  ]);

  const handleUpdatePaperOrderTargets = useCallback(
    (orderId: string, takeProfit: number | null, stopLoss: number | null) => {
      const snap = latestPaperRef.current;
      const target = snap.orders.find((o) => o.orderId === orderId && o.status === 'open');
      if (!target) return;

      const assetKey = getPaperAssetKey(target.symbol, target.market);
      const liveMark =
        target.symbol === symbol && target.market === market && currentPrice > 0
          ? currentPrice
          : latestPaperLivePricesRef.current[assetKey] ?? target.entryPrice;
      const refPrice = Number.isFinite(liveMark) && liveMark > 0 ? liveMark : target.entryPrice;

      const validRes = validateTargetsForOrdersDetailed(
        [target],
        refPrice,
        takeProfit,
        stopLoss
      );
      if (!validRes.ok) return;

      const editNowMs = Date.now();
      const chartMeta = latestCandlesMetaRef.current;
      const activeBar =
        chartMeta.assetKey === assetKey && chartMeta.candles.length > 0
          ? chartMeta.candles[chartMeta.candles.length - 1]
          : null;
      postEntryEnvelopesRef.current.set(
        orderId,
        createOrderEnvelopeTracker(orderId, refPrice, editNowMs, activeBar)
      );

      const nextOrders = snap.orders.map((o) =>
        o.orderId === orderId && o.status === 'open'
          ? {
              ...o,
              takeProfit: validRes.value.takeProfit ?? null,
              stopLoss: validRes.value.stopLoss ?? null,
            }
          : o
      );
      latestPaperRef.current = { ...snap, orders: nextOrders };
      guestMutatedBeforeIdbRef.current = true;
      setPaperOrders(nextOrders);

      commitPaperMemoryAndLocal(
        snap.balance,
        snap.initialBalance,
        nextOrders,
        user?.isLocalAccount ? user.uid : undefined
      );

      if (user && user.isLocalAccount) {
        const updatedOrder = nextOrders.find((o) => o.orderId === orderId);
        if (updatedOrder) {
          persistPaperLocal(user, { orders: [updatedOrder] });
          if (true) {
            void enqueueBatchedPaperWrite(() => updateLocalPaperOrderTargetsBatch(user.uid, [{
              orderId: updatedOrder.orderId,
              takeProfit: updatedOrder.takeProfit,
              stopLoss: updatedOrder.stopLoss,
            }])).catch(() => {
              setSyncStatus('local');
              setSyncError(null);
              setLocalNotice('Target posisi belum selesai ditulis ke database lokal.');
            });
          }
        }
      }
    },
    [symbol, market, currentPrice, user, enqueueBatchedPaperWrite, commitPaperMemoryAndLocal, persistPaperLocal]
  );

  const handleUpdateAssetPaperOrderTargets = useCallback(
    (
      targetSymbol: string,
      targetMarket: MarketType,
      takeProfit: number | null | undefined,
      stopLoss: number | null | undefined,
      sideFilter: PaperOrderSide | 'ALL' = 'ALL'
    ) => {
      const excluded = new Set<string>([
        ...settlingPaperIdsRef.current,
        ...recentlySettledOrdersRef.current.keys(),
      ]);
      const snap = latestPaperRef.current;
      const normSym = targetSymbol.trim().toUpperCase();
      const targetOrders = snap.orders.filter(
        (o) =>
          o.status === 'open' &&
          !excluded.has(o.orderId) &&
          o.symbol.trim().toUpperCase() === normSym &&
          o.market === targetMarket &&
          (sideFilter === 'ALL' || o.side === sideFilter)
      );
      if (targetOrders.length === 0) return;

      const assetKey = getPaperAssetKey(normSym, targetMarket);
      const liveMark =
        normSym === symbol && targetMarket === market && currentPrice > 0
          ? currentPrice
          : latestPaperLivePricesRef.current[assetKey] ?? targetOrders[0].entryPrice;
      const refPrice =
        Number.isFinite(liveMark) && liveMark > 0 ? liveMark : targetOrders[0].entryPrice;

      const validRes = validateTargetsForOrdersDetailed(
        targetOrders,
        refPrice,
        takeProfit,
        stopLoss,
        { requireAtLeastOneTargetParam: true }
      );
      if (!validRes.ok) return;

      const { nextOrders, updatedTargets } = applyAssetOrderTargets(snap.orders, {
        symbol: normSym,
        market: targetMarket,
        takeProfit: validRes.value.takeProfit,
        stopLoss: validRes.value.stopLoss,
        sideFilter,
        excludeOrderIds: excluded,
      });
      if (updatedTargets.length === 0) return;

      const editNowMs = Date.now();
      const chartMeta = latestCandlesMetaRef.current;
      const activeBar =
        chartMeta.assetKey === assetKey && chartMeta.candles.length > 0
          ? chartMeta.candles[chartMeta.candles.length - 1]
          : null;
      for (const u of updatedTargets) {
        postEntryEnvelopesRef.current.set(
          u.orderId,
          createOrderEnvelopeTracker(u.orderId, refPrice, editNowMs, activeBar)
        );
      }

      latestPaperRef.current = { ...snap, orders: nextOrders };
      guestMutatedBeforeIdbRef.current = true;
      setPaperOrders(nextOrders);

      commitPaperMemoryAndLocal(
        snap.balance,
        snap.initialBalance,
        nextOrders,
        user?.isLocalAccount ? user.uid : undefined
      );

      if (user && user.isLocalAccount) {
        const updatedIds = new Set(updatedTargets.map((u) => u.orderId));
        const changedOrders = nextOrders.filter((o) => updatedIds.has(o.orderId));
        if (changedOrders.length > 0) {
          persistPaperLocal(user, { orders: changedOrders });
          if (true) {
            void enqueueBatchedPaperWrite(() => updateLocalPaperOrderTargetsBatch(user.uid, changedOrders.map((order) => ({
              orderId: order.orderId,
              takeProfit: order.takeProfit,
              stopLoss: order.stopLoss,
            })))).catch(() => {
              setSyncStatus('local');
              setSyncError(null);
              setLocalNotice('Target posisi belum selesai ditulis ke database lokal.');
            });
          }
        }
      }
    },
    [symbol, market, currentPrice, user, enqueueBatchedPaperWrite, commitPaperMemoryAndLocal, persistPaperLocal]
  );

  const openPaperOrders = useMemo(
    () => paperOrders.filter((o) => o.status === 'open'),
    [paperOrders]
  );
  const openPaperOrdersCount = openPaperOrders.length;

  useEffect(() => {
    const nextTitle =
      currentPrice > 0
        ? `${formatPrice(currentPrice, pricePrecision)} · ${symbol} | Market Terminal`
        : `${symbol} | Market Terminal`;
    if (document.title !== nextTitle) {
      document.title = nextTitle;
    }
  }, [currentPrice, pricePrecision, symbol]);

  const localDbRuntimeStatus = getLocalDbStatus();

  return (
    <div
      ref={appRootRef}
      className="pm-app-shell min-h-0 w-full overflow-x-hidden overflow-y-hidden text-[#F2F0EB]"
    >
      <aside className="pm-side-rail" aria-label="Navigasi utama terminal">
        <div className="pm-rail-logo" aria-hidden="true"><BarChart3 size={19} /></div>
        <nav className="pm-rail-nav">
          {([
            ['assets', 'Aset', Search],
            ['chart', 'Chart', BarChart3],
            ['trade', 'Trade', Activity],
            ['history', 'Riwayat', Clock3],
            ['account', 'Akun', UserIcon],
          ] as const).map(([id, label, RailIcon]) => (
            <button
              key={id}
              type="button"
              className={activeScreen === id ? 'active' : ''}
              aria-current={activeScreen === id ? 'page' : undefined}
              title={label}
              onClick={() => navigateMainScreen(id as MainScreen)}
            >
              <RailIcon size={19} />
              <span>{label}</span>
              {id === 'trade' && openPaperOrdersCount > 0 ? (
                <span className="pm-railnav-badge">{openPaperOrdersCount}</span>
              ) : null}
            </button>
          ))}
        </nav>
        <div className="pm-rail-foot">
          <div className="pm-rail-live"><span className="pm-rail-live-dot" />LIVE</div>
          <button
            type="button"
            className="pm-rail-more"
            title="Aksi cepat & alat terminal"
            aria-label="Aksi cepat"
            onClick={() => setIsQuickActionsOpen(true)}
          >
            <MoreHorizontal size={19} />
          </button>
        </div>
      </aside>
      <div className="pm-shell-col">
      {activeScreen === 'chart' && (<>
      {/* Top Terminal Toolbar */}
      <header className="pm-app-header flex flex-wrap lg:flex-nowrap items-center justify-between gap-1.5 sm:gap-2 shrink-0">
        {/* Zone 1: Asset Pair, Watchlist & Live Price */}
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between sm:justify-start gap-1.5 sm:gap-2 min-w-0 w-full sm:w-auto">
          <div className="flex items-center gap-1.5 min-w-0 shrink-0">
            <button
              type="button"
              onClick={() => {
                // pencarian aset langsung dari Chart – modal ringkas
                // kosong tanpa pengelompokan; hasil menyertakan nama penyedia.
                openAssetSearch('chart');
              }}
              title="Ganti aset – cari dari 17 penyedia data terhubung, langsung di Chart"
              aria-label="Cari aset untuk chart"
              className="min-h-[40px] flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#0B0B0D] hover:bg-white/[0.07] active:bg-white/[0.1] border border-white/[0.1] transition-colors shrink-0"
            >
              <Search className="w-4 h-4 text-[#EAB354] shrink-0" />
              <span className="text-sm sm:text-base font-semibold text-[#F2F0EB] whitespace-nowrap">
                {symbol}
              </span>
              <span className="text-xs text-stone-400 whitespace-nowrap">
                {finInstrument
                  ? finInstrument.seriesKind === 'close' ? ' · Harian' : ' · Live'
                  : market === 'futures' ? 'Perp' : 'Spot'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleToggleCurrentWatchlist()}
              title={
                isCurrentInWatchlist
                  ? 'Hapus dari Aset Favorit'
                  : 'Simpan ke Aset Favorit'
              }
              aria-label="Toggle Favorit"
              className={`w-10 h-10 flex items-center justify-center rounded-xl border transition-colors shrink-0 ${
                isCurrentInWatchlist
                  ? 'bg-[#D99B38]/15 border-[#EAB354]/45 text-[#EAB354]'
                  : 'bg-[#0B0B0D] hover:bg-white/[0.07] border-white/[0.1] text-stone-400 hover:text-[#F5C970]'
              }`}
            >
              <Star
                className={`w-4 h-4 ${
                  isCurrentInWatchlist ? 'fill-[#EAB354] text-[#EAB354]' : ''
                }`}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                // favorit dikelola di Workspace Aset (tab Favorit).
                setAssetHomeView('favorites');
                navigateMainScreen('assets');
              }}
              title="Lihat semua aset favorit tersimpan di Workspace Aset"
              aria-label={`Lihat aset favorit (${favoriteTargets.length})`}
              className="min-h-[40px] hidden sm:flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#0B0B0D] hover:bg-white/[0.07] active:bg-white/[0.1] border border-white/[0.1] text-xs font-semibold text-stone-200 transition-colors shrink-0 whitespace-nowrap"
            >
              <Star className="w-3.5 h-3.5 fill-[#EAB354] text-[#EAB354] shrink-0" />
              <span className="hidden xl:inline">Favorit</span>
              <span className="font-mono text-[#F5C970] tabular-nums">
                ({favoriteTargets.length})
              </span>
            </button>
          </div>

          <div className="flex w-full sm:w-auto items-center justify-between sm:justify-start gap-2 min-w-0 overflow-hidden">
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span
                className={`font-mono text-sm sm:text-base font-semibold tabular-nums whitespace-nowrap truncate ${
                  isUp ? 'text-[#22C58B]' : 'text-[#E5484D]'
                }`}
              >
                {currentPrice > 0 ? formatPrice(currentPrice, pricePrecision) : '-'}
              </span>
              {activeTicker && (
                <span
                  className={`font-mono text-xs tabular-nums whitespace-nowrap shrink-0 ${
                    isUp ? 'text-[#22C58B]' : 'text-[#E5484D]'
                  }`}
                >
                  {isUp ? '+' : ''}
                  {activeTicker.priceChangePercent.toFixed(2)}%
                </span>
              )}
            </div>

            {activeTicker && (
              <div className="hidden 2xl:flex items-center gap-3 text-xs text-stone-400 border-l border-white/[0.08] pl-3 shrink-0">
                <div>
                  <span className="text-stone-500 mr-1">H</span>
                  <span className="font-mono text-stone-200">
                    {formatPrice(activeTicker.highPrice, pricePrecision)}
                  </span>
                </div>
                <div>
                  <span className="text-stone-500 mr-1">L</span>
                  <span className="font-mono text-stone-200">
                    {formatPrice(activeTicker.lowPrice, pricePrecision)}
                  </span>
                </div>
                <div>
                  <span className="text-stone-500 mr-1">Vol</span>
                  <span className="font-mono text-stone-200">
                    {activeTicker.quoteVolume > 0
                      ? formatCompactVolume(activeTicker.quoteVolume)
                      : activeTicker.volume > 0
                      ? formatCompactVolume(activeTicker.volume)
                      : '-'}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Zone 2 & Zone 3: Stream & Icon-Only Action Controls (jam dihapus current release) */}
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-1.5 sm:gap-2 w-full sm:w-auto shrink-0">
          <div className="flex items-center justify-between sm:justify-start gap-1.5 w-full sm:w-auto shrink-0">
            <div
              data-stream-pill
              className="inline-flex items-center gap-1.5 px-2.5 h-10 rounded-xl bg-[#0B0B0D] border border-white/[0.1] text-xs text-stone-300 shrink-0"
              title={`Data Stream: ${streamStatus}`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  streamStatus === 'live'
                    ? 'bg-[#22C58B]'
                    : streamStatus === 'reconnecting' || streamStatus === 'connecting'
                    ? 'bg-[#EAB354] animate-pulse'
                    : 'bg-[#E5484D]'
                }`}
              />
              <span className="whitespace-nowrap">
                {streamStatus === 'live' ? 'Live' : 'Syncing'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-6 sm:flex items-center gap-1.5 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={() => {
                setEditingIndicatorId(null);
                setIsIndicatorsOpen(true);
              }}
              title={`Indikator (${activeIndicators.length})`}
              aria-label={`Indikator (${activeIndicators.length})`}
              className="pm-btn-labeled h-10 sm:w-10 flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-b from-[#F5C970] to-[#D99B38] hover:brightness-105 active:brightness-95 text-[#0B0B0D] shadow-[0_4px_14px_rgba(217,155,56,0.28),inset_0_1px_0_rgba(255,255,255,0.35)] transition-all"
            >
              <Layers className="w-4 h-4 shrink-0" />
              <span className="pm-btn-label hidden" aria-hidden="true">Indikator</span>
            </button>

            <button
              type="button"
              onClick={() => setIsCandleColorOpen(true)}
              title="Warna Candle"
              aria-label="Warna Candle"
              className="pm-btn-labeled h-10 sm:w-10 flex items-center justify-center gap-1.5 rounded-xl bg-[#0B0B0D] hover:bg-white/[0.08] active:bg-white/[0.12] border border-white/[0.1] transition-colors"
            >
              <span className="flex items-center gap-0.5 shrink-0" aria-hidden="true">
                <span
                  className="w-2.5 h-3.5 rounded-[2px]"
                  style={{ backgroundColor: candleColors.upColor }}
                />
                <span
                  className="w-2.5 h-3.5 rounded-[2px]"
                  style={{ backgroundColor: candleColors.downColor }}
                />
              </span>
              <span className="pm-btn-label hidden" aria-hidden="true">Warna Candle</span>
            </button>

            <button
              type="button"
              onClick={() => navigateMainScreen('trade')}
              title={`Trade${openPaperOrdersCount > 0 ? ` (${openPaperOrdersCount} posisi aktif)` : ''}`}
              aria-label={`Trade${openPaperOrdersCount > 0 ? ` (${openPaperOrdersCount} posisi aktif)` : ''}`}
              className={`h-10 sm:w-10 flex items-center justify-center rounded-xl border transition-colors ${
                openPaperOrdersCount > 0
                  ? 'bg-[#22C58B]/15 hover:bg-[#22C58B]/25 border-[#22C58B]/40 text-[#22C58B]'
                  : 'bg-[#0B0B0D] hover:bg-white/[0.08] active:bg-white/[0.12] border-white/[0.1] text-[#F2F0EB]'
              }`}
            >
              <Wallet className="w-4 h-4 text-[#EAB354] shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setCrosshairEnabled((enabled) => !enabled)}
              title={crosshairEnabled ? 'Matikan Crosshair' : 'Aktifkan Crosshair'}
              aria-label={crosshairEnabled ? 'Matikan Crosshair' : 'Aktifkan Crosshair'}
              aria-pressed={crosshairEnabled}
              data-crosshair-toggle
              className={`h-10 sm:w-10 flex items-center justify-center rounded-xl border transition-colors ${
                crosshairEnabled
                  ? 'bg-[#D99B38]/18 border-[#EAB354]/50 text-[#F5C970] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                  : 'bg-[#0B0B0D] hover:bg-white/[0.08] active:bg-white/[0.12] border-white/[0.1] text-stone-400'
              }`}
            >
              <Crosshair className={`w-4 h-4 shrink-0 ${crosshairEnabled ? 'text-[#F5C970]' : 'text-stone-400'}`} />
              <span className="sr-only">Crosshair {crosshairEnabled ? 'aktif' : 'nonaktif'}</span>
            </button>

            <button
              type="button"
              onClick={handleResetChartDefault}
              title="Auto Fit · epaskan 50 candle terbaru (pas kiri-kanan-atas-bawah)"
              aria-label="Auto Fit Chart"
              className="h-10 sm:w-10 flex items-center justify-center rounded-xl bg-[#0B0B0D] hover:bg-white/[0.08] active:bg-white/[0.12] border border-white/[0.1] text-[#F2F0EB] transition-colors"
            >
              <Maximize2 className="w-4 h-4 text-[#EAB354] shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setIsAccountOpen(true)}
              title={
                user
                  ? `${user.displayName || user.email} · Lokal ${syncStatus}`
                  : 'Akun Lokal & Database Perangkat'
              }
              aria-label={user ? `Akun ${user.displayName || user.email}` : 'Akun'}
              className="h-10 sm:w-10 flex items-center justify-center rounded-xl bg-[#0B0B0D] hover:bg-white/[0.07] active:bg-white/[0.1] border border-white/[0.1] text-[#F2F0EB] transition-colors"
            >
              {user ? (
                (() => {
                  const safePhoto = getSafePhotoUrl(user.photoURL);
                  return safePhoto ? (
                    <img
                      src={safePhoto}
                      alt={user.displayName || 'Akun'}
                      className="w-5 h-5 rounded-full object-cover shrink-0"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span className="w-5 h-5 rounded-full bg-[#D99B38]/25 text-[#F5C970] text-xs font-bold flex items-center justify-center shrink-0">
                      {(user.displayName || user.email || 'T')[0].toUpperCase()}
                    </span>
                  );
                })()
              ) : (
                <UserIcon className="w-4 h-4 text-[#EAB354] shrink-0" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="pm-main-content flex-1 min-h-0 w-full overflow-hidden relative p-1.5 sm:p-2">
        <div className="relative w-full h-full overflow-hidden rounded-lg sm:rounded-xl">
          {/* The chart remains a single full-width Lightweight Charts instance.
              Its lower indicator panes therefore retain full-width rendering and
              native time-scale / zoom synchronization. */}
          <div className="absolute inset-0 min-w-0 min-h-0 overflow-hidden rounded-lg sm:rounded-xl border border-white/[0.08] bg-[#0F0F12]">
            <ErrorBoundary scopeLabel="chart">
              <TerminalChart
                ref={chartHandleRef}
                symbol={symbol}
                market={market}
                timeframe={timeframe}
                supportedTimeframes={supportedTimeframes}
                candles={candles}
                candlesContextKey={candlesContextKey}
                ohlcvLabel={finInstrument
                  ? `OHLCVs${finInstrument.seriesKind === 'close' ? ' · referensi harian' : ''}`
                  : undefined}
                pricePrecision={pricePrecision}
                tickSize={tickSize}
                loading={loading}
                error={error}
                activeIndicators={activeIndicators}
                crosshairEnabled={crosshairEnabled}
                candleColors={candleColors}
                openOrders={openPaperOrders}
                currentPrice={currentPrice}
                onSelectTimeframe={handleSelectTimeframe}
                onPrefetchTimeframe={handlePrefetchTimeframe}
                onLoadMoreHistory={handleLoadMoreHistory}
                onRetry={handleRetryChart}
              />
            </ErrorBoundary>
          </div>
        </div>
      </main>
      </>)}

      {activeScreen === 'assets' && (
        <AssetHomeScreen
          favorites={favoriteTargets}
          onToggleFavorite={handleToggleFavoriteAsset}
          onSelectAsset={(asset) => { handleSelectAsset(asset); navigateMainScreen('chart'); }}
          onOpenSearch={() => openAssetSearch('assets')}
          initialView={assetHomeView}
        />
      )}

      {activeScreen === 'account' && (
        <AccountOverviewScreen
          user={user}
          authLoading={authLoading}
          localDbStatus={localDbRuntimeStatus.configured === true ? 'ready' : 'unavailable'}
          balance={paperBalance}
          initialBalance={paperInitialBalance}
          orders={paperOrders}
          livePrices={paperLivePrices}
          currentSymbol={symbol}
          currentMarket={market}
          currentPrice={currentPrice}
          onManageAccount={() => setIsAccountOpen(true)}
          onUpdateBalance={handleUpdatePaperBalance}
        />
      )}

      </div>

      {isQuickActionsOpen && (
        <QuickActionsPanel
          onClose={() => setIsQuickActionsOpen(false)}
          onNavigate={navigateMainScreen}
          onOpenCandleColors={() => setIsCandleColorOpen(true)}
          onResetChart={handleResetChartDefault}
          onOpenAccount={() => setIsAccountOpen(true)}
        />
      )}

      {isSearchOpen && (
        <AssetSearchModal
          isOpen={isSearchOpen}
          onClose={() => setIsSearchOpen(false)}
          currentSymbol={symbol}
          currentMarket={market}
          currentTimeframe={timeframe}
          searchMode={searchMode}
          favoriteAssets={favoriteTargets}
          onToggleFavorite={handleToggleFavoriteAsset}
          onSelectAsset={(asset) => { handleSelectAsset(asset); navigateMainScreen('chart'); }}
          onSelectFinInstrument={(inst) => { handleSelectFinInstrument(inst); navigateMainScreen('chart'); }}
        />
      )}

      {isIndicatorsOpen && (
        <IndicatorLibraryModal
          isOpen={isIndicatorsOpen}
          onClose={() => setIsIndicatorsOpen(false)}
          activeIndicators={activeIndicators}
          onAddIndicator={handleAddIndicator}
          onRemoveIndicator={handleRemoveIndicator}
          onToggleVisibility={handleToggleIndicatorVisibility}
          onUpdateParams={handleUpdateIndicatorParams}
          onFlushSave={flushIndicatorSyncNow}
          initialEditId={editingIndicatorId}
        />
      )}

      {isCandleColorOpen && (
        <CandleColorModal
          isOpen={isCandleColorOpen}
          onClose={() => setIsCandleColorOpen(false)}
          candleColors={candleColors}
          onChangeCandleColors={(next) => {
            const validColors = validateCandleColorsInput(next);
            if (!validColors.ok) return;
            userMutatedCandleColorsRef.current = true;
            setCandleColors(validColors.value);
          }}
          onResetDefault={() => {
            userMutatedCandleColorsRef.current = true;
            setCandleColors({ ...DEFAULT_CANDLE_COLORS });
          }}
        />
      )}

      {isAccountOpen && (
        <AuthAccountModal
          isOpen={isAccountOpen}
          onClose={() => setIsAccountOpen(false)}
          user={user}
          authLoading={authLoading}
          syncStatus={syncStatus}
          syncError={syncError}
          localNotice={localNotice}
          watchlist={effectiveWatchlist}
          currentSymbol={symbol}
          currentMarket={market}
          currentTimeframe={timeframe}
          onLocalSignIn={handleLocalSignIn}
          onSignOut={handleSignOut}
          onSelectWatchlistAsset={handleSelectWatchlistAsset}
          onRemoveWatchlistItem={handleRemoveWatchlistItem}
          onToggleCurrentWatchlist={handleToggleCurrentWatchlist}
        />
      )}

      {isTradeWorkspaceOpen && (finInstrument ? (
        /* trading simulasi hanya untuk aset pasar real-time – untuk aset
           sumber katalog tampilkan batasan yang jujur, bukan panel bisu. */
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4" role="dialog" aria-label="Batasan trading">
          <div className="pm-feature-screen-panel w-full max-w-md bg-[#121215] border border-white/[0.12] rounded-2xl p-5 text-sm text-stone-300 space-y-3">
            <p className="text-base font-semibold text-[#F5C970]">Trading simulasi tidak tersedia untuk aset ini</p>
            <p>
              Aset <span className="font-mono text-[#F2F0EB]">{finInstrument.symbol}</span> adalah data{' '}
              {finInstrument.seriesKind === 'close' ? 'referensi harian' : 'non real-time'} – tanpa order book
              live, sehingga simulasi order tidak bisa dijalankan adil.
            </p>
            <p className="text-stone-400">Pilih aset pasar utama untuk trading simulasi, atau nikmati chart + indikator aset ini.</p>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                className="flex-1 min-h-[38px] rounded-xl bg-[#EAB354] text-[#0B0B0D] font-semibold hover:brightness-105 transition-all"
                onClick={() => { setFinInstrument(null); }}
              >
                Kembali ke Binance
              </button>
              <button
                type="button"
                className="flex-1 min-h-[38px] rounded-xl bg-white/[0.06] text-stone-200 hover:bg-white/[0.1] transition-colors"
                onClick={() => navigateMainScreen('chart')}
              >
                Ke Chart
              </button>
            </div>
          </div>
        </div>
      ) : (
        <PaperTradingModal
          isOpen={isTradeWorkspaceOpen}
          fullScreen
          initialTab={activeScreen === 'history' ? 'history' : 'running'}
          workspaceMode={activeScreen === 'history' ? 'history' : 'trade'}
          onClose={() => navigateMainScreen('chart')}
          symbol={symbol}
          market={market}
          currentPrice={currentPrice}
          pricePrecision={pricePrecision}
          balance={paperBalance}
          initialBalance={paperInitialBalance}
          orders={paperOrders}
          livePrices={paperLivePrices}
          onUpdateBalance={handleUpdatePaperBalance}
          onOpenOrder={handleOpenPaperOrder}
          onCloseOrder={handleClosePaperOrder}
          onCloseAllOrders={handleCloseAllPaperOrders}
          onUpdateOrderTargets={handleUpdatePaperOrderTargets}
          onUpdateAssetOrderTargets={handleUpdateAssetPaperOrderTargets}
          onSelectChartAsset={handleSelectWatchlistAsset}
        />
      ))}

      {screenTransition ? (
        <div
          className={`pm-screen-transition${screenTransition.phase === 'out' ? ' is-leaving' : ''}`}
          role="status"
          aria-live="polite"
          aria-label={`Membuka ${screenTransition.label}`}
        >
          <div className="pm-screen-transition-ring" aria-hidden="true" />
          <span className="pm-screen-transition-label">{screenTransition.label}</span>
          <div className="pm-screen-transition-bar" aria-hidden="true" />
        </div>
      ) : null}
    </div>
  );
}

/*
 * Quick actions panel – terminal settings & tools with a boot veil.
 */
function QuickActionsPanel({ onClose, onNavigate, onOpenCandleColors, onResetChart, onOpenAccount }: {
  onClose: () => void;
  onNavigate: (screen: MainScreen) => void;
  onOpenCandleColors: () => void;
  onResetChart: () => void;
  onOpenAccount: () => void;
}) {
  const booting = usePanelBoot(380);
  return (
    <div className="pm-feature-screen-shell pm-quick-workspace-shell" role="dialog" aria-modal="true" aria-label="Aksi cepat">
      <section className="pm-feature-screen-panel pm-quick-workspace-panel">
        <PanelLoadVeil show={booting} label="Menyiapkan alat" />
        <header className="pm-quick-header">
          <div><strong>Aksi cepat</strong><small>Pengaturan dan alat terminal</small></div>
          <button type="button" className="pm-icon-button" data-sound="close" onClick={onClose} aria-label="Tutup menu"><X size={18} /></button>
        </header>
        <div className="pm-quick-page-content">
          <div className="pm-quick-grid">
            <button type="button" data-sound="nav" onClick={() => { onClose(); onNavigate('trade'); }}>
              <Wallet size={20} /><span>Trade</span><small>Eksekusi dan order terbuka</small>
            </button>
            <button type="button" onClick={() => { onClose(); onOpenCandleColors(); }}>
              <Palette size={20} /><span>Warna candle</span><small>Warna naik/turun</small>
            </button>
            <button type="button" onClick={() => { onClose(); onResetChart(); }}>
              <RotateCcw size={20} /><span>Reset chart</span><small>Skala dan posisi</small>
            </button>
            <button type="button" onClick={() => { onClose(); onOpenAccount(); }}>
              <UserIcon size={20} /><span>Akun</span><small>Profil & favorit</small>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
