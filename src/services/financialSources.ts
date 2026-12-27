// financialSources.ts - registry + adapter untuk semua API publik tanpa API
// key yang dipakai aplikasi. Edisi 16 Des 2026:
// - 16 penyedia non-Binance, SEMUA keyless dan diuji langsung (HTTP 200)
// - penyedia ber-key / retired (FRED, EIA, BPS, IMF, ECB, BLS, OECD, BIS,
//   TwelveData, EODHD, FMP, Finnhub, AlphaVantage, Marketstack, Tiingo,
//   Massive, TradingEconomics, NasdaqDataLink) dihapus total - aplikasi
//   hanya memakai API publik tanpa API key
// - kurs referensi ECB tetap tersedia lewat Frankfurter (API resmi ECB)
// - cache TTL per jenis rute + dedup permintaan berjalan
// - data referensi harian (FX/makro) diberi label, bukan dianggap real-time
import type { Timeframe } from '../types/market';

// =========================================================================
// REGISTRY META (16 sumber non-Binance keyless)
// =========================================================================

export type FinGroup = 'exchange' | 'crypto-agg' | 'fx' | 'macro' | 'regulator' | 'stats';
export type FinAuth = 'none';

export interface FinSourceMeta {
  id: FinSourceId;
  label: string;
  group: FinGroup;
  auth: FinAuth;
  attribution: string;
  rateLimit: string;
  host: string;
  base: string;
  badge: string;
  /** true bila sumber bisa dipilih sebagai aset chart */
  chartable: boolean;
}

export type FinSourceId =
  | 'okx' | 'bybit' | 'coinbase' | 'kraken' | 'gate' | 'bitget' | 'kucoin'
  | 'coingecko' | 'coinpaprika'
  | 'frankfurter' | 'fawaz'
  | 'worldbank' | 'eurostat' | 'ustreasury'
  | 'sec' | 'cftc';

