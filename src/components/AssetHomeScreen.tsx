import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowUpRight,
  BarChart3,
  ChevronRight,
  Database,
  Loader2,
  RefreshCw,
  Search,
  Star,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  ASSET_CATEGORIES,
  classifyAssetCategory,
  computeMarketVolumeBreakdown,
  estimateQuoteVolumeUsd,
  getAssetUsdVolume,
  type AssetCategoryId,
} from '../services/assetCategories';
import {
  fetchAllBinanceSymbols,
  getCachedSymbolsSync,
  subscribeAllMarketTickers,
  type MarketTickerPatch,
} from '../services/binanceApi';
import type { MarketType, SymbolAsset } from '../types/market';

import {
  BINANCE_OVERVIEW_META,
  FIN_SOURCES,
  GROUP_LABELS,
  type FinSourceId,
} from '../services/financialSources';

export interface FavoriteAssetTarget {
  symbol: string;
  market: MarketType;
}

interface AssetHomeScreenProps {
  favorites: FavoriteAssetTarget[];
  onToggleFavorite: (symbol: string, market: MarketType) => Promise<void> | void;
  onSelectAsset: (asset: SymbolAsset) => void;
  /** gerbang SATU-SATUNYA pencarian aset global. */
  onOpenSearch: (provider?: 'binance' | 'all_fin' | FinSourceId) => void;
  /** tampilan awal (mis. dibuka dari tombol Favorit di chart). */
  initialView?: AssetView;
}

type AssetView = 'all' | 'ranking' | 'providers' | 'favorites';
type MarketFilter = 'all' | MarketType;

const CATEGORY_TONES: Record<string, string> = {
  MAJOR: 'from-[#D99B38]/14 to-[#D99B38]/4 text-[#F5C970]',
  LAYER1: 'from-[#C8A26A]/14 to-[#C8A26A]/4 text-[#E6CFA8]',
  DEFI_L2: 'from-[#A8A29E]/14 to-[#A8A29E]/4 text-[#E7E5E4]',
  AI_GAMING: 'from-[#22C58B]/12 to-[#22C58B]/4 text-[#6EE7B7]',
  MEME: 'from-[#E5484D]/12 to-[#E5484D]/4 text-[#F59A9D]',
  STABLE_FX: 'from-[#22C58B]/10 to-[#22C58B]/3 text-[#86EFAC]',
  ALT_OTHER: 'from-stone-500/12 to-stone-500/4 text-stone-200',
};

function compactUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0';
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function displayPrice(asset: SymbolAsset): string {
  const precision = Math.min(10, Math.max(2, asset.pricePrecision));
  return asset.lastPrice.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(precision, asset.lastPrice < 1 ? 4 : 2),
    maximumFractionDigits: precision,
  });
}

function displayAssetVolume(asset: SymbolAsset): string {
  const usd = getAssetUsdVolume(asset);
  if (usd > 0) return compactUsd(usd);
  if (!Number.isFinite(asset.quoteVolume) || asset.quoteVolume <= 0) return '–';
  const value = asset.quoteVolume >= 1e6
    ? `${(asset.quoteVolume / 1e6).toFixed(2)}M`
    : asset.quoteVolume >= 1e3
      ? `${(asset.quoteVolume / 1e3).toFixed(1)}K`
      : asset.quoteVolume.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return `${value} ${asset.quoteAsset}`;
}

function applyTickerPatches(
  assets: SymbolAsset[],
  patches: MarketTickerPatch[],
): SymbolAsset[] {
  if (!patches.length || !assets.length) return assets;
  const byKey = new Map(patches.map((p) => [`${p.market}:${p.symbol}`, p]));
  const priceMap = new Map<string, number>();
  for (const asset of assets) priceMap.set(`${asset.market}:${asset.symbol}`, asset.lastPrice);
  for (const patch of patches) {
    if (Number.isFinite(patch.lastPrice) && patch.lastPrice > 0) {
      priceMap.set(`${patch.market}:${patch.symbol}`, patch.lastPrice);
    }
  }
  let changed = false;
  const next = assets.map((asset) => {
    const patch = byKey.get(`${asset.market}:${asset.symbol}`);
    if (!patch || !Number.isFinite(patch.lastPrice) || patch.lastPrice <= 0) return asset;
    changed = true;
    return {
      ...asset,
      lastPrice: patch.lastPrice,
      priceChangePercent: patch.priceChangePercent,
      highPrice: patch.highPrice,
      lowPrice: patch.lowPrice,
      volume: patch.volume,
      quoteVolume: patch.quoteVolume,
      quoteVolumeUsd: estimateQuoteVolumeUsd(asset.quoteAsset, patch.quoteVolume, asset.market, priceMap),
    };
  });
  return changed
    ? next.sort((a, b) => getAssetUsdVolume(b) - getAssetUsdVolume(a))
    : assets;
}

