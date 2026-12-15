import http from 'node:http';
import type { TradingStateMachine } from '../engine/stateMachine.js';

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FYERS Intraday Co-Pilot — Live Chart</title>
  <script src="https://unpkg.com/lightweight-charts@4.2.1/dist/lightweight-charts.standalone.production.js"></script>
  <style>
    :root {
      --bg: #0d1117;
      --panel: #161b22;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --green: #2ea043;
      --red: #f85149;
      --amber: #d29922;
      --blue: #58a6ff;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      height: 100vh;
      display: flex;
      flex-direction: column;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 15px; }
    .badge {
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.4px;
      text-transform: uppercase;
    }
    .state-IDLE { background: #30363d; color: var(--text); }
    .state-WATCHING { background: rgba(88,166,255,0.2); color: var(--blue); border: 1px solid var(--blue); }
    .state-IN_TRADE { background: rgba(46,160,67,0.2); color: var(--green); border: 1px solid var(--green); }
    .state-LOCKED_OUT { background: rgba(248,81,73,0.2); color: var(--red); border: 1px solid var(--red); }
    .news-CLEAR { background: rgba(46,160,67,0.15); color: var(--green); }
    .news-CAUTION { background: rgba(210,153,34,0.2); color: var(--amber); }
    .news-BLOCK { background: rgba(248,81,73,0.2); color: var(--red); }
    .metrics {
      display: flex;
      flex-wrap: wrap;
      gap: 18px;
      font-size: 13px;
    }
    .metric span { color: var(--muted); margin-right: 4px; }
    .main {
      flex: 1;
      display: grid;
      grid-template-columns: 1fr 290px;
      min-height: 0;
    }
    @media (max-width: 900px) {
      .main { grid-template-columns: 1fr; grid-template-rows: 1fr auto; }
    }
    .charts {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--border);
    }
    #price-chart { flex: 1; min-height: 420px; position: relative; }
    #price-canvas { width: 100%; height: 100%; }
    .legend {
      position: absolute;
      top: 10px;
      left: 12px;
      z-index: 10;
      display: flex;
      gap: 12px;
      font-size: 12px;
      background: rgba(13,17,23,0.75);
      padding: 4px 10px;
      border-radius: 6px;
      pointer-events: none;
    }
    .sidebar {
      background: var(--panel);
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      overflow-y: auto;
    }
    .card {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
    }
    .card h3 {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--muted);
      margin-bottom: 8px;
    }
    .kv { display: flex; justify-content: space-between; font-size: 13px; margin: 5px 0; }
    .kv .k { color: var(--muted); }
    .pos { color: var(--green); }
    .neg { color: var(--red); }
    .empty-msg {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--muted);
      font-size: 14px;
      z-index: 5;
      pointer-events: none;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>FYERS Intraday Co-Pilot</span>
      <span id="state-badge" class="badge state-IDLE">IDLE</span>
      <span id="mode-badge" class="badge state-IDLE">PAPER</span>
      <span id="news-badge" class="badge news-CLEAR">NEWS: CLEAR</span>
    </div>
    <div class="metrics">
      <div class="metric"><span>Symbol:</span><strong id="hdr-symbol">—</strong></div>
      <div class="metric"><span>LTP:</span><strong id="hdr-ltp">—</strong></div>
      <div class="metric"><span>Trades:</span><strong id="hdr-trades">0 / 2</strong></div>
      <div class="metric"><span>Net P&L:</span><strong id="hdr-pnl">₹0.00</strong></div>
    </div>
  </header>

  <div class="main">
    <div class="charts">
      <div id="price-chart">
        <div id="price-canvas"></div>
        <div class="legend">
          <span style="color:#f0b90b">● VWAP</span>
          <span style="color:#38bdf8">● EMA 20</span>
          <span style="color:#e879f9">● EMA 50</span>
          <span style="color:#a371f7">● RSI(14)</span>
          <span id="candle-count" style="color:#8b949e"></span>
        </div>
        <div id="empty-overlay" class="empty-msg">Send /watch &lt;SYMBOL&gt; in Telegram to load live chart</div>
      </div>
    </div>

    <aside class="sidebar">
      <div class="card">
        <h3>Active Trade / Setup</h3>
        <div id="trade-panel"><div class="kv"><span class="k">Status</span><span>Waiting for setup</span></div></div>
      </div>
      <div class="card">
        <h3>Daily Summary (IST)</h3>
        <div class="kv"><span class="k">Date</span><span id="sum-date">—</span></div>
        <div class="kv"><span class="k">Gross P&L</span><span id="sum-gross">₹0.00</span></div>
        <div class="kv"><span class="k">FYERS Charges</span><span id="sum-fees">₹0.00</span></div>
        <div class="kv"><span class="k">Net P&L</span><strong id="sum-net">₹0.00</strong></div>
      </div>
      <div class="card">
        <h3>News Shield</h3>
        <div class="kv"><span class="k">Severity</span><strong id="news-sev">CLEAR</strong></div>
        <div style="font-size:12px;color:var(--muted);margin-top:4px" id="news-reason">—</div>
      </div>
    </aside>
  </div>

  <script>
    const priceEl = document.getElementById('price-canvas');

    const formatIst = (ts) => new Date(ts * 1000).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false
    });

    const chart = LightweightCharts.createChart(priceEl, {
      autoSize: true,
      layout: { background: { color: '#0d1117' }, textColor: '#8b949e' },
      grid: { vertLines: { color: '#1b2129' }, horzLines: { color: '#1b2129' } },
      rightPriceScale: { scaleMargins: { top: 0.04, bottom: 0.28 } },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (ts) => formatIst(ts),
      },
      localization: {
        timeFormatter: (ts) => formatIst(ts),
      }
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#2ea043', downColor: '#f85149',
      borderUpColor: '#2ea043', borderDownColor: '#f85149',
      wickUpColor: '#2ea043', wickDownColor: '#f85149',
    });
    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.58, bottom: 0.28 } });

    const vwapSeries = chart.addLineSeries({ color: '#f0b90b', lineWidth: 2, title: 'VWAP' });
    const ema20Series = chart.addLineSeries({ color: '#38bdf8', lineWidth: 2, title: 'EMA20' });
    const ema50Series = chart.addLineSeries({ color: '#e879f9', lineWidth: 2, title: 'EMA50' });

    const rsiSeries = chart.addLineSeries({
      color: '#a371f7',
      lineWidth: 2,
      priceScaleId: 'rsi',
      title: 'RSI(14)',
    });
    chart.priceScale('rsi').applyOptions({ scaleMargins: { top: 0.76, bottom: 0.02 } });
    rsiSeries.createPriceLine({ price: 70, color: '#f85149', lineWidth: 1, lineStyle: 2, title: '70' });
    rsiSeries.createPriceLine({ price: 55, color: '#2ea043', lineWidth: 1, lineStyle: 2, title: '55' });
    rsiSeries.createPriceLine({ price: 45, color: '#d29922', lineWidth: 1, lineStyle: 2, title: '45' });
    rsiSeries.createPriceLine({ price: 30, color: '#f85149', lineWidth: 1, lineStyle: 2, title: '30' });

    let activePriceLines = [];
    let hasFitted = false;
    function clearPriceLines() {
      for (const l of activePriceLines) candleSeries.removePriceLine(l);
      activePriceLines = [];
    }

    function render(data) {
      const sb = document.getElementById('state-badge');
      sb.textContent = data.state;
      sb.className = 'badge state-' + data.state;

      document.getElementById('mode-badge').textContent = data.mode;
      const nb = document.getElementById('news-badge');
      nb.textContent = 'NEWS: ' + data.newsStatus.severity;
      nb.className = 'badge news-' + data.newsStatus.severity;

      document.getElementById('hdr-symbol').textContent = data.watchedSymbol
        ? data.watchedSymbol.rawInput + ' (' + data.watchedSymbol.fyersSymbol + ')'
        : (data.openTrade ? data.openTrade.rawSymbol : '—');
      document.getElementById('hdr-ltp').textContent = data.lastLtp !== null ? '₹' + Number(data.lastLtp).toFixed(2) : '—';
      document.getElementById('hdr-trades').textContent = data.dailySummary.tradesCount + ' / 2';

      const pnl = data.dailySummary.netPnl;
      const pnlEl = document.getElementById('hdr-pnl');
      pnlEl.textContent = '₹' + pnl.toFixed(2);
      pnlEl.className = pnl >= 0 ? 'pos' : 'neg';

      document.getElementById('sum-date').textContent = data.dailySummary.tradingDateIst;
      document.getElementById('sum-gross').textContent = '₹' + data.dailySummary.grossPnl.toFixed(2);
      document.getElementById('sum-fees').textContent = '₹' + data.dailySummary.totalCharges.toFixed(2);
      const netEl = document.getElementById('sum-net');
      netEl.textContent = '₹' + pnl.toFixed(2);
      netEl.className = pnl >= 0 ? 'pos' : 'neg';

      document.getElementById('news-sev').textContent = data.newsStatus.severity;
      document.getElementById('news-reason').textContent = data.newsStatus.reason;

      const overlay = document.getElementById('empty-overlay');
      if (!data.candles || data.candles.length === 0) {
        overlay.style.display = 'flex';
        candleSeries.setData([]);
        volumeSeries.setData([]);
        vwapSeries.setData([]);
        ema20Series.setData([]);
        ema50Series.setData([]);
        rsiSeries.setData([]);
      } else {
        overlay.style.display = 'none';
        document.getElementById('candle-count').textContent = '(' + data.candles.length + ' bars)';
        candleSeries.setData(data.candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
        volumeSeries.setData(data.candles.map(c => ({
          time: c.time,
          value: c.volume,
          color: c.close >= c.open ? 'rgba(46,160,67,0.35)' : 'rgba(248,81,73,0.35)'
        })));
        vwapSeries.setData(data.candles.filter(c => c.vwap !== null).map(c => ({ time: c.time, value: c.vwap })));
        ema20Series.setData(data.candles.filter(c => c.ema20 !== null).map(c => ({ time: c.time, value: c.ema20 })));
        ema50Series.setData(data.candles.filter(c => c.ema50 !== null).map(c => ({ time: c.time, value: c.ema50 })));
        rsiSeries.setData(data.candles.filter(c => c.rsi14 !== null).map(c => ({ time: c.time, value: c.rsi14 })));
        if (!hasFitted) {
          hasFitted = true;
          requestAnimationFrame(() => {
            chart.timeScale().fitContent();
          });
        }
      }

      clearPriceLines();
      const panel = document.getElementById('trade-panel');
      const active = data.openTrade || data.pendingSetup;
      if (!active) {
        panel.innerHTML = '<div class="kv"><span class="k">Status</span><span>No active setup/trade</span></div>';
      } else {
        const sl = data.openTrade ? data.openTrade.currentStopLoss : active.stopLoss;
        const dirLabel = active.direction === 'LONG' ? 'CALL' : 'PUT';
        const optHtml = active.optionSuggestion
          ? '<div class="kv"><span class="k">Buy Option</span><strong style="color:#f0b90b">' + active.optionSuggestion.contractSymbol + (active.optionSuggestion.premiumLtp ? ' (₹' + active.optionSuggestion.premiumLtp.toFixed(2) + ')' : '') + '</strong></div>'
            + '<div class="kv"><span class="k">ITM Alt</span><span>' + active.optionSuggestion.itmAlternative + '</span></div>'
          : '';
        panel.innerHTML = [
          '<div class="kv"><span class="k">Signal</span><strong>' + dirLabel + ' (' + active.qty + ' qty)</strong></div>',
          optHtml,
          '<div class="kv"><span class="k">Entry</span><span>₹' + active.entryPrice.toFixed(2) + '</span></div>',
          '<div class="kv"><span class="k">Stop-Loss</span><span class="neg">₹' + sl.toFixed(2) + '</span></div>',
          '<div class="kv"><span class="k">1:1 Trail</span><span>₹' + active.trailLevel.toFixed(2) + '</span></div>',
          '<div class="kv"><span class="k">1:2 Target</span><span class="pos">₹' + active.targetPrice.toFixed(2) + '</span></div>',
        ].join('');

        activePriceLines.push(
          candleSeries.createPriceLine({ price: active.entryPrice, color: '#58a6ff', lineWidth: 1.5, title: 'ENTRY' }),
          candleSeries.createPriceLine({ price: sl, color: '#f85149', lineWidth: 1.5, title: 'SL' }),
          candleSeries.createPriceLine({ price: active.trailLevel, color: '#d29922', lineWidth: 1, lineStyle: 2, title: '1:1 TRAIL' }),
          candleSeries.createPriceLine({ price: active.targetPrice, color: '#2ea043', lineWidth: 1.5, title: '1:2 TARGET' })
        );
      }
    }

    fetch('/api/snapshot').then(r => r.json()).then(render).catch(() => {});
    const evt = new EventSource('/events');
    evt.onmessage = (e) => {
      try { render(JSON.parse(e.data)); } catch {}
    };
  </script>
</body>
</html>`;

export class DashboardServer {
  private server: http.Server | null = null;
  private readonly sseClients = new Set<http.ServerResponse>();
  private unsubscribe: (() => void) | null = null;
  private throttleTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly machine: TradingStateMachine,
    private readonly port: number = 3001,
    private readonly host: string = '0.0.0.0',
  ) {}

  start(): void {
    this.server = http.createServer((req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0];

      if (urlPath === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, state: this.machine.getState() }));
        return;
      }

      if (urlPath === '/api/snapshot') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.machine.getChartPayload()));
        return;
      }

      if (urlPath === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`data: ${JSON.stringify(this.machine.getChartPayload())}\n\n`);
        this.sseClients.add(res);
        req.on('close', () => {
          this.sseClients.delete(res);
        });
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
    });

    this.unsubscribe = this.machine.subscribeUpdates(() => {
      this.scheduleBroadcast();
    });

    this.server.listen(this.port, this.host, () => {
      const displayHost = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
      console.log(`Live Chart Dashboard available at http://${displayHost}:${this.port}`);
    });
  }

  private scheduleBroadcast(): void {
    if (this.throttleTimer || this.sseClients.size === 0) return;
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      const payload = `data: ${JSON.stringify(this.machine.getChartPayload())}\n\n`;
      for (const client of this.sseClients) {
        try {
          client.write(payload);
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, 250);
  }

  async stop(): Promise<void> {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();

    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
      });
      this.server = null;
    }
  }
}
