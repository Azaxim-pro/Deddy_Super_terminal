/**
 * Support & Resistance – 10 Zona (500 Candle) – modul adapter kompatibilitas.
 *
 * Indikator `market_structure_smc` kini murni Support & Resistance. Engine SMC
 * lama (struktur pasar, BOS/CHoCH, Order Block/Breaker, lifecycle Supply/Demand,
 * EQH/EQL liquidity pools, FVG) telah digantikan engine `./snrZones`:
 *   - Riwayat: 500 candle closed terakhir, dibagi rata 10 segmen (50 candle/zona).
 *   - Setiap segmen menghasilkan satu zona: lowest low – highest high segmen.
 *   - Box zona digambar 45 bar pertama segmennya; gap antar zona 5 bar, ukuran
 *     gap sama semua (termasuk gap terakhir di ujung kanan chart).
 *
 * Modul ini mempertahankan seluruh tipe & signature lama sehingga aplikasi
 * (TerminalChart, primitive, bridge Vela, validasi, penyimpanan) tetap berjalan
 * tanpa perubahan: zona S/R dipetakan ke bentuk PriceZone berstatus 'expired'
 * sehingga primitive menggambar box berbatas [segmentStart .. segmentStart+45].
 * Adapter sengaja menang atas parameter SMC lama yang tidak lagi relevan
 * (maxZoneAge & visualPadding dipaksa sesuai aturan baru).
 */

import type { Candle } from '../types/market';
import { computeSnrZones } from './snrZones';

/** Riwayat kini 500 candle (sebelumnya 350 pada engine SMC). */
export const SMC_HISTORY_LIMIT = 500;

export type Direction = "bullish" | "bearish";
export type MarketTrend = Direction | "neutral";
export type StructureKind = "BOS" | "CHoCH" | "INITIAL_BREAK";
export type ZoneKind = "order-block" | "breaker-block" | "demand" | "supply" | "fair-value-gap";
export type ZoneStatus =
  | "active"
  | "touched"
  | "mitigated"
  | "invalidated"
  | "expired";
export type StructureLineKind = "swing-high" | "swing-low";
export type SignalKind =
  | "structure-break"
  | "order-block-created"
  | "breaker-formed"
  | "breaker-rejection"
  | "zone-created"
  | "zone-touched"
  | "zone-mitigated"
  | "zone-invalidated"
  | "zone-expired"
  | "fvg-created"
  | "liquidity-sweep"
  | "internal-structure-break"
  | "late-pivot-break";

export interface OHLCVBar {
  /** Unix timestamp in seconds, matching the application Candle contract. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Volume units must remain homogeneous inside each relative-volume comparison. */
  volumeKind?: 'trade' | 'tick' | 'none' | 'unknown';
}

