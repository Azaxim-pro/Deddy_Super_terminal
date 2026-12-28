/**
 * Deddy ST — pemetaan pasar antara state terminal (symbol/market/timeframe)
 * dan market Vela (@luxalgo/vela).
 *
 * Aturan Vela: timeframe angka polos = MENIT ('60' = 1 jam), 'D'/'W'/'M' =
 * hari/minggu/bulan. BinanceProvider bawaan melayani 1/3/5/15/30/45/60/120/180/240
 * menit + D/W/M, dan meng-agregasi menit lain (mis. 360 = 6 jam, 4320 = 3 hari).
 */

import { findFinInstrument, type FinInstrument } from '../services/financialSources';
import { type MarketType, type Timeframe } from '../types/market';

/** Prefix routing chart Vela untuk instrument dari perpustakaan finansial terminal. */
export const DEDDY_PROVIDER_PREFIX = 'DEDDY';
/** Nama registrasi provider finansial Deddy pada chart Vela. */
export const DEDDY_PROVIDER_NAME = 'deddy';

/** Timeframe terminal → timeframe Vela. */
const TF_TO_VELA: Record<Timeframe, string> = {
  '1s': '1', // Vela tidak punya bar detik — pakai 1 menit terdekat
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '4h': '240',
  '6h': '360',
  '8h': '480',
  '12h': '720',
  '1d': 'D',
  '3d': '4320', // agregasi 6 x 12 jam = tepat 3 hari
  '1w': 'W',
  '1M': 'M',
};

/** Timeframe Vela → timeframe terminal. */
const VELA_TO_TF: Record<string, Timeframe> = (() => {
  const out: Record<string, Timeframe> = {};
  (Object.keys(TF_TO_VELA) as Timeframe[]).forEach((tf) => {
    const vela = TF_TO_VELA[tf];
    if (out[vela] == null) out[vela] = tf;
  });
  // alias umum Vela
  out['1h'] = '1h';
  out['4h'] = '4h';
  out['1d'] = '1d';
  out['1w'] = '1w';
  return out;
})();

export function terminalTfToVela(tf: Timeframe): string {
  return TF_TO_VELA[tf] ?? '15';
}

export function velaTfToTerminal(velaTf: string): Timeframe {
  const raw = String(velaTf).trim();
  if (VELA_TO_TF[raw]) return VELA_TO_TF[raw];
  if (/^\d+$/.test(raw)) {
    const minutes = parseInt(raw, 10);
    if (minutes <= 1) return '1m';
    if (minutes <= 3) return '3m';
    if (minutes <= 5) return '5m';
    if (minutes <= 15) return '15m';
    if (minutes <= 30) return '30m';
    if (minutes <= 60) return '1h';
    if (minutes <= 120) return '2h';
    if (minutes <= 240) return '4h';
    if (minutes <= 360) return '6h';
    if (minutes <= 480) return '8h';
    if (minutes <= 720) return '12h';
    if (minutes <= 1440) return '1d';
    if (minutes <= 4320) return '3d';
    if (minutes <= 10080) return '1w';
    return '1M';
  }
  const upper = raw.toUpperCase();
  if (upper === '1D' || upper === 'D') return '1d';
  if (upper === 'W') return '1w';
  if (upper === 'M' || upper === '1M') return '1M';
  return '15m';
}

/**
 * State terminal → market Vela.
 * - Crypto spot  : `BTCUSDT`  (rute ke provider pertama = binance, spot)
 * - Crypto perp  : `BTCUSDT.P` (futures Binance)
 * - Coinbase src : `COINBASE:BTC-USD` (provider bawaan Coinbase)
 * - Sumber lain  : `DEDDY:<sourceId>.<native>` (provider finansial Deddy)
 */
export function toVelaMarket(
  symbol: string,
  market: MarketType,
  finInstrument: FinInstrument | null,
): { symbol: string; timeframe?: string } {
  if (finInstrument) {
    if (finInstrument.sourceId === 'coinbase') {
      return { symbol: `COINBASE:${finInstrument.native}` };
    }
    return {
      symbol: `${DEDDY_PROVIDER_PREFIX}:${finInstrument.sourceId}.${finInstrument.native}`,
    };
  }
  const clean = symbol.trim().toUpperCase();
  return market === 'futures' ? { symbol: `${clean}.P` } : { symbol: clean };
}

export interface TerminalMarketRef {
  symbol: string;
  market: MarketType;
  timeframe: Timeframe;
  finInstrument: FinInstrument | null;
}

/** Market Vela → state terminal (untuk sinkronisasi balik saat user pindah simbol di chart). */
export function fromVelaMarket(velaSymbol: string): TerminalMarketRef | null {
  const raw = String(velaSymbol || '').trim();
  if (!raw) return null;

  const colonIdx = raw.indexOf(':');
  const prefix = colonIdx > 0 ? raw.slice(0, colonIdx).toUpperCase() : '';
  const rest = colonIdx > 0 ? raw.slice(colonIdx + 1) : raw;

  if (prefix === DEDDY_PROVIDER_PREFIX) {
    // "okx.BTC-USDT" → sumber okx, simbol native BTC-USDT
    const dotIdx = rest.indexOf('.');
    if (dotIdx > 0) {
      const sourceId = rest.slice(0, dotIdx);
      const native = rest.slice(dotIdx + 1);
      const inst = findFinInstrument(sourceId as never, native);
      if (inst) {
        return { symbol: inst.symbol, market: 'spot', timeframe: '15m', finInstrument: inst };
      }
    }
    return null;
  }

  if (prefix === 'COINBASE') {
    const inst = findFinInstrument('coinbase', rest);
    if (inst) {
      return { symbol: inst.symbol, market: 'spot', timeframe: '15m', finInstrument: inst };
    }
    return null;
  }

  // Binance: BINANCE:BTCUSDT.P / BTCUSDT.P / BTCUSDT
  let ticker = rest;
  if (ticker.toUpperCase().startsWith('BINANCE:')) ticker = ticker.slice('BINANCE:'.length);
  const isPerp = ticker.toUpperCase().endsWith('.P');
  if (isPerp) ticker = ticker.slice(0, -2);
  ticker = ticker.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!ticker) return null;
  return { symbol: ticker, market: isPerp ? 'futures' : 'spot', timeframe: '15m', finInstrument: null };
}