export const FIN_SOURCES: ReadonlyArray<FinSourceMeta> = [
  // Bursa crypto (keyless, chartable)
  { id: 'okx', label: 'OKX', group: 'exchange', auth: 'none', attribution: 'OKX Public API', rateLimit: '20 req/2s per IP (rute publik)', host: 'www.okx.com', base: '/api/v5', badge: '#0BA6D9', chartable: true },
  { id: 'bybit', label: 'Bybit', group: 'exchange', auth: 'none', attribution: 'Bybit Public API v5', rateLimit: '600 req/5s per IP', host: 'api.bybit.com', base: '/v5', badge: '#F7A600', chartable: true },
  { id: 'coinbase', label: 'Coinbase Exchange', group: 'exchange', auth: 'none', attribution: 'Coinbase Exchange API', rateLimit: '10 req/s per IP (burst 15)', host: 'api.exchange.coinbase.com', base: '', badge: '#3B82F6', chartable: true },
  { id: 'kraken', label: 'Kraken', group: 'exchange', auth: 'none', attribution: 'Kraken Public API', rateLimit: '~1 req/s direkomendasikan', host: 'api.kraken.com', base: '/0/public', badge: '#7C5CFF', chartable: true },
  { id: 'gate', label: 'Gate.io', group: 'exchange', auth: 'none', attribution: 'Gate.io API v4', rateLimit: '200 req/10s per rute per IP', host: 'api.gateio.ws', base: '/api/v4', badge: '#22D3EE', chartable: true },
  { id: 'bitget', label: 'Bitget', group: 'exchange', auth: 'none', attribution: 'Bitget Public API v2', rateLimit: 'Per endpoint (cek tabel limit)', host: 'api.bitget.com', base: '', badge: '#67E8F9', chartable: true },
  { id: 'kucoin', label: 'KuCoin', group: 'exchange', auth: 'none', attribution: 'KuCoin Public API', rateLimit: 'Pool/endpoint - cek dokumentasi', host: 'api.kucoin.com', base: '', badge: '#34D399', chartable: true },
  // Agregator crypto
  { id: 'coingecko', label: 'CoinGecko', group: 'crypto-agg', auth: 'none', attribution: 'Powered by CoinGecko', rateLimit: 'Publik 5-15 call/menit (variabel)', host: 'api.coingecko.com', base: '/api/v3', badge: '#8AE234', chartable: true },
  { id: 'coinpaprika', label: 'CoinPaprika', group: 'crypto-agg', auth: 'none', attribution: 'Powered by CoinPaprika', rateLimit: 'Publik terbatas (cek header)', host: 'api.coinpaprika.com', base: '/v1', badge: '#A3E635', chartable: false },
  // FX referensi (Frankfurter = kurs referensi resmi ECB)
  { id: 'frankfurter', label: 'Frankfurter (ECB)', group: 'fx', auth: 'none', attribution: 'Frankfurter - kurs referensi harian ECB', rateLimit: 'Tanpa kuota numerik publik', host: 'api.frankfurter.dev', base: '/v1', badge: '#FBBF24', chartable: true },
  { id: 'fawaz', label: 'fawazahmed0 Exchange', group: 'fx', auth: 'none', attribution: '@fawazahmed0 currency-api (CC0-1.0)', rateLimit: 'Static CDN - tanpa rate limit', host: 'cdn.jsdelivr.net', base: '', badge: '#FCD34D', chartable: true },
  // Makro / statistik (keyless)
  { id: 'worldbank', label: 'World Bank Indicators', group: 'macro', auth: 'none', attribution: 'The World Bank - Open Data', rateLimit: 'Tanpa cap universal; gunakan cache', host: 'api.worldbank.org', base: '/v2', badge: '#60A5FA', chartable: false },
  { id: 'eurostat', label: 'Eurostat', group: 'stats', auth: 'none', attribution: 'Eurostat Dissemination API', rateLimit: 'Gratis; update 2x sehari', host: 'ec.europa.eu', base: '/eurostat/api/dissemination/statistics/1.0/data', badge: '#93C5FD', chartable: false },
  { id: 'ustreasury', label: 'U.S. Treasury Fiscal Data', group: 'macro', auth: 'none', attribution: 'U.S. Department of the Treasury', rateLimit: 'Tanpa cap universal', host: 'api.fiscaldata.treasury.gov', base: '/services/api/fiscal_service', badge: '#9CA3AF', chartable: false },
  // Regulator
  { id: 'sec', label: 'SEC EDGAR', group: 'regulator', auth: 'none', attribution: 'U.S. Securities and Exchange Commission', rateLimit: 'Fair access 10 req/s; wajib User-Agent', host: 'data.sec.gov', base: '', badge: '#FCA5A5', chartable: false },
  { id: 'cftc', label: 'CFTC COT', group: 'regulator', auth: 'none', attribution: 'U.S. Commodity Futures Trading Commission', rateLimit: 'Socrata throttling berlaku', host: 'publicreporting.cftc.gov', base: '/resource', badge: '#FECACA', chartable: false },
];

export const FIN_SOURCE_BY_ID: Record<FinSourceId, FinSourceMeta> = FIN_SOURCES.reduce(
  (acc, s) => { acc[s.id] = s; return acc; },
  {} as Record<FinSourceId, FinSourceMeta>,
);

export const GROUP_LABELS: Record<FinGroup, string> = {
  exchange: 'Bursa Crypto (chart intraday)',
  'crypto-agg': 'Agregator Crypto',
  fx: 'FX & Referensi Harian',
  macro: 'Makro & Statistik Global',
  regulator: 'Regulator (AS)',
  stats: 'Statistik Resmi',
};

// =========================================================================
// FETCH LAYER: proxy-first (Vercel) + fallback direct (dev), cache TTL dedup.
// Tanpa API key: tidak ada penyimpanan key, tidak ada parameter _pmkey.
// =========================================================================

let proxyUsable: boolean | null = null;
let proxyProbe: Promise<boolean> | null = null;

