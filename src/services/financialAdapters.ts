// financialAdapters.ts - adapter candle/quote/widget per penyedia dari PDF
// katalog. Semua parsing defensif: urut ASC, dedup, tolak nilai tak-finite.
import type { Candle, Timeframe } from '../types/market';
import type { UTCTimestamp } from 'lightweight-charts';
import {
  finGet, FinFetchError, FIN_SOURCE_BY_ID,
  type FinInstrument, type FinSourceId,
} from './financialSources';

const DAY_MS = 86_400_000;

function num(raw: unknown): number {
  const v = typeof raw === 'number' ? raw : Number(String(raw ?? ''));
  return Number.isFinite(v) ? v : NaN;
}

function makeCandle(timeMs: number, open: number, high: number, low: number, close: number, volume: number, quoteVolume: number): Candle {
  return {
    time: timeMs as UTCTimestamp,
    open, high, low, close, volume,
    quoteVolume,
    volumeKind: volume > 0 ? 'trade' : 'none',
  };
}

/** Close-only series (FX referensi): O=close sebelumnya, H/L = min/max keduanya. */
function closeSeries(times: number[], closes: number[]): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (!Number.isFinite(closes[i]) || closes[i] <= 0) continue;
    const prev = i > 0 ? closes[i - 1] : closes[i];
    out.push(makeCandle(times[i], prev, Math.max(prev, closes[i]), Math.min(prev, closes[i]), closes[i], 0, 0));
  }
  return out;
}

function sortAscDedup(list: Candle[]): Candle[] {
  const seen = new Set<number>();
  return list
    .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.time - b.time)
    .filter((c) => (seen.has(c.time) ? false : (seen.add(c.time), true)))
    .map((c) => (c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close) ? c : { ...c, high: Math.max(c.open, c.close), low: Math.min(c.open, c.close) }));
}

