import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart2, Database, Plus, RefreshCw, Search, Star, TrendingUp, X } from 'lucide-react';
import { PanelLoadVeil, usePanelBoot } from './PanelLoadVeil';
import {
  ASSET_CATEGORIES,
  classifyAssetCategory,
  computeMarketVolumeBreakdown,
  getAssetUsdVolume,
  type AssetCategoryId,
} from '../services/assetCategories';
import {
  fetchAllBinanceSymbols,
  formatCompactVolume,
  formatPrice,
  getCachedSymbolsSync,
  prefetchKlines,
  subscribeAllMarketTickers,
  type MarketTickerPatch,
} from '../services/binanceApi';
import type { MarketType, SymbolAsset, Timeframe, VolumeType } from '../types/market';
import { validateSearchQuery, validateSymbolAsset } from '../validation/index';
import {
  FIN_SOURCES,
  FIN_SOURCE_BY_ID,
  buildCustomFinInstrument,
  fetchLiveCatalog,
  searchFinInstruments,
  type FinInstrument,
  type FinSourceId,
} from '../services/financialSources';

export type SearchScopeTab = 'favorites' | 'all' | 'spot' | 'futures';
export type SearchProviderFilter = 'binance' | 'all_fin' | FinSourceId;
/** 'assets' = mode lengkap di Workspace Aset; 'chart' = mode ringkas di Chart. */
export type SearchMode = 'assets' | 'chart';

interface AssetSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentSymbol: string;
  currentMarket: MarketType;
  currentTimeframe: Timeframe;
  initialScope?: SearchScopeTab;
  initialProvider?: SearchProviderFilter;
  /** mode pencarian (lengkap) atau Chart (ringkas); keduanya default Top 20 Volume. */
  searchMode?: SearchMode;
  favoriteAssets: ReadonlyArray<{ symbol: string; market: MarketType }>;
  onToggleFavorite: (symbol: string, market: MarketType) => void | Promise<void>;
  onSelectAsset: (asset: SymbolAsset) => void;
  onSelectFinInstrument?: (inst: FinInstrument) => void;
}

const CHARTABLE_FIN_SOURCES = FIN_SOURCES.filter((s) => s.chartable);

const VOLUME_LABEL: Record<VolumeType, string> = {
  base_trade: 'Vol: Trade',
  quote_trade: 'Vol: Quote',
  tick_count: 'Vol: Tick',
  none: 'Tanpa Vol',
};

const MAIN_QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB'] as const;
const MAIN_QUOTE_SET = new Set<string>(MAIN_QUOTES);
const QUOTE_FILTERS = ['ALL', ...MAIN_QUOTES, 'OTHER'] as const;
type QuoteFilter = (typeof QUOTE_FILTERS)[number];

const TOP_DEFAULT_COUNT = 20;
const USD_QUOTES = new Set(['USDT', 'USDC', 'FDUSD', 'USD', 'BUSD', 'TUSD', 'USDP', 'DAI', 'USD1']);

function inferQuoteAndBase(symbol: string): { baseAsset: string; quoteAsset: string } {
  const upper = symbol.trim().toUpperCase();
  for (const q of ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY']) {
    if (upper.endsWith(q) && upper.length > q.length) {
      return { baseAsset: upper.slice(0, upper.length - q.length), quoteAsset: q };
    }
  }
  return { baseAsset: upper, quoteAsset: 'USDT' };
}

function estimateUsdQuoteVolume(
  quoteAsset: string,
  rawQuoteVol: number,
  catalog: Map<string, SymbolAsset>
): number {
  if (!Number.isFinite(rawQuoteVol) || rawQuoteVol <= 0) return 0;
  if (USD_QUOTES.has(quoteAsset)) return rawQuoteVol;

  const directUsdt =
    catalog.get(`${quoteAsset}USDT_spot`) ?? catalog.get(`${quoteAsset}USDT_futures`);
  if (directUsdt && directUsdt.lastPrice > 0) {
    return rawQuoteVol * directUsdt.lastPrice;
  }

  const inverseUsdt =
    catalog.get(`USDT${quoteAsset}_spot`) ?? catalog.get(`USDT${quoteAsset}_futures`);
  if (inverseUsdt && inverseUsdt.lastPrice > 0) {
    return rawQuoteVol / inverseUsdt.lastPrice;
  }

  const directBtc =
    catalog.get(`${quoteAsset}BTC_spot`) ?? catalog.get(`${quoteAsset}BTC_futures`);
  const btcUsdt = catalog.get('BTCUSDT_spot') ?? catalog.get('BTCUSDT_futures');
  if (directBtc && btcUsdt && directBtc.lastPrice > 0 && btcUsdt.lastPrice > 0) {
    return rawQuoteVol * directBtc.lastPrice * btcUsdt.lastPrice;
  }
  return 0;
}

function inferPrecisionFromPrice(price: number): { pricePrecision: number; tickSize: number } {
  if (!Number.isFinite(price) || price <= 0) return { pricePrecision: 2, tickSize: 0.01 };
  if (price >= 1000) return { pricePrecision: 2, tickSize: 0.01 };
  if (price >= 10) return { pricePrecision: 3, tickSize: 0.001 };
  if (price >= 1) return { pricePrecision: 4, tickSize: 0.0001 };
  if (price >= 0.05) return { pricePrecision: 5, tickSize: 0.00001 };
  return { pricePrecision: 6, tickSize: 0.000001 };
}

interface TickFlash {
  dir: 'up' | 'down';
  until: number;
}