function probeFinancialProxy(): Promise<boolean> {
  if (proxyProbe) return proxyProbe;
  proxyProbe = (async () => {
    try {
      const res = await fetch('/api/financial/__probe', { method: 'GET' });
      const text = await res.text();
      // Proxy balas JSON {provider:'financial', ...} walau 404; dev static 404 berupa HTML.
      proxyUsable = text.includes('"financial"') || text.includes('financial');
      return proxyUsable;
    } catch { proxyUsable = false; return false; }
  })();
  return proxyProbe;
}

interface CacheEntry { at: number; data: unknown; }
const clientCache = new Map<string, CacheEntry>();
const inflightClient = new Map<string, Promise<unknown>>();
const clientCacheMax = 256;

export class FinFetchError extends Error {
  status: number;
  constructor(message: string, status = 0) { super(message); this.status = status; }
}

async function parseJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try { return JSON.parse(text); } catch {
    throw new FinFetchError(`Respons non-JSON dari sumber (${res.status})`, res.status);
  }
}

/** GET JSON dari sumber finansial publik (tanpa key) dengan cache TTL + dedup. */
export async function finGet(
  sourceId: FinSourceId,
  path: string,
  opts: { ttlMs?: number } = {},
): Promise<unknown> {
  const meta = FIN_SOURCE_BY_ID[sourceId];
  if (!meta) throw new FinFetchError(`Sumber ${sourceId} tidak dikenal`);
  const key = `${sourceId}:${path}`;
  const now = Date.now();
  const ttl = opts.ttlMs ?? 60_000;
  const cached = clientCache.get(key);
  if (cached && now - cached.at < ttl) return cached.data;

  const job = inflightClient.get(key);
  if (job) return job;

  const exec = (async (): Promise<unknown> => {
    const useProxy = await probeFinancialProxy() && proxyUsable !== false;
    if (useProxy) {
      const url = `/api/financial/${sourceId}${path}`;
      const res = await fetch(url);
      const data = await parseJson(res);
      if (!res.ok) {
        const msg = (data as { error?: string })?.error ?? `HTTP ${res.status}`;
        throw new FinFetchError(String(msg), res.status);
      }
      return data;
    }
    // Fallback direct (dev tanpa serverless): CORS tergantung penyedia.
    const direct = new URL(`https://${meta.host}${meta.base}${path}`);
    const res = await fetch(direct.toString());
    const data = await parseJson(res);
    if (!res.ok) throw new FinFetchError(`HTTP ${res.status}`, res.status);
    return data;
  })();

  const tracked = exec
    .then((data) => {
      if (clientCache.size >= clientCacheMax) {
        const oldest = clientCache.keys().next().value;
        if (oldest) clientCache.delete(oldest);
      }
      clientCache.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => inflightClient.delete(key));
  inflightClient.set(key, tracked);
  return tracked;
}

// =========================================================================
// INSTRUMEN (aset chart per sumber)
// =========================================================================

export interface FinInstrument {
  sourceId: FinSourceId;
  /** simbol yang tampil di UI, mis. "BTC/USDT" */
  symbol: string;
  /** simbol native sumber, mis. "BTC-USDT" */
  native: string;
  name: string;
  quote: string;
  tfs: Timeframe[];
  seriesKind: 'ohlc' | 'close';
  searchLower: string;
}

function inst(
  sourceId: FinSourceId,
  symbol: string,
  native: string,
  name: string,
  quote: string,
  tfs: Timeframe[],
  seriesKind: 'ohlc' | 'close' = 'ohlc',
): FinInstrument {
  return { sourceId, symbol, native, name, quote, tfs, seriesKind, searchLower: `${symbol} ${name}`.toLowerCase() };
}

const CRYPTO_PAIRS: ReadonlyArray<{ s: string; n: string; name: string; q: string }> = [
  { s: 'BTC/USDT', n: 'BTCUSDT', name: 'Bitcoin / Tether', q: 'USDT' },
  { s: 'ETH/USDT', n: 'ETHUSDT', name: 'Ethereum / Tether', q: 'USDT' },
  { s: 'SOL/USDT', n: 'SOLUSDT', name: 'Solana / Tether', q: 'USDT' },
  { s: 'BNB/USDT', n: 'BNBUSDT', name: 'BNB / Tether', q: 'USDT' },
  { s: 'XRP/USDT', n: 'XRPUSDT', name: 'XRP / Tether', q: 'USDT' },
  { s: 'ADA/USDT', n: 'ADAUSDT', name: 'Cardano / Tether', q: 'USDT' },
  { s: 'DOGE/USDT', n: 'DOGEUSDT', name: 'Dogecoin / Tether', q: 'USDT' },
  { s: 'AVAX/USDT', n: 'AVAXUSDT', name: 'Avalanche / Tether', q: 'USDT' },
  { s: 'LINK/USDT', n: 'LINKUSDT', name: 'Chainlink / Tether', q: 'USDT' },
  { s: 'DOT/USDT', n: 'DOTUSDT', name: 'Polkadot / Tether', q: 'USDT' },
  { s: 'LTC/USDT', n: 'LTCUSDT', name: 'Litecoin / Tether', q: 'USDT' },
  { s: 'TRX/USDT', n: 'TRXUSDT', name: 'TRON / Tether', q: 'USDT' },
];

const FULL_TF: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '3d', '1w', '1M'];
const MID_TF: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '12h', '1d', '1w'];
const DAILY_TF: Timeframe[] = ['1d', '1w', '1M'];

