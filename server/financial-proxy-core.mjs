// Financial data proxy core – resolver + allowlist untuk 16 penyedia publik
// TANPA API key (edisi current release, semua teruji HTTP 200). Binance punya proxy
// khusus di /api/market. Semantik sama seperti binance-proxy-core.mjs:
//   - strict host allowlist (no open proxy)
//   - path prefix pinning per provider
//   - TANPA API key: tidak ada parameter _pmkey, tidak ada env key
//   - cache TTL tuned per route kind (tick 4s, klines 20s, makro 15min).

export const FINANCIAL_SOURCES = {
  okx: { host: 'www.okx.com', base: '/api/v5' },
  bybit: { host: 'api.bybit.com', base: '/v5' },
  coinbase: { host: 'api.exchange.coinbase.com', base: '' },
  kraken: { host: 'api.kraken.com', base: '/0/public' },
  gate: { host: 'api.gateio.ws', base: '/api/v4' },
  bitget: { host: 'api.bitget.com', base: '' },
  kucoin: { host: 'api.kucoin.com', base: '' },
  coingecko: { host: 'api.coingecko.com', base: '/api/v3' },
  coinpaprika: { host: 'api.coinpaprika.com', base: '/v1' },
  frankfurter: { host: 'api.frankfurter.dev', base: '/v1' },
  // fawaz: base kosong – versi (@latest / @<tanggal>) dikirim di path agar
  // historis per-tanggal bisa lewat: /npm/@fawazahmed0/currency-api@<versi>/v1/...
  fawaz: { host: 'cdn.jsdelivr.net', base: '' },
  worldbank: { host: 'api.worldbank.org', base: '/v2' },
  eurostat: { host: 'ec.europa.eu', base: '/eurostat/api/dissemination/statistics/1.0/data' },
  ustreasury: { host: 'api.fiscaldata.treasury.gov', base: '/services/api/fiscal_service' },
  sec: { host: 'data.sec.gov', base: '', headers: { 'User-Agent': 'DeddySuperTerminal admin@deddy-super-terminal.local' } },
  cftc: { host: 'publicreporting.cftc.gov', base: '/resource' },
};

const KLINE_ROUTE = /(candles|kline|candlesticks|OHLC|ohlc|historical|time_series|market_chart|prices)/i;
const TICK_ROUTE = /(tickers?|quote|price|ticker\/24hr|allTickers|markets\b)/i;

export function cacheTtlForPath(pathWithQuery) {
  // file kurs harian fawaz per-tanggal (versi paket @<tanggal>) immutable – cache panjang
  if (/currency-api@[0-9]{4}-[0-9]{2}-[0-9]{2}\//.test(pathWithQuery)) return 3_600_000;
  if (KLINE_ROUTE.test(pathWithQuery)) return 20_000;
  if (TICK_ROUTE.test(pathWithQuery)) return 4_000;
  if (/(series|country|year|indicator|data\/|observations|companyfacts|companyconcept|report_date|format=json)/i.test(pathWithQuery)) return 900_000;
  return 60_000;
}

/**
 * @param {string} url e.g. /api/financial/okx/market/candles?instId=BTC-USDT
 * @returns {{ok:true, sourceId:string, upstreamUrl:string, cacheTtlMs:number, headers:Record<string,string>} | {ok:false, status:number, error:string}}
 */
export function resolveFinancialProxyRequest(url) {
  let parsed;
  try {
    // Terima URL absolut (runtime serverless) maupun relatif (test/dev).
    parsed = new URL(url, 'https://internal.invalid');
  } catch {
    return { ok: false, status: 400, error: 'URL tidak valid' };
  }
  const match = parsed.pathname.match(/^\/api\/financial\/([a-z0-9]+)(\/.*)?$/);
  if (!match) {
    return { ok: false, status: 404, error: 'Rute proxy finansial tidak dikenal. Format: /api/financial/<sumber>/<path>' };
  }
  const sourceId = match[1];
  const source = FINANCIAL_SOURCES[sourceId];
  if (!source) {
    return { ok: false, status: 404, error: `Sumber "${sourceId}" tidak ada dalam allowlist katalog` };
  }
  const rest = match[2] ?? '';
  // Blokir traversal path ('..' sebagai segmen tersendiri, mis. /x/../y) dan
  // double-slash, TAPI izinkan rentang tanggal Frankfurter "YYYY-MM-DD.."
  // (dua titik di BELAKANG tanggal adalah sintaks resmi API-nya, bukan traversal;
  // host upstream sudah terkunci oleh allowlist sehingga aman).
  const walksUp = rest.split('/').some((seg) => seg === '..' || seg.startsWith('../'));
  if (walksUp || rest.includes('//')) {
    return { ok: false, status: 400, error: 'Path mengandung karakter terlarang' };
  }
  const searchParams = new URLSearchParams(parsed.search);
  // Tidak ada key yang diinjeksikan: hanya API publik keyless di allowlist.
  // Param legacy `_pmkey` (jika ada dari client lama) dibuang defensif.
  searchParams.delete('_pmkey');
  const query = searchParams.toString();
  const upstreamUrl = `https://${source.host}${source.base}${rest}${query ? `?${query}` : ''}`;
  return {
    ok: true,
    sourceId,
    upstreamUrl,
    cacheTtlMs: cacheTtlForPath(rest + (query ? `?${query}` : '')),
    headers: source.headers ?? {},
  };
}