function weekOf(ms: number): number {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  return Math.floor((ms - day * DAY_MS) / DAY_MS);
}
function monthOf(ms: number): number {
  const d = new Date(ms);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/** Agregasi candle (dipakai TF 1w/1M untuk sumber close harian). */
function aggregate(list: Candle[], tf: Timeframe): Candle[] {
  if (tf !== '1w' && tf !== '1M') return list;
  const buckets = new Map<number, Candle[]>();
  for (const c of list) {
    const key = tf === '1w' ? weekOf(c.time) : monthOf(c.time);
    const arr = buckets.get(key);
    if (arr) arr.push(c);
    else buckets.set(key, [c]);
  }
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  return keys.map((key) => {
    const arr = buckets.get(key)!;
    return makeCandle(arr[0].time, arr[0].open, Math.max(...arr.map((c) => c.high)), Math.min(...arr.map((c) => c.low)), arr[arr.length - 1].close, arr.reduce((s, c) => s + c.volume, 0), 0);
  });
}

// =========================================================================
// INTERVAL MAP PER BURSA
// =========================================================================

const TF_MAP: Record<FinSourceId, Partial<Record<Timeframe, string>> | null> = {
  okx: { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '2h': '2H', '4h': '4H', '6h': '6H', '12h': '12H', '1d': '1D', '3d': '3D', '1w': '1W', '1M': '1M' },
  bybit: { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '6h': '360', '12h': '720', '1d': 'D', '1w': 'W', '1M': 'M' },
  coinbase: { '1m': '60', '5m': '300', '15m': '900', '1h': '3600', '6h': '21600', '1d': '86400' },
  kraken: { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': '1440', '1w': '10080' },
  gate: { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h', '8h': '8h', '12h': '12h', '1d': '1d', '3d': '3d', '1w': '7d', '1M': '30d' },
  bitget: { '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '6h': '6H', '12h': '12H', '1d': '1D', '3d': '3D', '1w': '1W', '1M': '1M' },
  kucoin: { '1m': '1min', '3m': '3min', '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1hour', '2h': '2hour', '4h': '4hour', '6h': '6hour', '8h': '8hour', '12h': '12hour', '1d': '1day', '1w': '1week' },
  coingecko: null,
  frankfurter: null,
  fawaz: null,
} as unknown as Record<FinSourceId, Partial<Record<Timeframe, string>> | null>;

const MAX_BARS: Partial<Record<FinSourceId, number>> = { okx: 300, bybit: 1000, coinbase: 300, kraken: 720, gate: 500, bitget: 200, kucoin: 800 };

// =========================================================================
// CANDLE ADAPTERS
// =========================================================================

type Raw = Record<string, unknown>;

async function fetchExchangeCandles(inst: FinInstrument, tf: Timeframe, limit: number): Promise<Candle[]> {
  const bar = TF_MAP[inst.sourceId]?.[tf];
  if (!bar) throw new FinFetchError(`Timeframe ${tf} tidak didukung untuk ${inst.symbol}`);
  const max = Math.min(limit, MAX_BARS[inst.sourceId] ?? 300);
  const enc = encodeURIComponent(inst.native);
  let raw: Raw;
  switch (inst.sourceId) {
    case 'okx': {
      raw = (await finGet('okx', `/market/candles?instId=${enc}&bar=${bar}&limit=${max}`, { ttlMs: 20_000 })) as Raw;
      const rows = (raw.data as string[][] | undefined) ?? [];
      return sortAscDedup(rows.map((r) => makeCandle(num(r[0]), num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]), num(r[7] ?? r[6]))));
    }
    case 'bybit': {
      raw = (await finGet('bybit', `/market/kline?category=spot&symbol=${enc}&interval=${bar}&limit=${max}`, { ttlMs: 20_000 })) as Raw;
      const list = ((raw.result as Raw | undefined)?.list as string[][] | undefined) ?? [];
      return sortAscDedup(list.map((r) => makeCandle(num(r[0]), num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]), num(r[6]))));
    }
    case 'coinbase': {
      const end = new Date();
      const start = new Date(end.getTime() - max * Number(bar) * 1000);
      raw = (await finGet('coinbase', `/products/${enc}/candles?granularity=${bar}&start=${start.toISOString()}&end=${end.toISOString()}`, { ttlMs: 20_000 })) as Raw;
      const rows = (raw as unknown as string[][]) ?? [];
      return sortAscDedup((rows ?? []).map((r) => makeCandle(num(r[0]) * 1000, num(r[3]), num(r[2]), num(r[1]), num(r[4]), num(r[5]), num(r[5]) * num(r[4]))));
    }
    case 'kraken': {
      raw = (await finGet('kraken', `/OHLC?pair=${enc}&interval=${bar}`, { ttlMs: 20_000 })) as Raw;
      const result = (raw.result as Record<string, unknown> | undefined) ?? {};
      const firstArrKey = Object.keys(result).find((k) => Array.isArray(result[k]));
      const rows = (firstArrKey ? (result[firstArrKey] as string[][]) : []) ?? [];
      return sortAscDedup(rows.map((r) => makeCandle(num(r[0]) * 1000, num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[6]), num(r[7]))));
    }
    case 'gate': {
      raw = (await finGet('gate', `/spot/candlesticks?currency_pair=${enc}&interval=${bar}&limit=${max}`, { ttlMs: 20_000 })) as Raw;
      const rows = (raw as unknown as string[][]) ?? [];
      return sortAscDedup(rows.map((r) => makeCandle(num(r[0]) * 1000, num(r[5]), num(r[3]), num(r[4]), num(r[2]), num(r[1]), num(r[1]))));
    }
    case 'bitget': {
      raw = (await finGet('bitget', `/api/v2/spot/market/candles?symbol=${enc}&granularity=${bar}&limit=${max}`, { ttlMs: 20_000 })) as Raw;
      const rows = (raw.data as string[][] | undefined) ?? [];
      return sortAscDedup(rows.map((r) => makeCandle(num(r[0]), num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]), num(r[6]))));
    }
    case 'kucoin': {
      raw = (await finGet('kucoin', `/api/v1/market/candles?type=${bar}&symbol=${enc}`, { ttlMs: 20_000 })) as Raw;
      // KuCoin: data = array langsung [time, open, close, high, low, volume, turnover]
      const rows = (raw.data as unknown as string[][]) ?? [];
      return sortAscDedup(rows.map((r) => makeCandle(num(r[0]) * 1000, num(r[1]), num(r[3]), num(r[4]), num(r[2]), num(r[5]), num(r[6]))));
    }
    default:
      throw new FinFetchError('Data candle tidak tersedia untuk aset ini');
  }
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);
}