function okxPairs(): FinInstrument[] {
  return CRYPTO_PAIRS.map((p) => inst('okx', p.s, p.n.replace('USDT', '-USDT'), p.name, p.q, FULL_TF));
}
function bybitPairs(): FinInstrument[] {
  return CRYPTO_PAIRS.map((p) => inst('bybit', p.s, p.n, p.name, p.q, FULL_TF));
}
function gatePairs(): FinInstrument[] {
  return CRYPTO_PAIRS.map((p) => inst('gate', p.s, p.n.replace('USDT', '_USDT'), p.name, p.q, FULL_TF));
}
function bitgetPairs(): FinInstrument[] {
  return CRYPTO_PAIRS.map((p) => inst('bitget', p.s, p.n, p.name, p.q, FULL_TF));
}
function coinbasePairs(): FinInstrument[] {
  return CRYPTO_PAIRS.slice(0, 10).map((p) => inst('coinbase', p.s.replace('USDT', 'USD'), p.n.replace('USDT', '-USD'), p.name, 'USD', MID_TF));
}
function krakenPairs(): FinInstrument[] {
  const map: Record<string, string> = { BTC: 'XBT', LTC: 'XLT' };
  return CRYPTO_PAIRS.slice(0, 10).map((p) => {
    const base = map[p.n.slice(0, 3)] ?? p.n.slice(0, 3);
    return inst('kraken', p.s.replace('USDT', 'USD'), `${base}USD`, p.name, 'USD', MID_TF);
  });
}
function kucoinPairs(): FinInstrument[] {
  return CRYPTO_PAIRS.map((p) => inst('kucoin', p.s, p.n.replace('USDT', '-USDT'), p.name, p.q, MID_TF));
}
/** CoinGecko: seri harga agregat harian (close) via market_chart keyless. */
function coingeckoPairs(): FinInstrument[] {
  const coins: ReadonlyArray<{ s: string; n: string; name: string }> = [
    { s: 'BTC/USD', n: 'bitcoin', name: 'Bitcoin (agregat CoinGecko)' },
    { s: 'ETH/USD', n: 'ethereum', name: 'Ethereum (agregat CoinGecko)' },
    { s: 'SOL/USD', n: 'solana', name: 'Solana (agregat CoinGecko)' },
    { s: 'XRP/USD', n: 'ripple', name: 'XRP (agregat CoinGecko)' },
    { s: 'ADA/USD', n: 'cardano', name: 'Cardano (agregat CoinGecko)' },
    { s: 'DOGE/USD', n: 'dogecoin', name: 'Dogecoin (agregat CoinGecko)' },
    { s: 'LINK/USD', n: 'chainlink', name: 'Chainlink (agregat CoinGecko)' },
    { s: 'DOT/USD', n: 'polkadot', name: 'Polkadot (agregat CoinGecko)' },
  ];
  return coins.map((p) => inst('coingecko', p.s, p.n, p.name, 'USD', DAILY_TF, 'close'));
}