interface IndexedAsset {
  asset: SymbolAsset;
  symbolUpper: string;
  baseUpper: string;
  quoteUpper: string;
  category: Exclude<AssetCategoryId, 'ALL'>;
}

export const AssetSearchModal: React.FC<AssetSearchModalProps> = ({
  isOpen,
  onClose,
  currentSymbol,
  currentMarket,
  currentTimeframe,
  initialScope = 'all',
  initialProvider = 'binance',
  searchMode = 'assets',
  favoriteAssets,
  onToggleFavorite,
  onSelectAsset,
  onSelectFinInstrument,
}) => {
  const isChartMode = searchMode === 'chart';
  const [providerFilter, setProviderFilter] = useState<SearchProviderFilter>(initialProvider);
  const [scope, setScope] = useState<SearchScopeTab>(initialScope);
  const [quoteFilter, setQuoteFilter] = useState<QuoteFilter>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<AssetCategoryId>('ALL');
  const [query, setQuery] = useState('');
  const [customSymbolInput, setCustomSymbolInput] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const [finItems, setFinItems] = useState<FinInstrument[]>([]);
  const [finLoading, setFinLoading] = useState(false);
  const [finLive, setFinLive] = useState(false);
  const [finError, setFinError] = useState<string | null>(null);
  const [showVolumePanel, setShowVolumePanel] = useState(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 640px) and (min-height: 600px)').matches
  );

  const [assets, setAssets] = useState<SymbolAsset[]>(() => getCachedSymbolsSync('all'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [tickNow, setTickNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  const catalogMapRef = useRef<Map<string, SymbolAsset>>(new Map());
  const prevPriceRef = useRef<Map<string, number>>(new Map());
  const flashMapRef = useRef<Map<string, TickFlash>>(new Map());

  if (catalogMapRef.current.size === 0 && assets.length > 0) {
    for (let i = 0; i < assets.length; i++) {
      const a = assets[i];
      const key = `${a.symbol}_${a.market}`;
      catalogMapRef.current.set(key, a);
      prevPriceRef.current.set(key, a.lastPrice);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    setProviderFilter(initialProvider);
    setScope(isChartMode ? 'all' : initialScope);
    setQuery('');
    setCustomSymbolInput('');
    setCustomError(null);
    setSelectedIndex(0);
    setError(null);
    if (window.matchMedia('(pointer: fine)').matches) {
      setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 20);
    }
  }, [isOpen, initialScope, initialProvider, isChartMode]);

  const loadFinProviderCatalog = useCallback(async (sourceId: FinSourceId, force = false) => {
    setFinLoading(true);
    setFinError(null);
    try {
      const res = await fetchLiveCatalog(sourceId, { force });
      setFinItems(res.items);
      setFinLive(res.live);
      setFinError(res.error ?? null);
    } catch (err) {
      setFinItems(searchFinInstruments('', 200, sourceId));
      setFinLive(false);
      setFinError(err instanceof Error ? err.message : 'Gagal memuat katalog live');
    } finally {
      setFinLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || providerFilter === 'binance') return;
    if (providerFilter === 'all_fin') {
      setFinLoading(false);
      setFinLive(false);
      setFinError(null);
      setFinItems(searchFinInstruments('', 250));
      return;
    }
    void loadFinProviderCatalog(providerFilter, false);
  }, [isOpen, providerFilter, loadFinProviderCatalog]);

  const handleOpenCustomSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    if (providerFilter === 'binance' || providerFilter === 'all_fin') return;
    const inst = buildCustomFinInstrument(providerFilter, customSymbolInput);
    if (!inst) {
      const meta = FIN_SOURCE_BY_ID[providerFilter];
      setCustomError(`Format simbol tidak valid. Contoh: ${meta?.symbolHint ?? 'BTCUSDT'}`);
      return;
    }
    setCustomError(null);
    onSelectFinInstrument?.(inst);
    onClose();
  };

  useEffect(() => {
    if (!isOpen || providerFilter !== 'binance') return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const cached = getCachedSymbolsSync('all');
    if (cached.length > 0) {
      for (let i = 0; i < cached.length; i++) {
        const item = cached[i];
        const key = `${item.symbol}_${item.market}`;
        catalogMapRef.current.set(key, item);
        prevPriceRef.current.set(key, item.lastPrice);
      }
      setAssets(Array.from(catalogMapRef.current.values()));
      setLoading(false);
    } else if (catalogMapRef.current.size === 0) {
      setLoading(true);
    }
    setError(null);

    const syncFullCatalog = async (forceRefresh: boolean) => {
      try {
        const list = await fetchAllBinanceSymbols(forceRefresh);
        if (cancelled) return;
        if (list.length > 0) {
          const now = Date.now();
          const map = catalogMapRef.current;
          for (let i = 0; i < list.length; i++) {
            const item = list[i];
            const key = `${item.symbol}_${item.market}`;
            const prev = map.get(key);
            if (prev && prev.lastPrice > 0 && prev.lastPrice !== item.lastPrice) {
              flashMapRef.current.set(key, {
                dir: item.lastPrice > prev.lastPrice ? 'up' : 'down',
                until: now + 700,
              });
            }
            map.set(key, item);
            prevPriceRef.current.set(key, item.lastPrice);
          }
          setTickNow(now);
          setAssets(Array.from(map.values()));
          setError(null);
          setLoading(false);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        if (catalogMapRef.current.size === 0) {
          setError(err instanceof Error ? err.message : 'Gagal memuat daftar pasangan aset');
          retryTimer = setTimeout(() => {
            if (!cancelled) void syncFullCatalog(true);
          }, 3000);
        }
        setLoading(false);
      }
    };

    // Always force fresh live sync when opened, then auto-refresh periodically
    void syncFullCatalog(true);
    const catalogInterval = setInterval(() => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void syncFullCatalog(true);
    }, 30_000);

    const handleResumeSync = () => {
      if (cancelled) return;
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void syncFullCatalog(true);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResumeSync);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleResumeSync);
    }

    const unsubscribeStream = subscribeAllMarketTickers((patches: MarketTickerPatch[]) => {
      if (cancelled || patches.length === 0) return;
      const now = Date.now();
      const map = catalogMapRef.current;
      let mutated = false;

      for (let i = 0; i < patches.length; i++) {
        const p = patches[i];
        const key = `${p.symbol}_${p.market}`;
        const existing = map.get(key);
        const inferred = existing
          ? { baseAsset: existing.baseAsset, quoteAsset: existing.quoteAsset }
          : inferQuoteAndBase(p.symbol);
        const meta = existing
          ? { pricePrecision: existing.pricePrecision, tickSize: existing.tickSize }
          : inferPrecisionFromPrice(p.lastPrice);

        const prevPx = existing?.lastPrice ?? prevPriceRef.current.get(key) ?? p.lastPrice;
        if (p.lastPrice !== prevPx && prevPx > 0) {
          flashMapRef.current.set(key, {
            dir: p.lastPrice > prevPx ? 'up' : 'down',
            until: now + 700,
          });
        }
        prevPriceRef.current.set(key, p.lastPrice);

        const quoteVolUsd = estimateUsdQuoteVolume(inferred.quoteAsset, p.quoteVolume, map);

        map.set(key, {
          symbol: p.symbol,
          baseAsset: inferred.baseAsset,
          quoteAsset: inferred.quoteAsset,
          market: p.market,
          pricePrecision: meta.pricePrecision,
          tickSize: meta.tickSize,
          lastPrice: p.lastPrice,
          priceChangePercent: p.priceChangePercent,
          highPrice: p.highPrice,
          lowPrice: p.lowPrice,
          quoteVolume: p.quoteVolume,
          quoteVolumeUsd: quoteVolUsd > 0 ? quoteVolUsd : existing?.quoteVolumeUsd,
          volume: p.volume,
        });
        mutated = true;
      }

      if (mutated) {
        for (const [k, f] of flashMapRef.current) {
          if (f.until < now) flashMapRef.current.delete(k);
        }
        setTickNow(now);
        setAssets(Array.from(map.values()));
        setError(null);
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(catalogInterval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResumeSync);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleResumeSync);
      }
      unsubscribeStream();
    };
  }, [isOpen, providerFilter]);

  const favoriteKeySet = useMemo(() => {
    const s = new Set<string>();
    for (const f of favoriteAssets) {
      s.add(`${f.symbol.trim().toUpperCase()}_${f.market}`);
    }
    return s;
  }, [favoriteAssets]);

  const resolvedFavoriteAssets = useMemo<SymbolAsset[]>(() => {
    if (favoriteAssets.length === 0) return [];
    const byKey = new Map<string, SymbolAsset>();
    for (const a of assets) {
      byKey.set(`${a.symbol.trim().toUpperCase()}_${a.market}`, a);
    }
    return favoriteAssets.map((fav) => {
      const normSym = fav.symbol.trim().toUpperCase();
      const key = `${normSym}_${fav.market}`;
      const hit = byKey.get(key);
      if (hit) return hit;
      const inferred = inferQuoteAndBase(normSym);
      return {
        symbol: normSym,
        baseAsset: inferred.baseAsset,
        quoteAsset: inferred.quoteAsset,
        market: fav.market,
        pricePrecision: 2,
        tickSize: 0.01,
        lastPrice: 0,
        priceChangePercent: 0,
        highPrice: 0,
        lowPrice: 0,
        quoteVolume: 0,
        quoteVolumeUsd: 0,
        volume: 0,
      };
    });
  }, [favoriteAssets, assets]);

  const activeCatalog = useMemo(() => {
    if (scope === 'favorites') return resolvedFavoriteAssets;
    if (scope === 'spot') return assets.filter((a) => a.market === 'spot');
    if (scope === 'futures') return assets.filter((a) => a.market === 'futures');
    return assets;
  }, [scope, assets, resolvedFavoriteAssets]);

  const indexedAssets: IndexedAsset[] = useMemo(
    () =>
      activeCatalog.map((asset) => ({
        asset,
        symbolUpper: asset.symbol.toUpperCase(),
        baseUpper: asset.baseAsset.toUpperCase(),
        quoteUpper: asset.quoteAsset.toUpperCase(),
        category: classifyAssetCategory(asset.baseAsset),
      })),
    [activeCatalog]
  );

  const volumeBreakdown = useMemo(
    () => computeMarketVolumeBreakdown(activeCatalog, 'all'),
    [activeCatalog]
  );

  const queryValidation = useMemo(() => validateSearchQuery(query), [query]);
  const hasQuery = query.trim().length > 0;

  const displayedResults = useMemo(() => {
    if (!queryValidation.ok) return [];
    const normQ = queryValidation.value.trim().toUpperCase().replace(/[/\-\s]/g, '');

    const matchesFilters = (item: IndexedAsset): boolean => {
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (quoteFilter === 'OTHER') {
        if (MAIN_QUOTE_SET.has(item.quoteUpper)) return false;
      } else if (quoteFilter !== 'ALL' && item.quoteUpper !== quoteFilter) {
        return false;
      }
      return true;
    };

    const byVolumeDesc = (a: SymbolAsset, b: SymbolAsset): number => {
      const volDiff = getAssetUsdVolume(b) - getAssetUsdVolume(a);
      if (volDiff !== 0) return volDiff;
      if (b.quoteVolume !== a.quoteVolume) return b.quoteVolume - a.quoteVolume;
      return a.symbol.localeCompare(b.symbol);
    };

    if (!normQ) {
      // tanpa query – Top 20 aset berdasarkan volume, di KEDUA mode
      // (Aset dan Chart). Daftar bergulir di dalam kontainer hasil.
      const matching: SymbolAsset[] = [];
      for (let i = 0; i < indexedAssets.length; i++) {
        const item = indexedAssets[i];
        if (!matchesFilters(item)) continue;
        matching.push(item.asset);
      }
      matching.sort(byVolumeDesc);
      const limit =
        scope === 'favorites'
          ? Math.max(TOP_DEFAULT_COUNT, matching.length)
          : TOP_DEFAULT_COUNT;
      return matching.slice(0, limit).map((asset) => ({ asset, tier: 1 }));
    }

    const exactMatches: SymbolAsset[] = [];
    const prefixMatches: SymbolAsset[] = [];
    const partialMatches: SymbolAsset[] = [];

    for (let i = 0; i < indexedAssets.length; i++) {
      const item = indexedAssets[i];
      if (!matchesFilters(item)) continue;

      if (item.symbolUpper === normQ || item.baseUpper === normQ) {
        exactMatches.push(item.asset);
      } else if (item.symbolUpper.startsWith(normQ) || item.baseUpper.startsWith(normQ)) {
        prefixMatches.push(item.asset);
      } else if (
        item.symbolUpper.includes(normQ) ||
        item.baseUpper.includes(normQ) ||
        item.quoteUpper.includes(normQ)
      ) {
        partialMatches.push(item.asset);
      }
    }

    exactMatches.sort(byVolumeDesc);
    prefixMatches.sort(byVolumeDesc);
    partialMatches.sort(byVolumeDesc);

    // SEMUA aset relevan untuk query (mis. "btc" -> BTCUSDT Spot,
    // BTCUSDT Futures, BTCFDUSD, BTCUSDC, ETHBTC, XRPBTC, ...) – cap 600.
    return [
      ...exactMatches.map((asset) => ({ asset, tier: 0 })),
      ...prefixMatches.map((asset) => ({ asset, tier: 1 })),
      ...partialMatches.map((asset) => ({ asset, tier: 2 })),
    ].slice(0, 600);
  }, [indexedAssets, scope, quoteFilter, categoryFilter, queryValidation, query]);

  /** satu katalog pasangan – satu daftar bergulir. */
  const combinedRows = useMemo<SymbolAsset[]>(
    () => displayedResults.map(({ asset }) => asset),
    [displayedResults]
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, scope, quoteFilter, categoryFilter]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          Math.min(Math.max(0, combinedRows.length - 1), prev + 1)
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'Enter' && combinedRows[selectedIndex]) {
        e.preventDefault();
        const chosen = combinedRows[selectedIndex];
        if (chosen.lastPrice <= 0) {
          onSelectAsset({
            ...chosen,
            lastPrice: Math.max(0.01, chosen.lastPrice),
          });
          onClose();
          return;
        }
        const assetRes = validateSymbolAsset(chosen);
        if (!assetRes.ok) {
          setError(assetRes.error);
          return;
        }
        onSelectAsset(assetRes.value);
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, combinedRows, selectedIndex, onSelectAsset, onClose]);

  if (!isOpen) return null;

  const scopeTabs: ReadonlyArray<{ id: SearchScopeTab; label: string }> = [
    { id: 'favorites', label: `Favorit (${favoriteAssets.length})` },
    { id: 'all', label: 'Semua Pasar' },
    { id: 'spot', label: 'Spot Market' },
    { id: 'futures', label: 'Futures Perp' },
  ];

  const panelBooting = usePanelBoot(460);
  return (
    <div
      className="pm-feature-screen-shell pm-asset-search-shell fixed inset-0 z-50 flex items-start justify-center bg-[#0B0B0D]/80 pt-3 sm:pt-8 px-2 sm:px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Tinggi panel memakai persentase shell (bukan dvh) supaya benar di
          semua device-scale – kontainer fixed inset-0 = viewport virtual. */}
      <div className="pm-feature-screen-panel pm-asset-search-panel animate-modal-in w-full max-w-4xl bg-[#121215] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col h-[92%]">
        {/* Boot animation while the panel content hydrates */}
        <PanelLoadVeil show={panelBooting} label="Memuat pencarian aset" />
        {/* Search Input Header (16px font prevents mobile/tablet auto-zoom) */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center gap-2.5 shrink-0">
          <Search className="w-4 h-4 text-[#EAB354] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              isChartMode
                ? 'Cari aset (BTC, SOL, XAU…) – default Top 20 Volume'
                : 'Cari pasangan aset (BTC, SOL, PEPE, XAU…)'
            }
            className="w-full bg-transparent text-base text-[#F2F0EB] placeholder:text-stone-500 focus:outline-none"
          />
          {hasQuery && (
            <button
              type="button"
              onClick={() => setQuery('')}
              title="Hapus pencarian"
              className="min-h-[38px] px-3 py-1.5 text-xs sm:text-sm font-medium rounded-lg bg-white/[0.06] text-stone-200 hover:bg-white/[0.12] transition-colors shrink-0"
            >
              Reset
            </button>
          )}
          {!isChartMode && providerFilter === 'binance' && (
            <button
              type="button"
              onClick={() => setShowVolumePanel((v) => !v)}
              title="Tampilkan atau sembunyikan ringkasan volume per jenis aset"
              className={`min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0 ${
                showVolumePanel
                  ? 'bg-[#D99B38]/15 border-[#EAB354]/35 text-[#F5C970]'
                  : 'bg-[#0B0B0D] border-white/[0.08] text-stone-400 hover:text-stone-200'
              }`}
            >
              <BarChart2 className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline whitespace-nowrap">Volume Jenis</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pencarian aset"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-stone-400 hover:text-[#F2F0EB] hover:bg-white/[0.08] transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Provider Selector Bar — Binance + Semua 21 API Publik Tanpa Key */}
        <div className="px-3 sm:px-4 py-2 border-b border-white/[0.06] bg-[#0B0B0D]/90 flex items-center gap-1.5 overflow-x-auto pm-no-scrollbar shrink-0">
          <button
            type="button"
            onClick={() => setProviderFilter('binance')}
            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap border transition-colors shrink-0 ${
              providerFilter === 'binance'
                ? 'bg-[#D99B38]/20 border-[#EAB354]/50 text-[#F5C970]'
                : 'bg-[#121215] border-white/[0.07] text-stone-300 hover:text-[#F2F0EB] hover:bg-white/[0.06]'
            }`}
          >
            Binance Live
          </button>
          <button
            type="button"
            onClick={() => setProviderFilter('all_fin')}
            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap border transition-colors shrink-0 ${
              providerFilter === 'all_fin'
                ? 'bg-[#D99B38]/20 border-[#EAB354]/50 text-[#F5C970]'
                : 'bg-[#121215] border-white/[0.07] text-stone-300 hover:text-[#F2F0EB] hover:bg-white/[0.06]'
            }`}
          >
            Semua 21 API
          </button>
          {CHARTABLE_FIN_SOURCES.map((src) => {
            const active = providerFilter === src.id;
            return (
              <button
                key={src.id}
                type="button"
                onClick={() => setProviderFilter(src.id)}
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors shrink-0 flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#D99B38]/20 border-[#EAB354]/50 text-[#F5C970]'
                    : 'bg-[#121215] border-white/[0.07] text-stone-400 hover:text-[#F2F0EB] hover:bg-white/[0.06]'
                }`}
                title={`${src.label} · ${src.accessLabel}`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: src.badge }}
                  aria-hidden="true"
                />
                <span>{src.label}</span>
              </button>
            );
          })}
        </div>

        {/* Non-Binance Multi-Provider View */}
        {providerFilter !== 'binance' ? (() => {
          const activeMeta = providerFilter !== 'all_fin' ? FIN_SOURCE_BY_ID[providerFilter] : null;
          const qLower = query.trim().toLowerCase();
          const filteredFin = (providerFilter === 'all_fin'
            ? searchFinInstruments(query, 300)
            : finItems.filter((item) => !qLower || item.searchLower.includes(qLower))
          );

          return (
            <div className="flex-1 min-h-0 flex flex-col">
              {/* Active Provider Metadata + Custom Symbol Input */}
              <div className="px-3 sm:px-4 py-2.5 border-b border-white/[0.06] bg-[#0F0F12] space-y-2 shrink-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold text-[#F2F0EB]">
                      {activeMeta ? activeMeta.label : 'Semua Penyedia Publik (Tanpa Key)'}
                    </span>
                    {activeMeta && (
                      <>
                        <span className="text-stone-600">·</span>
                        <span className="text-[#EAB354] font-medium">{activeMeta.accessLabel}</span>
                        <span className="text-stone-600">·</span>
                        <span className="font-mono text-stone-400">{VOLUME_LABEL[activeMeta.volumeType]}</span>
                        <span className="text-stone-600">·</span>
                        <span className="font-mono text-stone-400">{activeMeta.nativeTimeframes.length} TF native</span>
                      </>
                    )}
                  </div>
                  {activeMeta && activeMeta.hasLiveCatalog && (
                    <button
                      type="button"
                      onClick={() => void loadFinProviderCatalog(activeMeta.id, true)}
                      disabled={finLoading}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#0B0B0D] border border-white/[0.1] text-[11px] font-semibold text-stone-200 hover:bg-white/[0.07] flex items-center gap-1.5 shrink-0"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${finLoading ? 'animate-spin text-[#EAB354]' : ''}`} />
                      <span>{finLive ? 'Katalog Live' : 'Muat Ulang'}</span>
                    </button>
                  )}
                </div>

                {activeMeta && (
                  <p className="text-[11px] text-stone-400 leading-relaxed">
                    {activeMeta.caveat}
                  </p>
                )}

                {activeMeta && activeMeta.accessTier !== 'downloader' && (
                  <form onSubmit={handleOpenCustomSymbol} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={customSymbolInput}
                      onChange={(e) => {
                        setCustomSymbolInput(e.target.value);
                        if (customError) setCustomError(null);
                      }}
                      placeholder={`Input simbol kustom: ${activeMeta.symbolHint}`}
                      className="flex-1 min-w-0 min-h-[38px] px-3 rounded-lg bg-[#0B0B0D] border border-white/[0.1] text-sm text-[#F2F0EB] placeholder:text-stone-500 font-mono focus:outline-none focus:border-[#EAB354]/50"
                    />
                    <button
                      type="submit"
                      className="min-h-[38px] px-3.5 rounded-lg bg-[#EAB354] text-[#0B0B0D] text-xs font-bold hover:brightness-105 flex items-center gap-1.5 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Buka Simbol</span>
                    </button>
                  </form>
                )}

                {customError && (
                  <p className="text-[11px] text-[#E5484D]">{customError}</p>
                )}
                {finError && (
                  <p className="text-[11px] text-[#EAB354] flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 shrink-0" />
                    <span>{finError}</span>
                  </p>
                )}
              </div>

              {/* Provider Catalog List */}
              <div className="overflow-y-auto flex-1 divide-y divide-white/[0.04]">
                {finLoading && filteredFin.length === 0 ? (
                  <div className="p-4 space-y-2">
                    {Array.from({ length: 7 }).map((_, idx) => (
                      <div key={idx} className="h-12 rounded bg-white/[0.03] animate-pulse" />
                    ))}
                  </div>
                ) : filteredFin.length === 0 ? (
                  <div className="p-10 text-center text-sm text-stone-400">
                    Tidak ada instrumen yang cocok dengan &ldquo;{query}&rdquo;.
                    {activeMeta && activeMeta.accessTier !== 'downloader' && (
                      <span className="block mt-1.5 text-xs text-stone-500">
                        Gunakan kolom input simbol kustom di atas ({activeMeta.symbolHint}).
                      </span>
                    )}
                  </div>
                ) : (
                  filteredFin.map((inst) => {
                    const meta = FIN_SOURCE_BY_ID[inst.sourceId];
                    const isCurrent = currentSymbol === inst.symbol && Boolean(meta);
                    return (
                      <button
                        key={`${inst.sourceId}:${inst.native}`}
                        type="button"
                        onClick={() => {
                          onSelectFinInstrument?.(inst);
                          onClose();
                        }}
                        className={`w-full min-h-[54px] px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
                          isCurrent ? 'bg-[#D99B38]/[0.1]' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: meta?.badge ?? '#EAB354' }}
                              aria-hidden="true"
                            />
                            <span className="text-sm font-semibold text-[#F2F0EB] truncate">
                              {inst.symbol}
                            </span>
                            <span className="text-[11px] font-mono text-stone-500 truncate">
                              {inst.native}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-stone-400 truncate">
                            {inst.name} · {meta?.label ?? inst.sourceId} · {meta?.accessLabel ?? 'Publik'}
                          </div>
                        </div>
                        <div className="text-right shrink-0 font-mono text-[11px] text-stone-400 tabular-nums">
                          <div className="text-[#F5C970]">
                            {inst.tfs.length} TF
                          </div>
                          <div className="text-[10px] text-stone-500">
                            {inst.seriesKind === 'close' ? 'Seri Harian/Makro' : VOLUME_LABEL[meta?.volumeType ?? 'none']}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          );
        })() : (
        <>

        {/* Market Scope & Quote Filter – hanya mode Aset; mode Chart menampilkan Top 20 default tanpa tab/filter */}
        {!isChartMode && (
          <div className="px-3 sm:px-4 py-2.5 border-b border-white/[0.06] flex flex-col gap-2 bg-[#0F0F12] shrink-0">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 w-full">
              {scopeTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setScope(tab.id)}
                  className={`min-h-[40px] px-2.5 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap flex items-center justify-center gap-1.5 ${
                    scope === tab.id
                      ? 'bg-[#D99B38]/18 text-[#F5C970] border border-[#EAB354]/40'
                      : 'bg-[#0B0B0D]/70 text-stone-300 hover:text-[#F2F0EB] hover:bg-white/[0.06] border border-white/[0.06]'
                  }`}
                >
                  {tab.id === 'favorites' && (
                    <Star
                      className={`w-3.5 h-3.5 shrink-0 ${
                        scope === 'favorites' || favoriteAssets.length > 0
                          ? 'fill-[#EAB354] text-[#EAB354]'
                          : ''
                      }`}
                    />
                  )}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            {/* Quote Currency Filter */}
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5 w-full">
              {QUOTE_FILTERS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuoteFilter(q)}
                  className={`min-h-[34px] px-1.5 py-1 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap text-center ${
                    quoteFilter === q
                      ? 'bg-white/[0.12] text-[#F2F0EB] border border-white/[0.2]'
                      : 'bg-[#0B0B0D]/60 text-stone-400 hover:text-stone-200 hover:bg-white/[0.05] border border-transparent'
                  }`}
                >
                  {q === 'ALL' ? 'Semua Quote' : q === 'OTHER' ? 'Lainnya' : q}
                </button>
              ))}
            </div>

            {/* Overall Volume & Per-Category Volume Breakdown */}
            {showVolumePanel && (
              <div className="pt-1.5 border-t border-white/[0.06] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[#0B0B0D] border border-white/[0.06]">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-[11px] font-medium text-stone-400">
                      Volume 24h Keseluruhan ({scope === 'favorites' ? 'Favorit' : scope === 'spot' ? 'Spot' : scope === 'futures' ? 'Futures' : 'Semua Pasar'})
                    </span>
                    <span className="font-mono text-sm sm:text-base font-bold text-[#F2F0EB] tabular-nums">
                      {formatCompactVolume(volumeBreakdown.totalVolumeUsd)}
                    </span>
                    <span className="text-[11px] font-mono text-stone-400 tabular-nums">
                      {volumeBreakdown.totalCount.toLocaleString('en-US')} pair
                    </span>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums text-stone-400">
                    <span>
                      Spot:{' '}
                      <span className="text-emerald-400 font-semibold">
                        {formatCompactVolume(volumeBreakdown.spotVolumeUsd)}
                      </span>{' '}
                      ({volumeBreakdown.spotCount})
                    </span>
                    <span aria-hidden="true" className="text-stone-600">•</span>
                    <span>
                      Futures:{' '}
                      <span className="text-[#EAB354] font-semibold">
                        {formatCompactVolume(volumeBreakdown.futuresVolumeUsd)}
                      </span>{' '}
                      ({volumeBreakdown.futuresCount})
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCategoryFilter('ALL')}
                    className={`px-2.5 py-2 rounded-lg border text-left transition-colors ${
                      categoryFilter === 'ALL'
                        ? 'bg-[#D99B38]/15 border-[#EAB354]/40 text-[#F5C970]'
                        : 'bg-[#0B0B0D]/80 border-white/[0.06] text-stone-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11px] font-semibold">
                      <span className="truncate">Semua Jenis Aset</span>
                      <span className="font-mono text-stone-400 tabular-nums">
                        {volumeBreakdown.totalCount}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-baseline justify-between gap-1 font-mono tabular-nums">
                      <span className="text-xs font-bold text-[#F2F0EB]">
                        {formatCompactVolume(volumeBreakdown.totalVolumeUsd)}
                      </span>
                      <span className="text-[10px] text-[#EAB354]">100%</span>
                    </div>
                  </button>

                  {volumeBreakdown.categories.map((cat) => {
                    const isActive = categoryFilter === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() =>
                          setCategoryFilter((prev) => (prev === cat.id ? 'ALL' : cat.id))
                        }
                        className={`px-2.5 py-2 rounded-lg border text-left transition-colors ${
                          isActive
                            ? 'bg-[#D99B38]/15 border-[#EAB354]/40 text-[#F5C970]'
                            : 'bg-[#0B0B0D]/80 border-white/[0.06] text-stone-300 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 text-[11px] font-semibold">
                          <span className="truncate">{cat.shortLabel}</span>
                          <span className="font-mono text-stone-400 tabular-nums">
                            {cat.count}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-baseline justify-between gap-1 font-mono tabular-nums">
                          <span className="text-xs font-bold text-[#F2F0EB]">
                            {formatCompactVolume(cat.volumeUsd)}
                          </span>
                          <span className="text-[10px] text-stone-400">
                            {cat.sharePct.toFixed(1)}%
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Subtitle + header tabel – tampil di mode Aset & Chart (default Top 20 Volume di keduanya, query -> semua aset relevan) */}
        <div className="px-4 py-1.5 border-b border-white/[0.05] bg-[#0B0B0D]/60 flex items-center justify-between text-[11px] shrink-0">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#EAB354] min-w-0">
            <TrendingUp className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {scope === 'favorites'
                ? `Daftar Aset Favorit (${combinedRows.length})`
                : hasQuery
                  ? `Hasil pencarian "${query.trim()}" (${combinedRows.length} aset relevan)`
                  : `${ASSET_CATEGORIES.find((c) => c.id === categoryFilter)?.label ?? 'Semua Jenis'} · Top ${Math.min(TOP_DEFAULT_COUNT, displayedResults.length)} Volume 24h`}
            </span>
          </span>
          <span className="text-stone-500 hidden sm:inline font-mono tabular-nums shrink-0 pl-2">
            {activeCatalog.length > 0
              ? `${activeCatalog.length.toLocaleString('en-US')} pair aktif`
              : ''}
          </span>
        </div>

        <div className="grid grid-cols-12 px-4 py-2 text-[11px] font-medium text-stone-400 border-b border-white/[0.06] bg-[#0F0F12] shrink-0">
          <div className={isChartMode ? 'col-span-7' : 'col-span-5'}>Pair / Jenis</div>
          <div className="col-span-3 text-right">Harga Terakhir</div>
          <div className="col-span-2 text-right">24h %</div>
          {!isChartMode && (
            <div className="col-span-2 text-right">24h Vol (USD)</div>
          )}
        </div>

        {/* Results – 100% aset pasar, bergulir: default Top 20 Volume (kedua
            mode), query -> semua aset relevan (urut exact -> prefix -> mengandung) */}
        <div className="overflow-y-auto flex-1 divide-y divide-white/[0.04]" data-search-results>
          {!queryValidation.ok ? (
            <div className="p-8 text-center text-sm text-[#EAB354]">
              {queryValidation.error}
            </div>
          ) : loading && assets.length === 0 ? (
            <div className="p-4 space-y-2">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="h-10 rounded bg-white/[0.03] animate-pulse" />
              ))}
            </div>
          ) : error && assets.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-red-400">{error}</p>
              <p className="text-xs text-stone-400 mt-1.5">Menghubungkan ulang secara otomatis...</p>
            </div>
          ) : scope === 'favorites' && favoriteAssets.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <div className="mx-auto w-10 h-10 rounded-full bg-[#D99B38]/15 border border-[#EAB354]/30 flex items-center justify-center">
                <Star className="w-5 h-5 text-[#EAB354]" />
              </div>
              <div className="text-sm font-semibold text-stone-200">
                Belum ada aset favorit tersimpan
              </div>
              <button
                type="button"
                onClick={() => setScope('all')}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#D99B38] hover:bg-[#EAB354] text-[#0B0B0D] text-xs font-bold transition-colors"
              >
                Jelajahi Semua Aset
              </button>
            </div>
          ) : combinedRows.length === 0 ? (
            <div className="p-10 text-center text-sm text-stone-400">
              {hasQuery
                ? `Tidak ada aset yang cocok dengan "${query}"`
                : 'Belum ada pasangan aset pada filter jenis atau quote yang dipilih.'}
            </div>
          ) : (
            combinedRows.map((asset, idx) => {
              const isSelected = idx === selectedIndex;
              const isCurrent =
                asset.symbol === currentSymbol && asset.market === currentMarket;
              const isFavorite = favoriteKeySet.has(
                `${asset.symbol.trim().toUpperCase()}_${asset.market}`
              );
              const key = `${asset.symbol}_${asset.market}`;
              const isUp = asset.priceChangePercent >= 0;
              const displayVol = getAssetUsdVolume(asset);
              const categoryMeta = ASSET_CATEGORIES.find(
                (c) => c.id === classifyAssetCategory(asset.baseAsset)
              );
              const flash = flashMapRef.current.get(key);
              const isFlashing = flash && flash.until >= tickNow;
              const priceFlashClass = isFlashing
                ? flash.dir === 'up'
                  ? 'text-emerald-300'
                  : 'text-red-300'
                : 'text-[#F2F0EB]';

              return (
                <div
                  key={`${asset.market}-${asset.symbol}`}
                  onMouseEnter={() => {
                    setSelectedIndex(idx);
                    prefetchKlines(asset.symbol, currentTimeframe, asset.market, 600);
                  }}
                  onTouchStart={() => {
                    prefetchKlines(asset.symbol, currentTimeframe, asset.market, 600);
                  }}
                  className={`w-full min-h-[54px] grid grid-cols-12 items-center px-3 sm:px-4 py-2.5 transition-colors duration-100 ${
                    isSelected
                      ? 'bg-white/[0.06]'
                      : isCurrent
                        ? 'bg-[#D99B38]/[0.08]'
                        : 'hover:bg-white/[0.04]'
                  }`}
                >
                  <div className={`${isChartMode ? 'col-span-7' : 'col-span-5'} min-w-0 pr-2 flex items-center gap-1.5 sm:gap-2`}>
                    {!isChartMode && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onToggleFavorite(asset.symbol, asset.market);
                        }}
                        title={isFavorite ? 'Hapus dari Aset Favorit' : 'Simpan ke Aset Favorit'}
                        aria-label={isFavorite ? `Hapus ${asset.symbol} dari favorit` : `Simpan ${asset.symbol} ke favorit`}
                        className={`min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg transition-colors shrink-0 ${
                          isFavorite
                            ? 'text-[#EAB354] bg-[#D99B38]/15 hover:bg-[#D99B38]/25'
                            : 'text-stone-500 hover:text-[#EAB354] hover:bg-white/[0.06]'
                        }`}
                      >
                        <Star className={`w-4 h-4 ${isFavorite ? 'fill-[#EAB354]' : ''}`} />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        if (asset.lastPrice <= 0) {
                          onSelectAsset({ ...asset, lastPrice: 0.01 });
                          onClose();
                          return;
                        }
                        const assetRes = validateSymbolAsset(asset);
                        if (!assetRes.ok) {
                          setError(assetRes.error);
                          return;
                        }
                        onSelectAsset(assetRes.value);
                        onClose();
                      }}
                      className="min-w-0 flex-1 flex items-center gap-2 text-left"
                    >
                      {!hasQuery && !isChartMode && (
                        <span className="w-5 text-[11px] font-mono text-stone-500 tabular-nums shrink-0 hidden sm:inline">
                          {idx + 1}.
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-sm font-semibold text-[#F2F0EB] truncate">
                            {asset.baseAsset}/{asset.quoteAsset}
                          </span>
                          <span
                            className={`text-[10px] font-mono shrink-0 ${
                              asset.market === 'futures' ? 'text-[#EAB354]' : 'text-emerald-400'
                            }`}
                          >
                            {asset.market === 'futures' ? 'Perp' : 'Spot'}
                          </span>
                        </div>
                        <div className="text-[11px] text-stone-500 truncate flex items-center gap-1.5">
                          <span className="font-mono">{asset.symbol}</span>
                          {categoryMeta && (
                            <>
                              <span aria-hidden="true">•</span>
                              <span>{categoryMeta.shortLabel}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (asset.lastPrice <= 0) {
                        onSelectAsset({ ...asset, lastPrice: 0.01 });
                        onClose();
                        return;
                      }
                      const assetRes = validateSymbolAsset(asset);
                      if (!assetRes.ok) {
                        setError(assetRes.error);
                        return;
                      }
                      onSelectAsset(assetRes.value);
                      onClose();
                    }}
                    className={
                      isChartMode
                        ? 'col-span-5 grid grid-cols-5 items-center text-right'
                        : 'col-span-7 grid grid-cols-7 items-center text-right'
                    }
                  >
                    <div
                      className={`col-span-3 font-mono tabular-nums text-xs transition-colors duration-150 ${priceFlashClass}`}
                    >
                      {asset.lastPrice > 0
                        ? formatPrice(asset.lastPrice, asset.pricePrecision)
                        : '-'}
                    </div>

                    <div
                      className={`col-span-2 font-mono tabular-nums text-xs ${
                        isUp ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {asset.lastPrice > 0
                        ? `${isUp ? '+' : ''}${asset.priceChangePercent.toFixed(2)}%`
                        : '-'}
                    </div>

                    {!isChartMode && (
                      <div className="col-span-2 font-mono tabular-nums text-[11px] text-stone-400">
                        {displayVol > 0 ? formatCompactVolume(displayVol) : '-'}
                      </div>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
        </>
        )}
      </div>
    </div>
  );
};