async function fetchFxCandles(inst: FinInstrument, tf: Timeframe, limit: number): Promise<Candle[]> {
  const span = Math.max(60, Math.min(limit, 1600) * 1.4);
  const start = daysAgoIso(span);
  let times: number[] = [];
  let closes: number[] = [];
  if (inst.sourceId === 'frankfurter') {
    const from = inst.native.slice(0, 3);
    const to = inst.native.slice(3, 6);
    const raw = (await finGet('frankfurter', `/${start}..?base=${from}&symbols=${to}`, { ttlMs: 900_000 })) as Raw;
    const rates = (raw.rates as Raw) ?? {};
    const entries = Object.keys(rates).sort();
    times = entries.map((d) => new Date(`${d}T16:00:00Z`).getTime());
    // kunci rates Frankfurter UPPERCASE ("IDR") - terima kedua gaya secara defensif
    closes = entries.map((d) => num(((rates[d] as Raw)[to] ?? (rates[d] as Raw)[to.toLowerCase()])));
  } else if (inst.sourceId === 'fawaz') {
    // currency-api: satu file statis per tanggal di CDN (tanpa rate limit).
    // Series harian = N file `/currencies/<tanggal>/<from>.json` -> rates[to];
    // diambil paralel per batch agar load chart tetap cepat.
    const from = inst.native.slice(0, 3).toLowerCase();
    const to = inst.native.slice(3, 6).toLowerCase();
    const days = Math.min(60, Math.max(30, Math.ceil(limit * 1.4)));
    const dates: string[] = [];
    for (let i = days; i >= 0; i--) dates.push(daysAgoIso(i));
    const collected: Array<{ d: string; rate: number }> = [];
    const BATCH = 8;
    for (let i = 0; i < dates.length; i += BATCH) {
      const part = await Promise.all(dates.slice(i, i + BATCH).map(async (d) => {
        try {
          // historis currency-api = versi paket per tanggal:
          // /npm/@fawazahmed0/currency-api@<tanggal>/v1/currencies/<from>.json
          const raw = (await finGet('fawaz', `/npm/@fawazahmed0/currency-api@${d}/v1/currencies/${from}.json`, { ttlMs: 3_600_000 })) as Raw;
          const rate = num(((raw[from] as Raw) ?? {})[to]);
          return { d, rate: Number.isFinite(rate) ? rate : NaN };
        } catch { return { d, rate: NaN }; }
      }));
      collected.push(...part);
    }
    const valid = collected.filter((e) => Number.isFinite(e.rate) && e.rate > 0);
    times = valid.map((e) => new Date(`${e.d}T16:00:00Z`).getTime());
    closes = valid.map((e) => e.rate);
  } else if (inst.sourceId === 'coingecko') {
    const days = Math.min(365, Math.max(limit, 60));
    const raw = (await finGet('coingecko', `/coins/${encodeURIComponent(inst.native)}/market_chart?vs_currency=usd&days=${days}&interval=daily`, { ttlMs: 900_000 })) as Raw;
    const prices = (raw.prices as Array<[number, number]>) ?? [];
    times = prices.map((p) => Math.floor(p[0]));
    closes = prices.map((p) => num(p[1]));
  } else {
    throw new FinFetchError('Aset FX ini tidak dapat ditampilkan sebagai chart');
  }
  // buang hari non-finite, potong sesuai limit
  const pairs = times.map((t, i) => [t, closes[i]] as const).filter(([t, c]) => Number.isFinite(t) && Number.isFinite(c));
  const trimmed = pairs.slice(-Math.max(limit, 30));
  return aggregate(closeSeries(trimmed.map(([t]) => t), trimmed.map(([, c]) => c)), tf);
}

export async function fetchFinCandles(inst: FinInstrument, tf: Timeframe, limit = 300): Promise<Candle[]> {
  if (!inst.tfs.includes(tf)) throw new FinFetchError(`Timeframe ${tf} tidak tersedia untuk ${inst.symbol}`);
  if (inst.seriesKind === 'close') return fetchFxCandles(inst, tf, limit);
  return fetchExchangeCandles(inst, tf, limit);
}