export interface IndicatorConfig {
  /** Bars to the left of a candidate pivot. */
  swingLeft: number;
  /** Bars to the right required to confirm a pivot. */
  swingRight: number;
  atrPeriod: number;
  /** Close distance beyond a swing level, expressed in ATR. */
  breakBufferAtr: number;
  /** Minimum true-range expansion for a displacement candle. */
  displacementAtr: number;
  /** Minimum candle-body / high-low ratio for displacement. */
  minBodyFraction: number;
  /** Search depth for an OB origin candle. */
  obLookback: number;
  /** Maximum bars between opposing candle and displacement candle. */
  obMaxDisplacementBars: number;
  baseMinBars: number;
  baseMaxBars: number;
  /** Maximum base height divided by mean ATR of the base. */
  baseRangeAtr: number;
  /** Maximum mean body fraction for a base. */
  baseMaxAvgBodyFraction: number;
  /** Additional ATR distance required to invalidate a zone. */
  zoneInvalidationBufferAtr: number;
  /** Penetration depth (0..1) at which a zone is considered mitigated. */
  mitigationDepth: number;
  /** Maximum age of a zone in bars. */
  maxZoneAge: number;
  /** Maximum retained core zones (OB / breaker / demand / supply). */
  maxZones: number;
  /** Maximum retained FVG zones, tracked independently from core zones. */
  maxFvgZones: number;
  /** Minimum fair-value-gap height relative to ATR. */
  minimumFvgAtr: number;
  /** Minimum quality score for newly created zones (0..100). */
  minimumZoneQuality: number;
  /** EQH/EQL pool lifetime, measured from pool formation. */
  maxLiquidityPoolAge: number;
  /** Maximum pivot-origin separation for pairing equal highs/lows. */
  maxPivotPairDistance: number;
  /** ATR-scaled tolerance used to pair equal pivots. */
  equalLevelToleranceAtr: number;
  /** ATR-scaled wick penetration required to consume/sweep liquidity. */
  liquiditySweepBufferAtr: number;
  /** Independent internal-structure pivot left/right lengths. */
  internalSwingLeft: number;
  internalSwingRight: number;
  /** Feature switches from SMC PRO – Smart Money Structure v17.2. */
  showFvg: boolean;
  showInternalStructure: boolean;
  showLiquidityLevels: boolean;
  showStructureLevels: boolean;
  anchorSwingLinesAtPivot: boolean;
  /** Maximum swing structure lines retained per side. */
  retainedStructureLines: number;
  /** Liquid Glass style controls use transparency percentages, not opacity fractions. */
  zoneFillTransparency: number;
  zoneBorderTransparency: number;
  structureLineTransparency: number;
  liquidityLineTransparency: number;
  zoneBorderWidth: number;
  /** Minimum overlap ratio used to suppress duplicate same-kind zones. */
  dedupeOverlap: number;
  /** Explicit volume provenance; Unknown is diagnostic and never receives a definitive grade. */
  volumeMode: SmcVolumeMode;
  /** Display-only height padding on each side of a zone. */
  visualPadding: number;
}

export const DEFAULT_CONFIG: Readonly<IndicatorConfig> = Object.freeze({
  swingLeft: 3,
  swingRight: 3,
  atrPeriod: 14,
  breakBufferAtr: 0.05,
  displacementAtr: 1.25,
  minBodyFraction: 0.60,
  obLookback: 30,
  obMaxDisplacementBars: 5,
  baseMinBars: 2,
  baseMaxBars: 6,
  baseRangeAtr: 1.25,
  baseMaxAvgBodyFraction: 0.55,
  zoneInvalidationBufferAtr: 0.05,
  mitigationDepth: 0.50,
  maxZoneAge: 349,
  maxZones: 80,
  maxFvgZones: 30,
  minimumFvgAtr: 0.05,
  minimumZoneQuality: 0,
  maxLiquidityPoolAge: 150,
  maxPivotPairDistance: 150,
  equalLevelToleranceAtr: 0.10,
  liquiditySweepBufferAtr: 0.03,
  internalSwingLeft: 2,
  internalSwingRight: 2,
  showFvg: true,
  showInternalStructure: true,
  showLiquidityLevels: true,
  showStructureLevels: true,
  anchorSwingLinesAtPivot: false,
  retainedStructureLines: 120,
  zoneFillTransparency: 80,
  zoneBorderTransparency: 58,
  structureLineTransparency: 40,
  liquidityLineTransparency: 45,
  zoneBorderWidth: 1,
  dedupeOverlap: 0.65,
  volumeMode: 'Unknown',
  visualPadding: 0.40,
});

export interface ConfirmedPivot {
  id: string;
  kind: StructureLineKind;
  price: number;
  pivotIndex: number;
  pivotTime: number;
  confirmedIndex: number;
  confirmedTime: number;
}

export interface StructureEvent {
  id: string;
  kind: StructureKind;
  direction: Direction;
  level: number;
  levelIndex: number;
  index: number;
  time: number;
  priorTrend: MarketTrend;
  newTrend: Direction;
  close: number;
}

export interface StructureLine {
  id: string;
  kind: StructureLineKind;
  price: number;
  startIndex: number;
  startTime: number;
  confirmedIndex: number;
  confirmedTime: number;
  endIndex: number | null;
  endTime: number | null;
  endReason: "broken" | "superseded" | null;
}

export type ZoneStrengthClass = 'strong' | 'moderate' | 'weak' | 'insufficient';
export type ZoneStrengthStage = 'formation-only' | 'follow-through';
export type ZoneVolumeBasis = 'trade' | 'tick' | 'unknown' | 'none';
export type SmcVolumeMode = 'Unknown' | 'Trade Volume' | 'Tick Volume' | 'No Volume';

