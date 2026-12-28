/**
 * Deddy ST — DataProvider Vela kustom yang menjembatani perpustakaan finansial
 * terminal (17 penyedia data: OKX, Bybit, Kraken, Gate, Bitget, KuCoin,
 * CoinGecko, Frankfurter/ECB, fawazahmed0 FX, dst.) ke chart Vela.
 *
 * Mengikuti kontrak DataProvider Vela (getBars wajib; sisanya opsional dan
 * chart menurun dengan anggun bila absen). Tanpa `subscribe`, chart Vela
 * mem-polling getBars sendiri — cukup untuk sumber referensi/harian.
 */

import {
  DataUnavailableError,
  type BarRange,
  type DataProvider,
  type OHLCV,
  type ProviderCapabilities,
  type ProviderInfo,
  type SymbolDescriptor,
  type SymbolInfo,
} from '@luxalgo/vela';
import { fetchFinCandles } from '../services/financialAdapters';
import {
  findFinInstrument,
  listFinInstruments,
  type FinInstrument,
  type FinSourceId,
} from '../services/financialSources';
import { terminalTfToVela, velaTfToTerminal } from './marketMap';
import { type Timeframe } from '../types/market';

/** Sumber finansial yang bisa di-chart (chartable) di jembatan ini. */
const BRIDGED_SOURCES: readonly FinSourceId[] = [
  'okx',
  'bybit',
  'kraken',
  'gate',
  'bitget',
  'kucoin',
  'coingecko',
  'frankfurter',
  'fawaz',
];

const DEFAULT_BARS = 500;
const MAX_BARS = 1000;

/** Timeframe chartable per sumber (dari FinInstrument.tfs). */
function finestVelaTf(inst: FinInstrument): string {
  const sorted = [...inst.tfs].sort((a, b) => tfMinutes(a) - tfMinutes(b));
  return terminalTfToVela(sorted[0] ?? '1d');
}

function tfMinutes(tf: Timeframe): number {
  const table: Record<Timeframe, number> = {
    '1s': 1 / 60,
    '1m': 1,
    '3m': 3,
    '5m': 5,
    '15m': 15,
    '30m': 30,
    '1h': 60,
    '2h': 120,
    '4h': 240,
    '6h': 360,
    '8h': 480,
    '12h': 720,
    '1d': 1440,
    '3d': 4320,
    '1w': 10080,
    '1M': 43200,
  };
  return table[tf] ?? 1440;
}

function sortAscDedup(bars: OHLCV[]): OHLCV[] {
  bars.sort((a, b) => a.time - b.time);
  return bars.filter((b, i) => i === 0 || b.time !== bars[i - 1]!.time);
}

export class DeddyFinancialProvider implements DataProvider {
  info(): ProviderInfo {
    const capabilities: ProviderCapabilities = {
      enumerate: true,
      stream: false,
      symbolInfo: true,
    };
    return {
      name: 'deddy',
      displayName: 'Deddy ST Data (17 sumber)',
      requiresApiKey: false,
      supportedTimeframes: ['1', '15', '60', '240', 'D', 'W', 'M'],
      capabilities,
    };
  }

  async getBars(ticker: string, timeframe: string, range: BarRange): Promise<OHLCV[]> {
    const inst = resolveBridgedTicker(ticker);
    if (!inst) return [];

    const limit = Math.min(Math.max(range.limit ?? DEFAULT_BARS, 10), MAX_BARS);

    // Jembatan ini hanya menyajikan jendela TERBARU dari sumbernya; paging
    // mundur (range.from) dibiarkan berakhir dengan anggun (history selesai).
    if (range.from != null) return [];

    // Kontrak Vela: timeframe yang tidak dilayani simbol = REFUSAL (bukan jawaban
    // kosong) — chart lalu berhenti memuat dan memakai `default`/`finest` kita.
    const appTf = velaTfToTerminal(timeframe);
    if (!inst.tfs.includes(appTf)) {
      const sorted = [...inst.tfs].sort((a, b) => tfMinutes(a) - tfMinutes(b));
      const finest = terminalTfToVela(sorted[0] ?? '1d');
      const preferred = inst.tfs.includes('1d') ? 'D' : finest;
      throw new DataUnavailableError({ reason: 'timeframe', finest, default: preferred });
    }

    try {
      const candles = await fetchFinCandles(inst, appTf, limit);
      let bars: OHLCV[] = candles.map((c) => ({
        time: Number(c.time),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: Number(c.volume) || 0,
      }));
      if (range.to != null) bars = bars.filter((b) => b.time <= range.to!);
      return sortAscDedup(bars);
    } catch {
      return [];
    }
  }

  async getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
    const inst = resolveBridgedTicker(ticker);
    if (!inst) return undefined;
    const list = [...new Set(inst.tfs.map((tf) => terminalTfToVela(tf)))];
    const info: SymbolInfo = {
      ticker,
      description: inst.name,
      type: inst.seriesKind === 'close' ? 'forex' : 'crypto',
      currency: inst.quote,
      timezone: 'Etc/UTC',
      timeframes: {
        finest: finestVelaTf(inst),
        default: terminalTfToVela(inst.tfs.includes('1d') ? '1d' : (inst.tfs[0] ?? '1d')),
        list,
      },
    };
    if (inst.seriesKind === 'close') {
      // Satu nilai per bar (kurs harian): gambar sebagai garis, volume kosong.
      info.ohlc = false;
      info.volume = false;
    }
    return info;
  }

  async listSymbols(): Promise<SymbolDescriptor[]> {
    const out: SymbolDescriptor[] = [];
    for (const sourceId of BRIDGED_SOURCES) {
      for (const inst of listFinInstruments(sourceId)) {
        out.push({
          ticker: `${inst.sourceId}.${inst.native}`,
          description: `${inst.name}`,
          type: inst.seriesKind === 'close' ? 'forex' : 'crypto',
          prefix: 'DEDDY',
        });
      }
    }
    return out;
  }
}

/** "okx.BTC-USDT" → FinInstrument dari perpustakaan finansial terminal. */
export function resolveBridgedTicker(ticker: string): FinInstrument | null {
  const dotIdx = ticker.indexOf('.');
  if (dotIdx <= 0) return null;
  const sourceId = ticker.slice(0, dotIdx) as FinSourceId;
  const native = ticker.slice(dotIdx + 1);
  return findFinInstrument(sourceId, native) ?? null;
}