// =========================================================================
// QUOTE (harga terkini per sumber)
// =========================================================================

export interface FinQuote { price: number; changePct?: number; }

export async function fetchFinQuote(inst: FinInstrument): Promise<FinQuote> {
  const enc = encodeURIComponent(inst.native);
  switch (inst.sourceId) {
    case 'okx': {
      const raw = (await finGet('okx', `/market/ticker?instId=${enc}`, { ttlMs: 4_000 })) as Raw;
      return { price: num(((raw.data as Array<Raw>) ?? [])[0]?.last) };
    }
    case 'bybit': {
      const raw = (await finGet('bybit', `/market/tickers?category=spot&symbol=${enc}`, { ttlMs: 4_000 })) as Raw;
      const item = ((raw.result as Raw | undefined)?.list as Array<Raw> | undefined)?.[0];
      return { price: num(item?.lastPrice) };
    }
    case 'coinbase': {
      const raw = (await finGet('coinbase', `/products/${enc}/ticker`, { ttlMs: 4_000 })) as Raw;
      return { price: num(raw.price) };
    }
    case 'kraken': {
      const raw = (await finGet('kraken', `/Ticker?pair=${enc}`, { ttlMs: 4_000 })) as Raw;
      const result = (raw.result as Record<string, unknown> | undefined) ?? {};
      const k = Object.keys(result)[0];
      const entry = (result[k] as Record<string, unknown>) ?? {};
      const lastTrade = (entry.c as string[] | undefined)?.[0];
      return { price: num(lastTrade) };
    }
    case 'gate': {
      const raw = (await finGet('gate', `/spot/tickers?currency_pair=${enc}`, { ttlMs: 4_000 })) as Raw;
      return { price: num((raw as unknown as Array<Raw>)?.[0]?.last) };
    }
    case 'bitget': {
      const raw = (await finGet('bitget', `/api/v2/spot/market/tickers?symbol=${enc}`, { ttlMs: 4_000 })) as Raw;
      return { price: num(((raw.data as Array<Raw>) ?? [])[0]?.lastPr) };
    }
    case 'kucoin': {
      const raw = (await finGet('kucoin', `/api/v1/market/orderbook/level1?symbol=${enc}`, { ttlMs: 4_000 })) as Raw;
      return { price: num((raw.data as Raw | undefined)?.price) };
    }
    case 'coinpaprika': {
      const raw = (await finGet('coinpaprika', `/tickers/${enc}`, { ttlMs: 30_000 })) as Raw;
      const usd = (raw.quotes as Raw | undefined)?.USD as Raw | undefined;
      return { price: num(usd?.price), changePct: num(usd?.percent_change_24h) };
    }
    case 'frankfurter': {
      const from = inst.native.slice(0, 3);
      const to = inst.native.slice(3, 6);
      const raw = (await finGet('frankfurter', `/latest?base=${from}&symbols=${to}`, { ttlMs: 900_000 })) as Raw;
      const rates = (raw.rates as Raw) ?? {};
      // kunci rates Frankfurter UPPERCASE ("IDR") - terima kedua gaya secara defensif
      const rate = num(rates[to] ?? rates[to.toLowerCase()]);
      return { price: rate };
    }
    case 'fawaz': {
      // native = FROM+TO (mis. USDIDR): harga 1 FROM dalam TO, searah Frankfurter.
      const from = inst.native.slice(0, 3).toLowerCase();
      const to = inst.native.slice(3, 6).toLowerCase();
      const raw = (await finGet('fawaz', `/npm/@fawazahmed0/currency-api@latest/v1/currencies/${from}.json`, { ttlMs: 3_600_000 })) as Raw;
      const rate = num(((raw[from] as Raw) ?? {})[to]);
      return { price: rate };
    }
    case 'coingecko': {
      const raw = (await finGet('coingecko', `/simple/price?ids=${enc}&vs_currencies=usd&include_24hr_change=true`, { ttlMs: 30_000 })) as Raw;
      const entry = (raw[inst.native] as Raw | undefined) ?? {};
      return { price: num(entry.usd), changePct: num(entry.usd_24h_change) };
    }
    default:
      throw new FinFetchError('Quote tidak tersedia untuk aset ini');
  }
}

export { FIN_SOURCE_BY_ID };