/**
 * Evidence scores are normalized 0..100 diagnostics, not probabilities.
 * confidence reflects feature coverage / sample availability, not statistical
 * confidence that price will respect a zone.
 */
export interface ZoneStrengthSnapshot {
  score: number | null;
  momentumScore: number | null;
  volumeScore: number | null;
  priceActionScore: number | null;
  volumeRatio: number | null;
  momentumAtr: number | null;
  directionalEfficiency: number | null;
  favorableExcursionAtr: number | null;
  adversePenetration: number | null;
  currentDistanceAtr: number | null;
  sampleBars: number;
  volumeSamples: number;
  volumeBasis: ZoneVolumeBasis;
  confidence: number;
}

export interface ZoneStrength {
  formation: ZoneStrengthSnapshot;
  followThrough: ZoneStrengthSnapshot;
  overallScore: number | null;
  classification: ZoneStrengthClass;
  stage: ZoneStrengthStage;
  confidence: number;
  updatedAt: number;
}

export interface PriceZone {
  id: string;
  /** Pine v17.2 deterministic formation-quality score (0..100), not a probability. */
  qualityScore: number;
  kind: ZoneKind;
  direction: Direction;
  low: number;
  high: number;
  createdAt: number;
  createdTime: number;
  sourceIndex: number;
  sourceEndIndex: number;
  /** Impulse / failure candle used to score the zone at formation. */
  impulseIndex: number;
  strength: ZoneStrength;
  /** Preserved OB evidence after an OB converts into a breaker block. */
  priorStrength: ZoneStrength | null;
  status: ZoneStatus;
  touchedAt: number | null;
  mitigatedAt: number | null;
  invalidatedAt: number | null;
  /** Original order-block kind retained after conversion to a breaker. */
  convertedFrom: "bullish-order-block" | "bearish-order-block" | null;
  /** Diagnostic note; not a probability or trade-quality score. */
  note: string;
}

export interface IndicatorSignal {
  id: string;
  kind: SignalKind;
  index: number;
  time: number;
  direction: Direction | null;
  price: number;
  zoneId: string | null;
  message: string;
}

export interface LiquidityLevel {
  id: string;
  kind: "equal-high" | "equal-low";
  price: number;
  createdIndex: number;
  createdTime: number;
  firstPivotIndex: number;
  secondPivotIndex: number;
}

export interface InternalStructureEvent {
  id: string;
  kind: StructureKind;
  direction: Direction;
  level: number;
  index: number;
  time: number;
  priorTrend: MarketTrend;
  newTrend: Direction;
}

export interface IndicatorDiagnostics {
  inputBars: number;
  validAtrBars: number;
  confirmedPivots: number;
  structureEvents: number;
  zonesCreated: number;
  zonesConvertedToBreaker: number;
  fairValueGapsCreated: number;
  liquiditySweeps: number;
  internalStructureEvents: number;
  warnings: string[];
}

export interface IndicatorResult {
  config: IndicatorConfig;
  trend: MarketTrend;
  atr: Array<number | null>;
  pivots: ConfirmedPivot[];
  structureEvents: StructureEvent[];
  structureLines: StructureLine[];
  zones: PriceZone[];
  liquidityLevels: LiquidityLevel[];
  internalStructureEvents: InternalStructureEvent[];
  signals: IndicatorSignal[];
  diagnostics: IndicatorDiagnostics;
}


// ---------------------------------------------------------------------------
// Adapter Support & Resistance – 10 Zona
// ---------------------------------------------------------------------------

const neutralSnapshot = (): ZoneStrengthSnapshot => ({
  score: null,
  momentumScore: null,
  volumeScore: null,
  priceActionScore: null,
  volumeRatio: null,
  momentumAtr: null,
  directionalEfficiency: null,
  favorableExcursionAtr: null,
  adversePenetration: null,
  currentDistanceAtr: null,
  sampleBars: 0,
  volumeSamples: 0,
  volumeBasis: 'unknown',
  confidence: 0,
});

