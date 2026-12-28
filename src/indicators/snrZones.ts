/**
 * Support & Resistance – 10 Zona (500 Candle) – engine deterministik.
 *
 * Aturan tetap (tidak dapat diubah user, sesuai spesifikasi):
 *  - Riwayat dipakai: 500 candle closed terakhir (SNR_HISTORY_LIMIT).
 *  - Jumlah zona S/R: tepat 10 (SNR_ZONE_COUNT).
 *  - 500 candle dibagi rata: 10 segmen × 50 candle per segmen.
 *  - Setiap segmen menghasilkan satu zona: low = lowest low segmen,
 *    high = highest high segmen.
 *  - Box zona digambar pada 45 bar pertama segmennya; 5 bar terakhir
 *    menjadi gap. Gap antar zona selalu sama lebar (5 bar), termasuk
 *    gap terakhir di ujung kanan chart.
 *
 * Zona murni deskriptif (level historis), bukan sinyal trading.
 */

import type { Candle } from '../types/market';

/** Riwayat candle yang dipakai: 500 candle terakhir. */
export const SNR_HISTORY_LIMIT = 500;

/** Jumlah zona support & resistance yang dihasilkan. */
export const SNR_ZONE_COUNT = 10;

/** Panjang segmen saat riwayat penuh: 500 / 10 = 50 candle per zona. */
export const SNR_SEGMENT_BARS_FULL = SNR_HISTORY_LIMIT / SNR_ZONE_COUNT;

/** Lebar box zona saat riwayat penuh (45 bar), sisanya gap. */
export const SNR_ZONE_BARS_FULL = 45;

/** Lebar gap antar zona saat riwayat penuh (5 bar) — sama untuk semua zona. */
export const SNR_GAP_BARS_FULL = SNR_SEGMENT_BARS_FULL - SNR_ZONE_BARS_FULL;

/** Porsi gap terhadap segmen (10%) dipakai bila candle kurang dari 500. */
const GAP_FRACTION = SNR_GAP_BARS_FULL / SNR_SEGMENT_BARS_FULL;

export type SnrZoneRole = 'support' | 'resistance' | 'neutral';

export interface SnrZoneParams {
  snrSupportColor: string;
  snrResistanceColor: string;
  snrNeutralColor: string;
  snrZoneFillTransparency: number;
  snrZoneBorderTransparency: number;
  snrZoneBorderWidth: number;
}

export const DEFAULT_SNR_PARAMS: Readonly<SnrZoneParams> = Object.freeze({
  snrSupportColor: '#2FBF8F',
  snrResistanceColor: '#E3566B',
  snrNeutralColor: '#8A93A6',
  snrZoneFillTransparency: 80,
  snrZoneBorderTransparency: 58,
  snrZoneBorderWidth: 1,
});

export interface SnrZone {
  id: string;
  /** Posisi zona terhadap harga close candle terakhir (dipakai untuk warna). */
  role: SnrZoneRole;
  low: number;
  high: number;
  /** Segmen sumber (index candle dalam window, inklusif). */
  segmentStart: number;
  segmentEnd: number;
  /** Index box zona dalam window (inklusif): 45 bar pertama segmen. */
  startIndex: number;
  endIndex: number;
  /** Waktu (epoch detik) bar pertama & terakhir box zona. */
  startTime: number;
  endTime: number;
}

export interface SnrZonesResult {
  config: SnrZoneParams;
  zones: SnrZone[];
  /** Jumlah candle yang benar-benar dipakai (≤ 500). */
  windowBars: number;
  /** Panjang segmen efektif (50 bila riwayat penuh). */
  segmentBars: number;
  /** Lebar gap efektif antar zona (5 bila riwayat penuh). */
  gapBars: number;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function hexColor(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.trim())) return raw.trim();
  return fallback;
}

function sanitizeParams(raw: Record<string, unknown> | undefined): SnrZoneParams {
  const p = raw ?? {};
  return {
    snrSupportColor: hexColor(p.snrSupportColor, DEFAULT_SNR_PARAMS.snrSupportColor),
    snrResistanceColor: hexColor(p.snrResistanceColor, DEFAULT_SNR_PARAMS.snrResistanceColor),
    snrNeutralColor: hexColor(p.snrNeutralColor, DEFAULT_SNR_PARAMS.snrNeutralColor),
    snrZoneFillTransparency: clampInt(p.snrZoneFillTransparency, 80, 0, 85),
    snrZoneBorderTransparency: clampInt(p.snrZoneBorderTransparency, 58, 0, 85),
    snrZoneBorderWidth: clampInt(p.snrZoneBorderWidth, 1, 1, 4),
  };
}

/**
 * Hitung 10 zona Support & Resistance dari 500 candle terakhir.
 * Kalkulasi hanya memakai data OHLC; zona tidak berubah intrabar karena
 * pemanggil (chart klasik) hanya mengumpan candle yang sudah close.
 */
export function computeSnrZones(
  candles: readonly Candle[],
  params: Record<string, unknown> | undefined,
): SnrZonesResult {
  const config = sanitizeParams(params);

  if (candles.length === 0) {
    return { config, zones: [], windowBars: 0, segmentBars: 0, gapBars: 0 };
  }

  const window = candles.slice(-SNR_HISTORY_LIMIT);
  const windowBars = window.length;
  const segmentBars = Math.max(1, Math.floor(windowBars / SNR_ZONE_COUNT));
  const gapBars = Math.max(1, Math.round(segmentBars * GAP_FRACTION));
  const zoneBars = Math.max(1, segmentBars - gapBars);

  // Role warna dinilai terhadap close candle terakhir dari window (closed).
  const lastClose = window[windowBars - 1].close;

  const zones: SnrZone[] = [];
  for (let i = 0; i < SNR_ZONE_COUNT; i += 1) {
    const segmentStart = i * segmentBars;
    // Segmen terakhir menyerap sisa candle agar window tetap terbagi rata.
    const segmentEnd = i === SNR_ZONE_COUNT - 1 ? windowBars - 1 : segmentStart + segmentBars - 1;
    if (segmentStart > segmentEnd) break;

    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (let j = segmentStart; j <= segmentEnd; j += 1) {
      const bar = window[j];
      if (isFiniteNum(bar.low) && bar.low < low) low = bar.low;
      if (isFiniteNum(bar.high) && bar.high > high) high = bar.high;
    }
    if (!Number.isFinite(low) || !Number.isFinite(high)) continue;

    const startIndex = segmentStart;
    const endIndex = Math.min(segmentStart + zoneBars - 1, segmentEnd);
    const startBar = window[startIndex];
    const endBar = window[endIndex];

    const role: SnrZoneRole =
      low > lastClose ? 'resistance' : high < lastClose ? 'support' : 'neutral';

    zones.push({
      id: `snr-${i + 1}`,
      role,
      low,
      high,
      segmentStart,
      segmentEnd,
      startIndex,
      endIndex,
      startTime: Number(startBar.time),
      endTime: Number(endBar.time),
    });
  }

  return { config, zones, windowBars, segmentBars, gapBars };
}
