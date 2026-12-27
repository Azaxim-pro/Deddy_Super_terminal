import { UTCTimestamp } from 'lightweight-charts';

export type MarketType = 'spot' | 'futures';

export type Timeframe =
  | '1s'
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '1h'
  | '2h'
  | '4h'
  | '6h'
  | '8h'
  | '12h'
  | '1d'
  | '3d'
  | '1w'
  | '1M';

export interface Candle {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  /** Provenance of volume. Tick volume is activity count, not traded units. */
  volumeKind?: 'trade' | 'tick' | 'none';
  closeTimeMs?: number;
}

export interface SymbolAsset {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  market: MarketType;
  pricePrecision: number;
  tickSize: number;
  lastPrice: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  quoteVolume: number;
  quoteVolumeUsd?: number;
  volume: number;
}

export interface LiveTicker {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
}

export interface CandleColorConfig {
  upColor: string;
  downColor: string;
  wickUpColor: string;
  wickDownColor: string;
  borderUpColor: string;
  borderDownColor: string;
}

export const DEFAULT_CANDLE_COLORS: CandleColorConfig = {
  upColor: '#48A58F',
  downColor: '#C8757E',
  wickUpColor: '#73B8A8',
  wickDownColor: '#D18B91',
  borderUpColor: '#48A58F',
  borderDownColor: '#C8757E',
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function pickValidHex(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (HEX_COLOR_RE.test(trimmed)) return trimmed.toUpperCase();
  }
  return fallback;
}

export function sanitizeCandleColors(raw: unknown): CandleColorConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CANDLE_COLORS };
  }
  const obj = raw as Record<string, unknown>;
  // One-time visual migration: replace the previous built-in neon palette,
  // while preserving every genuinely customized user palette.
  const isLegacyBuiltInPalette =
    obj.upColor === '#10B981' &&
    obj.downColor === '#EF4444' &&
    obj.wickUpColor === '#34D399' &&
    obj.wickDownColor === '#F87171' &&
    obj.borderUpColor === '#10B981' &&
    obj.borderDownColor === '#EF4444';
  if (isLegacyBuiltInPalette) return { ...DEFAULT_CANDLE_COLORS };

  const upColor = pickValidHex(obj.upColor, DEFAULT_CANDLE_COLORS.upColor);
  const downColor = pickValidHex(obj.downColor, DEFAULT_CANDLE_COLORS.downColor);
  const wickUpColor = pickValidHex(obj.wickUpColor, upColor);
  const wickDownColor = pickValidHex(obj.wickDownColor, downColor);
  const borderUpColor = pickValidHex(obj.borderUpColor, upColor);
  const borderDownColor = pickValidHex(obj.borderDownColor, downColor);

  return {
    upColor,
    downColor,
    wickUpColor,
    wickDownColor,
    borderUpColor,
    borderDownColor,
  };
}