const FX_PAIRS: ReadonlyArray<{ s: string; from: string; to: string; name: string }> = [
  { s: 'USD/IDR', from: 'USD', to: 'IDR', name: 'Rupiah per Dolar AS' },
  { s: 'EUR/USD', from: 'EUR', to: 'USD', name: 'Dolar AS per Euro' },
  { s: 'USD/JPY', from: 'USD', to: 'JPY', name: 'Yen per Dolar AS' },
  { s: 'GBP/USD', from: 'GBP', to: 'USD', name: 'Dolar AS per Pound' },
  { s: 'USD/SGD', from: 'USD', to: 'SGD', name: 'Dolar Singapura per Dolar AS' },
  { s: 'USD/CHF', from: 'USD', to: 'CHF', name: 'Franc per Dolar AS' },
  { s: 'AUD/USD', from: 'AUD', to: 'USD', name: 'Dolar AS per Dolar Australia' },
  { s: 'EUR/IDR', from: 'EUR', to: 'IDR', name: 'Rupiah per Euro' },
  { s: 'USD/MYR', from: 'USD', to: 'MYR', name: 'Ringgit per Dolar AS' },
  { s: 'USD/CNY', from: 'USD', to: 'CNY', name: 'Yuan per Dolar AS' },
  { s: 'USD/INR', from: 'USD', to: 'INR', name: 'Rupee per Dolar AS' },
  { s: 'USD/KRW', from: 'USD', to: 'KRW', name: 'Won per Dolar AS' },
];

function frankfurterPairs(): FinInstrument[] {
  return FX_PAIRS.map((p) => inst('frankfurter', p.s, `${p.from}${p.to}`, p.name, p.to, DAILY_TF, 'close'));
}

/** fawazahmed0: kumpulan kurs harian statis di CDN - 12 pasangan sama dengan Frankfurter. */
function fawazPairs(): FinInstrument[] {
  return FX_PAIRS.map((p) => inst('fawaz', p.s, `${p.from}${p.to}`, `${p.name} (CDN)`, p.to, DAILY_TF, 'close'));
}

const ALL_INSTRUMENTS: ReadonlyArray<FinInstrument> = [
  ...okxPairs(), ...bybitPairs(), ...gatePairs(), ...bitgetPairs(),
  ...coinbasePairs(), ...krakenPairs(), ...kucoinPairs(),
  ...coingeckoPairs(), ...frankfurterPairs(), ...fawazPairs(),
];

export function searchFinInstruments(query: string, limit = 60): FinInstrument[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  // Round-robin antar penyedia: pool per sumber diselang-seling agar SEMUA
  // sumber yang cocok selalu muncul di hasil (bukan terpotong limit oleh
  // puluhan pair USDT satu bursa).
  const pools = new Map<FinSourceId, FinInstrument[]>();
  for (const i of ALL_INSTRUMENTS) {
    if (!i.searchLower.includes(q)) continue;
    const arr = pools.get(i.sourceId);
    if (arr) arr.push(i);
    else pools.set(i.sourceId, [i]);
  }
  const queues = [...pools.values()];
  const out: FinInstrument[] = [];
  let added = true;
  while (out.length < limit && added) {
    added = false;
    for (const queue of queues) {
      const next = queue.shift();
      if (next) {
        out.push(next);
        added = true;
        if (out.length >= limit) break;
      }
    }
  }
  return out;
}

export function listFinInstruments(sourceId: FinSourceId): FinInstrument[] {
  return ALL_INSTRUMENTS.filter((i) => i.sourceId === sourceId);
}

export function findFinInstrument(sourceId: FinSourceId, native: string): FinInstrument | null {
  return ALL_INSTRUMENTS.find((i) => i.sourceId === sourceId && i.native === native) ?? null;
}
