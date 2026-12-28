/**
 * Deddy ST — VelaChartPanel.
 *
 * Integrasi penuh Vela™ (@luxalgo/vela) ke Deddy Super Terminal:
 * - Workspace lengkap (topbar simbol/timeframe/style, menu 70+ indikator bawaan,
 *   status line, watermark, bottom bar rentang+jam+timezone, object tree,
 *   keyboard-first UX) dalam satu panggilan — logika pembuatan ala Vela.
 * - SEMUA API data bawaan Vela: Binance (spot + perp .P), Coinbase Exchange,
 *   Hyperliquid (perp, spot, HIP-3) + jembatan finansial Deddy (17 sumber).
 * - Toolbar ALAT MENGGAMAR lengkap Vela (trendline, ray, hline/vline, box,
 *   ellipse, polyline, freehand, Fibonacci (retracement/extension/channel/arcs/
 *   circles/fan/spiral/timezones/wedge/speed fan), Gann box/fan/square,
 *   pitchfork family, pola XABCD/Gartley/Bat/Butterfly/Crab/Cypher/Shark/
 *   Head&Shoulders/Elliott, price action (FVG/order block/likuiditas),
 *   anotasi teks/catatan/callout/label, measure, posisi long/short, dst.).
 * - Tema aesthetic Deddy ST + persistence penuh (layout, indikator, gambar,
 *   timezone) via localStorage.
 *
 * Sesuai permintaan: fitur heatmap DAN UI primitives Vela TIDAK diintegrasikan —
 * panel ini hanya memakai core chart + workspace, bukan kit `@luxalgo/vela/ui`.
 */

import { useEffect, useRef } from 'react';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { CoinbaseProvider } from '@luxalgo/vela/providers/coinbase';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { type Vela } from '@luxalgo/vela';
import { DeddyFinancialProvider } from '../vela/finProvider';
import { type FinInstrument } from '../services/financialSources';
import { type MarketType, type Timeframe } from '../types/market';
import {
  fromVelaMarket,
  terminalTfToVela,
  velaTfToTerminal,
  toVelaMarket,
  type TerminalMarketRef,
} from '../vela/marketMap';
import { DEDDY_VELA_STORAGE_KEY, deddyVelaTheme } from '../vela/theme';
import {
  registerDeddyOrdersOverlay,
  refreshDeddyOrdersOverlay,
  setDeddyOrderLines,
  type DeddyOrderLine,
} from '../vela/deddyOverlays';

export interface VelaChartPanelProps {
  symbol: string;
  market: MarketType;
  timeframe: Timeframe;
  finInstrument: FinInstrument | null;
  /** Garis harga order paper-trading aktif (overlay deddy.orders). */
  orderLines: DeddyOrderLine[];
  /** Dipanggil saat user mengubah simbol/timeframe dari dalam chart Vela. */
  onMarketChange?: (ref: TerminalMarketRef) => void;
}

export default function VelaChartPanel({
  symbol,
  market,
  timeframe,
  finInstrument,
  orderLines,
  onMarketChange,
}: VelaChartPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<VelaWorkspace | null>(null);
  const chartRef = useRef<Vela | null>(null);
  const appliedRef = useRef<string>('');
  const changeCbRef = useRef(onMarketChange);
  changeCbRef.current = onMarketChange;

  const marketKey = (
    ref: TerminalMarketRef | null,
    tf: Timeframe,
  ) =>
    ref
      ? `${ref.symbol}|${ref.market}|${tf}|${
          ref.finInstrument
            ? `${ref.finInstrument.sourceId}.${ref.finInstrument.native}`
            : ''
        }`
      : '';

  // ---- Mount: bangun workspace Vela satu kali -------------------------------
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    registerDeddyOrdersOverlay();
    setDeddyOrderLines(orderLines);

    const market0 = toVelaMarket(symbol, market, finInstrument);
    const ws = new VelaWorkspace(host, {
      layout: false, // satu chart penuh
      symbol: market0.symbol,
      timeframe: terminalTfToVela(timeframe),
      live: true,
      theme: deddyVelaTheme(),
      providers: {
        binance: () => new BinanceProvider(),
        coinbase: () => new CoinbaseProvider(),
        hyperliquid: () => new HyperliquidProvider(),
        deddy: () => new DeddyFinancialProvider(),
      },
      persist: DEDDY_VELA_STORAGE_KEY,
      watermark: true,
      statusline: true,
      bottombar: true,
      volume: true,
      symbolMenuFromKey: true,
      animations: true,
    });
    wsRef.current = ws;

    let disposed = false;
    let unsubMarket: (() => void) | null = null;

    const syncBack = (velaSymbol: string, velaTf: string) => {
      const mapped = fromVelaMarket(velaSymbol);
      if (!mapped) return;
      const tf = velaTfToTerminal(velaTf);
      appliedRef.current = marketKey(mapped, tf);
      changeCbRef.current?.({ ...mapped, timeframe: tf });
    };

    void ws.chart
      .ready()
      .then(() => {
        if (disposed) return;
        chartRef.current = ws.chart;

        // Sinkron balik: simbol/timeframe dipilih dari dalam chart Vela → state terminal.
        unsubMarket = ws.chart.on('market:changed', (ev) => {
          const { symbol: nextSymbol, timeframe: nextTf } = ev as {
            symbol: string;
            timeframe: string;
          };
          if (nextSymbol) syncBack(nextSymbol, nextTf);
        });

        // Pastikan terminal mengikuti market yang ter-restore dari persistence.
        const current = ws.chart.market?.symbol;
        if (current) syncBack(current, String(ws.chart.market?.timeframe ?? '15'));
        refreshDeddyOrdersOverlay(ws.chart);
      })
      .catch(() => {
        /* chart menunggu data — UI Vela menanganinya */
      });

    return () => {
      disposed = true;
      try {
        unsubMarket?.();
      } catch {
        /* noop */
      }
      chartRef.current = null;
      wsRef.current = null;
      try {
        ws.destroy();
      } catch {
        /* noop */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Sinkron terminal → chart (simbol / market / timeframe) ---------------
  useEffect(() => {
    const ws = wsRef.current;
    const chart = chartRef.current;
    const next = toVelaMarket(symbol, market, finInstrument);
    const velaTf = terminalTfToVela(timeframe);
    const key = `${next.symbol}|${velaTf}`;
    if (!ws || !chart) {
      appliedRef.current = key; // chart belum siap: benih awal sudah benar
      return;
    }
    if (appliedRef.current === key) return;
    appliedRef.current = key;
    void ws.chart.setMarket({ symbol: next.symbol, timeframe: velaTf }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, market, timeframe, finInstrument]);

  // ---- Overlay order paper-trading ------------------------------------------
  useEffect(() => {
    setDeddyOrderLines(orderLines);
    const chart = chartRef.current;
    if (chart) refreshDeddyOrdersOverlay(chart);
  }, [orderLines]);

  return (
    <div className="absolute inset-0 min-w-0 min-h-0 overflow-hidden rounded-lg sm:rounded-xl border border-white/[0.08] bg-[#0B0B0D]">
      {/* pm-vela-stage: netralkan zoom device-scale shell agar canvas Vela terukur
          1:1 dengan piksel nyata (getBoundingClientRect Vela terpengaruh zoom) —
          chart mengisi penuh sel yang sama dengan chart klasik di semua viewport. */}
      <div ref={hostRef} className="pm-vela-stage absolute inset-0" />
    </div>
  );
}