export const AssetHomeScreen: React.FC<AssetHomeScreenProps> = ({
  favorites,
  onToggleFavorite,
  onSelectAsset,
  onOpenSearch,
  initialView = 'all',
}) => {
  const [assets, setAssets] = useState<SymbolAsset[]>(() => getCachedSymbolsSync('all'));
  const assetsRef = useRef<SymbolAsset[]>(assets);
  assetsRef.current = assets;
  const [view, setView] = useState<AssetView>(initialView);
  const [marketFilter, setMarketFilter] = useState<MarketFilter>('all');
  const [category, setCategory] = useState<AssetCategoryId>('ALL');
  const [loading, setLoading] = useState(assets.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [feed, setFeed] = useState<'connecting' | 'live' | 'rest' | 'offline'>('connecting');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const refresh = async (force = false) => {
    if (force) setRefreshing(true);
    try {
      const next = await fetchAllBinanceSymbols(force);
      if (next.length > 0) {
        setAssets(next);
        setError(null);
        setLastUpdatedAt(Date.now());
      } else if (assetsRef.current.length === 0) {
        setFeed('offline');
        setError('Daftar instrumen belum tersedia. Menunggu katalog pasar...');
      }
    } catch (err) {
      const cache = getCachedSymbolsSync('all');
      if (cache.length > 0) {
        setAssets(cache);
        setError('Feed pasar tidak tersedia. Menampilkan data cache terakhir.');
      } else {
        setFeed('offline');
        setError(err instanceof Error ? err.message : 'Gagal mengambil daftar aset.');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    let alive = true;
    void fetchAllBinanceSymbols(false)
      .then((next) => {
        if (!alive) return;
        if (next.length > 0) setAssets(next);
        setError(null);
        setLastUpdatedAt(Date.now());
      })
      .catch(() => {
        if (!alive) return;
        const cache = getCachedSymbolsSync('all');
        if (cache.length > 0) {
          setAssets(cache);
          setError('Menampilkan data cache. Feed sedang dipulihkan.');
        } else {
          setFeed('offline');
          setError('Tidak ada data pasar. Periksa koneksi lalu coba lagi.');
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    const unsubscribe = subscribeAllMarketTickers((patches, source) => {
      if (!alive) return;
      setAssets((prev) => applyTickerPatches(prev, patches));
      setFeed(source === 'ws' || source === 'sse' ? 'live' : 'rest');
      setLastUpdatedAt(Date.now());
    }, (mode) => {
      if (!alive) return;
      setFeed(mode === 'ws' || mode === 'sse' ? 'live' : mode === 'rest' ? 'rest' : 'connecting');
    });

    const refreshTimer = window.setInterval(() => {
      void refresh(false);
    }, 180_000);
    return () => {
      alive = false;
      unsubscribe();
      window.clearInterval(refreshTimer);
    };
    // Intentionally initialize once. Stream is owned by this screen lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const marketAssets = useMemo(
    () => assets.filter((asset) => marketFilter === 'all' || asset.market === marketFilter),
    [assets, marketFilter],
  );
  const breakdown = useMemo(
    () => computeMarketVolumeBreakdown(marketAssets, 'all'),
    [marketAssets],
  );
  const rankedCategories = useMemo(
    () => breakdown.categories.filter((item) => item.count > 0).sort((a, b) => b.volumeUsd - a.volumeUsd),
    [breakdown],
  );
  const favoriteSet = useMemo(
    () => new Set(favorites.map((item) => `${item.market}:${item.symbol}`)),
    [favorites],
  );
  const filteredAssets = useMemo(() => {
    return marketAssets.filter((asset) => {
      const favorite = favoriteSet.has(`${asset.market}:${asset.symbol}`);
      if (view === 'favorites' && !favorite) return false;
      if (category !== 'ALL' && classifyAssetCategory(asset.baseAsset) !== category) return false;
      return true;
    }).sort((a, b) => getAssetUsdVolume(b) - getAssetUsdVolume(a));
  }, [marketAssets, view, favoriteSet, category]);

  const feedLabel = feed === 'offline' ? 'OFFLINE' : feed === 'connecting' ? 'CONNECTING' : 'LIVE';
  const updateLabel = lastUpdatedAt
    ? new Date(lastUpdatedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Menunggu data';

  return (
    <section className="pm-screen pm-asset-screen" aria-label="Aset">
      <header className="pm-screen-header">
        <div className="pm-brand-line">
          <div className="pm-brand-mark"><BarChart3 size={19} /></div>
          <div className="min-w-0">
            <div className="pm-screen-kicker">DEDDY SUPER TERMINAL</div>
            <h1>Aset</h1>
          </div>
          <div className={`pm-feed-pill ${feed === 'live' ? 'is-live' : feed === 'offline' ? 'is-offline' : ''}`}>
            {feed === 'offline' ? <WifiOff size={13} /> : <Wifi size={13} />}
            <span>{feedLabel}</span>
          </div>
          <button type="button" className="pm-glass-icon" onClick={() => void refresh(true)} aria-label="Muat ulang aset" disabled={refreshing}>
            {refreshing ? <Loader2 size={17} className="animate-spin" /> : <RefreshCw size={17} />}
          </button>
        </div>
        {/* SATU-SATUNYA gerbang pencarian aset global. Perilaku identik
            dengan pencarian Workspace Chart: default Top 20 volume, query → semua
            aset relevan, daftar bergulir. */}
        <button
          type="button"
          className="pm-asset-search pm-asset-search-gate"
          onClick={() => onOpenSearch('binance')}
          aria-label="Buka pencarian aset global"
        >
          <Search size={17} />
          <span className="pm-asset-search-gate-label">Cari aset dari 21 API publik – BTC, XAUUSD, AAPL, USDIDR…</span>
          <span className="pm-asset-search-gate-hint">Buka</span>
        </button>
        <div className="pm-asset-view-tabs" role="tablist" aria-label="Tampilan aset">
          {([
            ['all', 'Semua aset'],
            ['ranking', 'Ranking jenis'],
            ['providers', 'Direktori API (21)'],
            ['favorites', `Favorit (${favorites.length})`],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'active' : ''} onClick={() => setView(id)}>{label}</button>
          ))}
        </div>
      </header>

      <div className="pm-asset-scroll">
        <div className="pm-asset-summary-grid">
          <div className="pm-asset-summary-card">
            <span>Instrumen aktif</span><strong>{marketAssets.length.toLocaleString('id-ID')}</strong><small>Spot + Futures</small>
          </div>
          <div className="pm-asset-summary-card">
            <span>Volume 24 jam</span><strong>{compactUsd(breakdown.totalVolumeUsd)}</strong><small>Semua pasangan terdaftar</small>
          </div>
          <div className="pm-asset-summary-card">
            <span>Naik 24 jam</span><strong>{marketAssets.filter((asset) => asset.priceChangePercent > 0).length.toLocaleString('id-ID')}</strong><small>Pair dengan perubahan positif</small>
          </div>
          <div className="pm-asset-summary-card">
            <span>Favorit</span><strong>{favorites.length}</strong><small>Tersimpan</small>
          </div>
        </div>

        <div className="pm-asset-filter-row">
          <div className="pm-segmented">
            {([
              ['all', 'All'],
              ['spot', 'Spot'],
              ['futures', 'Futures'],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" className={marketFilter === id ? 'active' : ''} onClick={() => setMarketFilter(id)}>{label}</button>
            ))}
          </div>
          <span className="pm-updated-label"><Database size={12} /> {updateLabel}</span>
        </div>

        {view === 'providers' && (
          <section className="pm-rank-section">
            <div className="pm-section-title">
              <div>
                <span>TANPA API KEY</span>
                <h2>Direktori 21 API Publik</h2>
              </div>
              <Database size={17} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onOpenSearch('binance')}
                className="text-left p-3 rounded-xl bg-[#121215] border border-white/[0.08] hover:border-[#EAB354]/40 transition-colors space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#F2F0EB]">{BINANCE_OVERVIEW_META.label}</span>
                  <span className="text-[11px] font-mono text-[#EAB354]">Utama</span>
                </div>
                <div className="text-[11px] text-stone-400">
                  {BINANCE_OVERVIEW_META.accessLabel} · {BINANCE_OVERVIEW_META.nativeTimeframes.length} TF native + 5s–30s
                </div>
                <div className="text-[11px] text-stone-500 line-clamp-2">{BINANCE_OVERVIEW_META.caveat}</div>
              </button>
              {FIN_SOURCES.filter((s) => s.inPdfReport).map((src) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => onOpenSearch(src.id)}
                  className="text-left p-3 rounded-xl bg-[#121215] border border-white/[0.08] hover:border-[#EAB354]/40 transition-colors space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#F2F0EB] flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: src.badge }} aria-hidden="true" />
                      <span className="truncate">{src.label}</span>
                    </span>
                    <span className="text-[10px] font-mono text-stone-400 shrink-0">{GROUP_LABELS[src.group].split(' ')[0]}</span>
                  </div>
                  <div className="text-[11px] text-stone-400">
                    {src.accessLabel} · {src.nativeTimeframes.length} TF{src.supportsSubMinuteAgg ? ' + 5s–30s' : ''}
                  </div>
                  <div className="text-[11px] text-stone-500 line-clamp-2">{src.caveat}</div>
                </button>
              ))}
            </div>
          </section>
        )}

        {view === 'ranking' && (
          <section className="pm-rank-section">
            <div className="pm-section-title"><div><span>RANKING VOLUME</span><h2>Jenis aset teraktif</h2></div><ArrowDownUp size={17} /></div>
            <div className="pm-category-rank-list">
              {rankedCategories.map((item, index) => {
                const tone = CATEGORY_TONES[item.id] ?? CATEGORY_TONES.ALT_OTHER;
                return (
                  <button key={item.id} type="button" className={`pm-category-rank-card bg-gradient-to-r ${tone}`} onClick={() => { setCategory(item.id); setView('all'); }}>
                    <span className="pm-rank-number">{String(index + 1).padStart(2, '0')}</span>
                    <span className="min-w-0 flex-1"><strong>{item.label}</strong><small>{item.count.toLocaleString('id-ID')} pair aktif</small></span>
                    <span className="pm-rank-volume">{compactUsd(item.volumeUsd)}<small>{item.sharePct.toFixed(1)}% volume</small></span>
                    <ChevronRight size={16} />
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <div className="pm-asset-section-heading">
          <div><span>{view === 'favorites' ? 'WATCHLIST' : 'MARKET DATA'}</span><h2>{view === 'favorites' ? 'Aset favorit' : category === 'ALL' ? 'Daftar aset' : ASSET_CATEGORIES.find((item) => item.id === category)?.label}</h2></div>
          <span className="pm-result-count">{filteredAssets.length.toLocaleString('id-ID')} pair</span>
        </div>
        <div className="pm-category-chips">
          {ASSET_CATEGORIES.map((item) => (
            <button key={item.id} type="button" className={category === item.id ? 'active' : ''} onClick={() => setCategory(item.id)}>{item.shortLabel}</button>
          ))}
        </div>

        {loading && assets.length === 0 ? (
          <div className="pm-asset-empty"><Loader2 size={22} className="animate-spin text-[#EAB354]" /><span>Memuat daftar aset...</span></div>
        ) : filteredAssets.length === 0 ? (
          <div className="pm-asset-empty"><Search size={22} /><strong>{view === 'favorites' ? 'Belum ada aset favorit' : 'Aset tidak ditemukan'}</strong></div>
        ) : (
          <div className="pm-asset-list">
            {filteredAssets.slice(0, 400).map((asset, index) => {
              const favoriteKey = `${asset.market}:${asset.symbol}`;
              const favorite = favoriteSet.has(favoriteKey);
              const positive = asset.priceChangePercent >= 0;
              return (
                <article className="pm-asset-row" key={favoriteKey}>
                  <button type="button" className="pm-asset-open" onClick={() => onSelectAsset(asset)}>
                    <span className="pm-asset-rank">{String(index + 1).padStart(2, '0')}</span>
                    <span className="pm-coin-avatar">{asset.baseAsset.slice(0, 1)}</span>
                    <span className="pm-asset-identity"><strong>{asset.baseAsset}<small>/{asset.quoteAsset}</small></strong><small>{asset.market === 'spot' ? 'SPOT' : 'PERP'}</small></span>
                    <span className="pm-asset-numbers"><strong>{displayPrice(asset)}</strong><small className={positive ? 'positive' : 'negative'}>{positive ? '+' : ''}{asset.priceChangePercent.toFixed(2)}%</small></span>
                    <span className="pm-asset-volume"><strong>{displayAssetVolume(asset)}</strong><small>24h vol</small></span>
                    <ArrowUpRight size={15} className="pm-asset-chevron" />
                  </button>
                  <button type="button" className={`pm-asset-star ${favorite ? 'active' : ''}`} onClick={(event) => { event.stopPropagation(); void onToggleFavorite(asset.symbol, asset.market); }} aria-label={favorite ? `Hapus ${asset.symbol} dari favorit` : `Tambah ${asset.symbol} ke favorit`}>
                    <Star size={16} fill={favorite ? 'currentColor' : 'none'} />
                  </button>
                </article>
              );
            })}
            {filteredAssets.length > 400 && <div className="pm-asset-list-more">Menampilkan 400 dari {filteredAssets.length.toLocaleString('id-ID')} pair. Buka pencarian di atas untuk hasil spesifik.</div>}
          </div>
        )}

        {error && <div className="pm-asset-error">{error}</div>}
      </div>
    </section>
  );
};