const neutralStrength = (): ZoneStrength => ({
  formation: neutralSnapshot(),
  followThrough: neutralSnapshot(),
  overallScore: null,
  classification: 'insufficient',
  stage: 'formation-only',
  confidence: 0,
  updatedAt: 0,
});

/**
 * Adapter for application candles: computes the 10 Support & Resistance zones
 * (500 candle history, equal 50-candle segments, uniform 5-bar gaps) and maps
 * them onto the legacy IndicatorResult/PriceZone contract.
 */
export function computeMarketStructureSmc(
  candles: readonly Candle[],
  overrides?: Partial<IndicatorConfig>,
): IndicatorResult {
  const snr = computeSnrZones(candles, overrides as Record<string, unknown> | undefined);
  const zoneBars = snr.segmentBars > 0 ? snr.segmentBars - snr.gapBars : 45;

  // Aturan baru menang: umur box & padding tak boleh diubah param SMC lama.
  const config: IndicatorConfig = {
    ...DEFAULT_CONFIG,
    ...(overrides ?? {}),
    maxZoneAge: Math.max(1, zoneBars - 1),
    visualPadding: 0,
  };

  const zones: PriceZone[] = snr.zones.map((zone, i) => ({
    id: zone.id,
    qualityScore: 100,
    kind: zone.role === 'support' ? 'demand' : zone.role === 'resistance' ? 'supply' : 'order-block',
    direction: zone.role === 'resistance' ? 'bearish' : 'bullish',
    low: zone.low,
    high: zone.high,
    createdAt: zone.segmentStart,
    createdTime: zone.startTime,
    sourceIndex: zone.segmentStart,
    sourceEndIndex: zone.segmentEnd,
    impulseIndex: zone.segmentStart,
    strength: neutralStrength(),
    priorStrength: null,
    status: 'expired',
    touchedAt: null,
    mitigatedAt: null,
    invalidatedAt: null,
    convertedFrom: null,
    note: `S/R zona ${i + 1} dari segmen candle ${zone.segmentStart}-${zone.segmentEnd}`,
  }));

  return {
    config,
    trend: 'neutral',
    atr: [],
    pivots: [],
    structureEvents: [],
    structureLines: [],
    zones,
    liquidityLevels: [],
    internalStructureEvents: [],
    signals: [],
    diagnostics: {
      inputBars: snr.windowBars,
      validAtrBars: 0,
      confirmedPivots: 0,
      structureEvents: 0,
      zonesCreated: zones.length,
      zonesConvertedToBreaker: 0,
      fairValueGapsCreated: 0,
      liquiditySweeps: 0,
      internalStructureEvents: 0,
      warnings: [],
    },
  };
}

/**
 * Calculate the indicator over a fully closed historical series.
 * Re-run after each completed candle for a simple deterministic update model.
 */
export function calculateMarketStructureIndicator(
  bars: readonly OHLCVBar[],
  overrides: Partial<IndicatorConfig> = {},
): IndicatorResult {
  return computeMarketStructureSmc(bars as unknown as readonly Candle[], overrides);
}

export interface OverlaySink {
  upsertHorizontalLine(item: {
    id: string;
    price: number;
    startTime: number;
    endTime: number | null;
    role: "swing-high" | "swing-low";
    label: string;
    broken: boolean;
  }): void;
  upsertPriceZone(item: {
    id: string;
    low: number;
    high: number;
    startTime: number;
    direction: Direction;
    kind: ZoneKind;
    status: ZoneStatus;
    strength: ZoneStrength;
  }): void;
  addMarker(item: {
    id: string;
    time: number;
    price: number;
    direction: Direction | null;
    label: string;
    role: SignalKind;
  }): void;
}

/** Push the computed output into a chart adapter; no chart vendor is required. */
export function renderIndicatorOutput(
  result: IndicatorResult,
  bars: readonly OHLCVBar[],
  sink: OverlaySink,
): void {
  for (const zone of result.zones) {
    sink.upsertPriceZone({
      id: zone.id,
      low: zone.low,
      high: zone.high,
      startTime: zone.createdTime,
      direction: zone.direction,
      kind: zone.kind,
      status: zone.status,
      strength: zone.strength,
    });
  }
  void bars;
}
