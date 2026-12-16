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
      --bg: #0b0f14;
      --panel: #131922;
      --card: #0f141c;
      --border: #252e3a;
      --text: #e6edf3;
      --muted: #8b949e;
      --green: #2ea043;
      --red: #f85149;
      --amber: #d29922;
      --blue: #58a6ff;
      --purple: #a371f7;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      height: 100vh;
      display: flex;
      flex-direction: column;
      font-variant-numeric: tabular-nums;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px 16px;
      padding: 10px 16px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-weight: 600; font-size: 15px; }
    .conn-dot {
      width: 8px; height: 8px; border-radius: 50%;
      background: var(--amber);
      box-shadow: 0 0 0 0 rgba(46,160,67,0.7);
      display: inline-block;
    }
    .conn-dot.live {
      background: var(--green);
      animation: pulse 2s infinite;
    }
    .conn-dot.off { background: var(--red); animation: none; }
    @keyframes pulse {
      0% { box-shadow: 0 0 0 0 rgba(46,160,67,0.7); }
      70% { box-shadow: 0 0 0 6px rgba(46,160,67,0); }
      100% { box-shadow: 0 0 0 0 rgba(46,160,67,0); }
    }
    .badge {
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.4px;
      text-transform: uppercase;
    }
    .state-IDLE { background: #262e38; color: var(--text); }
    .state-WATCHING { background: rgba(88,166,255,0.18); color: var(--blue); border: 1px solid var(--blue); }
    .state-IN_TRADE { background: rgba(46,160,67,0.18); color: var(--green); border: 1px solid var(--green); }
    .state-LOCKED_OUT { background: rgba(248,81,73,0.18); color: var(--red); border: 1px solid var(--red); }
    .news-CLEAR { background: rgba(46,160,67,0.14); color: var(--green); }
    .news-CAUTION { background: rgba(210,153,34,0.2); color: var(--amber); }
    .news-BLOCK { background: rgba(248,81,73,0.2); color: var(--red); }
    .metrics {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 16px;
      font-size: 13px;
    }
    .metric span { color: var(--muted); margin-right: 4px; }
    .lockout-banner {
      display: none;
      background: rgba(248,81,73,0.14);
      border-bottom: 1px solid rgba(248,81,73,0.45);
      color: #ff9c96;
      padding: 7px 16px;
      font-size: 12px;
      font-weight: 600;
    }
    .main {
      flex: 1;
      display: grid;
      grid-template-columns: 1fr 320px;
      min-height: 0;
    }
    @media (max-width: 960px) {
      body { height: auto; }
      .main { grid-template-columns: 1fr; grid-template-rows: 460px auto; }
    }
    .charts {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--border);
    }
    #price-chart { flex: 1; min-height: 420px; position: relative; }
    #price-canvas { width: 100%; height: 100%; }
    .toolbar {
      position: absolute;
      top: 8px;
      left: 10px;
      right: 76px;
      z-index: 10;
      display: flex;
      flex-direction: column;
      gap: 6px;
      pointer-events: none;
    }
    .toolbar-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ohlc-hud {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      background: rgba(11,15,20,0.82);
      border: 1px solid var(--border);
      padding: 4px 10px;
      border-radius: 6px;
      backdrop-filter: blur(6px);
    }
    .ohlc-hud span { color: var(--muted); margin-right: 2px; }
    .chart-controls {
      display: flex;
      align-items: center;
      gap: 4px;
      pointer-events: auto;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      background: rgba(11,15,20,0.82);
      border: 1px solid var(--border);
      padding: 4px 10px;
      border-radius: 6px;
      pointer-events: auto;
      backdrop-filter: blur(6px);
    }
    .ind-pill {
      cursor: pointer;
      user-select: none;
      opacity: 1;
      transition: opacity 0.15s;
    }
    .ind-pill.off { opacity: 0.35; text-decoration: line-through; }
    .btn-fit {
      pointer-events: auto;
      background: rgba(19,25,34,0.9);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    .btn-fit:hover { border-color: var(--blue); color: var(--blue); }
    .btn-tf.active {
      background: rgba(88,166,255,0.2);
      border-color: var(--blue);
      color: var(--blue);
      font-weight: 700;
    }
    .tf-group {
      display: flex;
      align-items: center;
      gap: 3px;
      margin-right: 6px;
    }
    .sidebar {
      background: var(--panel);
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
    }
    .card h3 {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.7px;
      color: var(--muted);
      margin-bottom: 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .kv { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; margin: 5px 0; }
    .kv .k { color: var(--muted); }
    .pos { color: var(--green); }
    .neg { color: var(--red); }
    .warn { color: var(--amber); }
    .progress-wrap {
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--border);
    }
    .progress-labels {
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .progress-track {
      position: relative;
      height: 7px;
      border-radius: 999px;
      background: linear-gradient(90deg, rgba(248,81,73,0.35) 0%, rgba(88,166,255,0.35) 33%, rgba(210,153,34,0.35) 66%, rgba(46,160,67,0.45) 100%);
      border: 1px solid var(--border);
    }
    .progress-marker {
      position: absolute;
      top: -3px;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: #fff;
      border: 2px solid var(--blue);
      transform: translateX(-50%);
      transition: left 0.2s ease;
    }
    .trade-list { display: flex; flex-direction: column; gap: 6px; }
    .trade-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      padding: 6px 8px;
      background: rgba(255,255,255,0.02);
      border: 1px solid var(--border);
      border-radius: 6px;
    }
    .trade-meta { color: var(--muted); font-size: 11px; }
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
      text-align: center;
      padding: 16px;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span id="conn-dot" class="conn-dot" title="Connecting..."></span>
      <span>FYERS Intraday Co-Pilot</span>
      <span id="state-badge" class="badge state-IDLE">IDLE</span>
      <span id="mode-badge" class="badge state-IDLE">PAPER</span>
      <span id="news-badge" class="badge news-CLEAR">NEWS: CLEAR</span>
    </div>
    <div class="metrics">
      <div class="metric"><span>Symbol:</span><strong id="hdr-symbol">—</strong></div>
      <div class="metric"><span>LTP:</span><strong id="hdr-ltp">—</strong></div>
      <div class="metric"><span>Trades:</span><strong id="hdr-trades">0 / 2</strong></div>
      <div class="metric"><span>Net P&amp;L:</span><strong id="hdr-pnl">₹0.00</strong></div>
      <div class="metric"><span>IST:</span><strong id="hdr-clock">--:--:--</strong></div>
    </div>
  </header>

  <div id="lockout-banner" class="lockout-banner"></div>

  <div class="main">
    <div class="charts">
      <div id="price-chart">
        <div id="price-canvas"></div>
        <div class="toolbar">
          <div class="toolbar-row">
            <div class="ohlc-hud">
              <div><span>O</span><strong id="hud-o">—</strong></div>
              <div><span>H</span><strong id="hud-h">—</strong></div>
              <div><span>L</span><strong id="hud-l">—</strong></div>
              <div><span>C</span><strong id="hud-c">—</strong></div>
              <div><strong id="hud-chg">—</strong></div>
              <div><span>Vol</span><strong id="hud-v">—</strong></div>
              <div style="color:var(--amber)"><span id="bar-timer-lbl">5m</span> <strong id="bar-timer">--:--</strong></div>
            </div>
            <div class="chart-controls">
              <div class="tf-group">
                <button class="btn-fit btn-tf" data-tf="1" type="button">1m</button>
                <button class="btn-fit btn-tf active" data-tf="5" type="button">5m</button>
                <button class="btn-fit btn-tf" data-tf="10" type="button">10m</button>
                <button class="btn-fit btn-tf" data-tf="15" type="button">15m</button>
                <button class="btn-fit btn-tf" data-tf="30" type="button">30m</button>
                <button class="btn-fit btn-tf" data-tf="60" type="button">1h</button>
              </div>
              <button id="btn-zoom-in" class="btn-fit" type="button" title="Zoom in">+</button>
              <button id="btn-zoom-out" class="btn-fit" type="button" title="Zoom out">−</button>
              <button id="btn-latest" class="btn-fit" type="button" title="Scroll to latest bar">Latest</button>
              <button id="btn-fit" class="btn-fit" type="button" title="Fit all bars">Fit</button>
            </div>
          </div>
          <div class="toolbar-row">
            <div class="legend">
              <span class="ind-pill" data-ind="vwap" style="color:#f0b90b">● VWAP <strong id="leg-vwap">—</strong></span>
              <span class="ind-pill" data-ind="ema20" style="color:#38bdf8">● EMA20 <strong id="leg-ema20">—</strong></span>
              <span class="ind-pill" data-ind="ema50" style="color:#e879f9">● EMA50 <strong id="leg-ema50">—</strong></span>
              <span class="ind-pill" data-ind="rsi" style="color:#a371f7">● RSI(14) <strong id="leg-rsi">—</strong></span>
              <span id="levels-pill" class="ind-pill" style="color:#94a3b8" title="Toggle PDH / PDL / ORB lines">● Levels</span>
              <span style="color:#8b949e">ADX <strong id="leg-adx">—</strong></span>
              <span id="candle-count" style="color:#8b949e"></span>
            </div>
          </div>
        </div>
        <div id="empty-overlay" class="empty-msg">Send /watch &lt;SYMBOL&gt; in Telegram to load live chart</div>
      </div>
    </div>

    <aside class="sidebar">
      <div class="card">
        <h3><span>Active Trade / Setup</span><span id="live-r" style="font-size:11px"></span></h3>
        <div id="trade-panel"><div class="kv"><span class="k">Status</span><span>Waiting for setup</span></div></div>
      </div>
      <div class="card">
        <h3><span>Daily Summary (IST)</span><span id="sum-date" style="font-weight:400">—</span></h3>
        <div class="kv"><span class="k">Gross P&amp;L</span><span id="sum-gross">₹0.00</span></div>
        <div class="kv"><span class="k">Charges</span><span id="sum-fees">₹0.00</span></div>
        <div class="kv"><span class="k">Net P&amp;L</span><strong id="sum-net">₹0.00</strong></div>
      </div>
      <div class="card">
        <h3><span>Today's Trades</span><span id="trades-badge">0</span></h3>
        <div id="trades-list" class="trade-list"><div class="trade-meta">No completed trades yet</div></div>
      </div>
      <div class="card">
        <h3><span>News Shield</span><strong id="news-sev">CLEAR</strong></h3>
        <div style="font-size:12px;color:var(--muted)" id="news-reason">—</div>
      </div>
    </aside>
  </div>

  <script>
    const priceEl = document.getElementById('price-canvas');

    const formatIst = (ts) => new Date(ts * 1000).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false
    });

    let activeTimeframe = 5;

    function updateClock() {
      const now = new Date();
      document.getElementById('hdr-clock').textContent = now.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      });
      const periodSec = activeTimeframe * 60;
      const rem = periodSec - (Math.floor(now.getTime() / 1000) % periodSec);
      const mm = String(Math.floor(rem / 60)).padStart(2, '0');
      const ss = String(rem % 60).padStart(2, '0');
      document.getElementById('bar-timer-lbl').textContent = activeTimeframe === 60 ? '1h' : activeTimeframe + 'm';
      document.getElementById('bar-timer').textContent = mm + ':' + ss;
    }
    updateClock();
    setInterval(updateClock, 1000);

    const chart = LightweightCharts.createChart(priceEl, {
      autoSize: true,
      layout: { background: { color: '#0b0f14' }, textColor: '#8b949e' },
      grid: { vertLines: { color: '#171e27' }, horzLines: { color: '#171e27' } },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { scaleMargins: { top: 0.12, bottom: 0.30 } },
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

    const seriesMap = { vwap: vwapSeries, ema20: ema20Series, ema50: ema50Series, rsi: rsiSeries };
    const visibleState = { vwap: true, ema20: true, ema50: true, rsi: true };
    document.querySelectorAll('.ind-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const key = pill.dataset.ind;
        visibleState[key] = !visibleState[key];
        pill.classList.toggle('off', !visibleState[key]);
        seriesMap[key].applyOptions({ visible: visibleState[key] });
      });
    });

    document.getElementById('btn-fit').addEventListener('click', () => {
      chart.timeScale().fitContent();
    });
    document.getElementById('btn-latest').addEventListener('click', () => {
      chart.timeScale().scrollToRealTime();
    });
    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;
      const center = (range.from + range.to) / 2;
      const half = Math.max(5, (range.to - range.from) * 0.35);
      chart.timeScale().setVisibleLogicalRange({ from: center - half, to: center + half });
    });
    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;
      const center = (range.from + range.to) / 2;
      const half = (range.to - range.from) * 0.7;
      chart.timeScale().setVisibleLogicalRange({ from: center - half, to: center + half });
    });

    let activePriceLines = [];
    let keyLevelLines = [];
    let showKeyLevels = true;
    let lastPayload = null;
    let hasFitted = false;
    let latestCandlesByTime = new Map();

    document.getElementById('levels-pill').addEventListener('click', (e) => {
      showKeyLevels = !showKeyLevels;
      e.currentTarget.classList.toggle('off', !showKeyLevels);
      if (lastPayload) render(lastPayload);
    });

    function clearPriceLines() {
      for (const l of activePriceLines) candleSeries.removePriceLine(l);
      activePriceLines = [];
      for (const l of keyLevelLines) candleSeries.removePriceLine(l);
      keyLevelLines = [];
    }

    function updateLegendFromBar(bar) {
      document.getElementById('leg-vwap').textContent = bar && bar.vwap !== null ? bar.vwap.toFixed(2) : '—';
      document.getElementById('leg-ema20').textContent = bar && bar.ema20 !== null ? bar.ema20.toFixed(2) : '—';
      document.getElementById('leg-ema50').textContent = bar && bar.ema50 !== null ? bar.ema50.toFixed(2) : '—';
      document.getElementById('leg-rsi').textContent = bar && bar.rsi14 !== null ? bar.rsi14.toFixed(1) : '—';

      const chgEl = document.getElementById('hud-chg');
      if (!bar) {
        document.getElementById('hud-o').textContent = '—';
        document.getElementById('hud-h').textContent = '—';
        document.getElementById('hud-l').textContent = '—';
        document.getElementById('hud-c').textContent = '—';
        document.getElementById('hud-v').textContent = '—';
        chgEl.textContent = '—';
        chgEl.className = '';
        return;
      }
      document.getElementById('hud-o').textContent = bar.open.toFixed(2);
      document.getElementById('hud-h').textContent = bar.high.toFixed(2);
      document.getElementById('hud-l').textContent = bar.low.toFixed(2);
      document.getElementById('hud-c').textContent = bar.close.toFixed(2);
      document.getElementById('hud-v').textContent = bar.volume >= 1000 ? (bar.volume / 1000).toFixed(1) + 'K' : String(bar.volume);
      const diff = bar.close - bar.open;
      const pct = bar.open ? (diff / bar.open) * 100 : 0;
      chgEl.textContent = (diff >= 0 ? '+' : '') + diff.toFixed(2) + ' (' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%)';
      chgEl.className = diff >= 0 ? 'pos' : 'neg';
    }

    function snapToCandleTime(tsMs, candleTimes) {
      if (!candleTimes || candleTimes.length === 0) return null;
      const sec = Math.floor(tsMs / 1000);
      const step = activeTimeframe * 60;
      const bucket = sec - (sec % step);
      let best = candleTimes[0];
      let bestDist = Math.abs(best - bucket);
      for (const t of candleTimes) {
        const d = Math.abs(t - bucket);
        if (d < bestDist) {
          best = t;
          bestDist = d;
        }
      }
      return bestDist <= Math.max(600, step * 2) ? best : null;
    }

    chart.subscribeCrosshairMove((param) => {
      if (param && param.time && latestCandlesByTime.has(param.time)) {
        updateLegendFromBar(latestCandlesByTime.get(param.time));
      } else if (latestCandlesByTime.size > 0) {
        const vals = Array.from(latestCandlesByTime.values());
        updateLegendFromBar(vals[vals.length - 1]);
      }
    });

    function render(data) {
      lastPayload = data;
      const ccy = data.market === 'US' ? '$' : '₹';
      const sb = document.getElementById('state-badge');
      sb.textContent = data.state;
      sb.className = 'badge state-' + data.state;

      document.getElementById('mode-badge').textContent = data.mode;
      const nb = document.getElementById('news-badge');
      nb.textContent = 'NEWS: ' + data.newsStatus.severity;
      nb.className = 'badge news-' + data.newsStatus.severity;

      const lockBanner = document.getElementById('lockout-banner');
      if (data.state === 'LOCKED_OUT' && data.lockoutReason) {
        lockBanner.textContent = '🔒 LOCKED OUT: ' + data.lockoutReason;
        lockBanner.style.display = 'block';
      } else {
        lockBanner.style.display = 'none';
      }

      document.getElementById('hdr-symbol').textContent = data.openTrade
        ? data.openTrade.rawSymbol + ' (' + data.openTrade.symbol + ')'
        : (data.pendingSetup
          ? data.pendingSetup.rawSymbol + ' (' + data.pendingSetup.symbol + ')'
          : (data.watchedSymbol ? data.watchedSymbol.rawInput + ' (' + data.watchedSymbol.fyersSymbol + ')' : '—'));
      document.getElementById('hdr-ltp').textContent = data.lastLtp !== null ? ccy + Number(data.lastLtp).toFixed(2) : '—';
      document.getElementById('hdr-trades').textContent = data.maxTradesPerDay > 0
        ? data.dailySummary.tradesCount + ' / ' + data.maxTradesPerDay
        : String(data.dailySummary.tradesCount);

      const pnl = data.dailySummary.netPnl;
      const pnlEl = document.getElementById('hdr-pnl');
      pnlEl.textContent = ccy + pnl.toFixed(2);
      pnlEl.className = pnl >= 0 ? 'pos' : 'neg';

      document.getElementById('sum-date').textContent = data.dailySummary.tradingDateIst;
      document.getElementById('sum-gross').textContent = ccy + data.dailySummary.grossPnl.toFixed(2);
      document.getElementById('sum-fees').textContent = ccy + data.dailySummary.totalCharges.toFixed(2);
      const netEl = document.getElementById('sum-net');
      netEl.textContent = ccy + pnl.toFixed(2);
      netEl.className = pnl >= 0 ? 'pos' : 'neg';

      document.getElementById('news-sev').textContent = data.newsStatus.severity;
      document.getElementById('news-sev').className = data.newsStatus.severity === 'BLOCK' ? 'neg' : (data.newsStatus.severity === 'CAUTION' ? 'warn' : 'pos');
      document.getElementById('news-reason').textContent = data.newsStatus.reason;

      const overlay = document.getElementById('empty-overlay');
      if (!data.candles || data.candles.length === 0) {
        overlay.style.display = 'flex';
        latestCandlesByTime = new Map();
        updateLegendFromBar(null);
        candleSeries.setData([]);
        candleSeries.setMarkers([]);
        volumeSeries.setData([]);
        vwapSeries.setData([]);
        ema20Series.setData([]);
        ema50Series.setData([]);
        rsiSeries.setData([]);
      } else {
        overlay.style.display = 'none';
        latestCandlesByTime = new Map(data.candles.map(c => [c.time, c]));
        updateLegendFromBar(data.candles[data.candles.length - 1]);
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

        const candleTimes = data.candles.map(c => c.time);
        const markers = [];
        const completed = data.dailySummary.trades || [];
        for (const t of completed) {
          const inTime = snapToCandleTime(t.enteredAt, candleTimes);
          if (inTime !== null) {
            markers.push({
              time: inTime,
              position: t.direction === 'LONG' ? 'belowBar' : 'aboveBar',
              color: '#58a6ff',
              shape: t.direction === 'LONG' ? 'arrowUp' : 'arrowDown',
              text: 'IN @ ' + t.entryPrice.toFixed(1),
            });
          }
          const outTime = snapToCandleTime(t.exitedAt, candleTimes);
          if (outTime !== null) {
            markers.push({
              time: outTime,
              position: t.direction === 'LONG' ? 'aboveBar' : 'belowBar',
              color: t.netPnl >= 0 ? '#2ea043' : '#f85149',
              shape: 'circle',
              text: 'EXIT ' + (t.netPnl >= 0 ? '+' : '') + ccy + t.netPnl.toFixed(0),
            });
          }
        }
        if (data.openTrade) {
          const openIn = snapToCandleTime(data.openTrade.enteredAt, candleTimes);
          if (openIn !== null) {
            markers.push({
              time: openIn,
              position: data.openTrade.direction === 'LONG' ? 'belowBar' : 'aboveBar',
              color: '#f0b90b',
              shape: data.openTrade.direction === 'LONG' ? 'arrowUp' : 'arrowDown',
              text: 'ACTIVE @ ' + data.openTrade.entryPrice.toFixed(1),
            });
          }
        }
        markers.sort((a, b) => a.time - b.time);
        candleSeries.setMarkers(markers);

        if (!hasFitted) {
          hasFitted = true;
          requestAnimationFrame(() => {
            chart.timeScale().fitContent();
          });
        }
      }

      clearPriceLines();
      const adxVal = data.keyLevels && data.keyLevels.adx14 !== null ? data.keyLevels.adx14.toFixed(1) : '—';
      document.getElementById('leg-adx').textContent = adxVal;
      if (showKeyLevels && data.keyLevels && data.candles && data.candles.length > 0) {
        if (data.keyLevels.pdh !== null) {
          keyLevelLines.push(candleSeries.createPriceLine({ price: data.keyLevels.pdh, color: '#94a3b8', lineWidth: 1, lineStyle: 3, title: 'PDH' }));
        }
        if (data.keyLevels.pdl !== null) {
          keyLevelLines.push(candleSeries.createPriceLine({ price: data.keyLevels.pdl, color: '#94a3b8', lineWidth: 1, lineStyle: 3, title: 'PDL' }));
        }
        if (data.keyLevels.orbHigh !== null) {
          keyLevelLines.push(candleSeries.createPriceLine({ price: data.keyLevels.orbHigh, color: '#38bdf8', lineWidth: 1, lineStyle: 2, title: 'ORB H' }));
        }
        if (data.keyLevels.orbLow !== null) {
          keyLevelLines.push(candleSeries.createPriceLine({ price: data.keyLevels.orbLow, color: '#f97316', lineWidth: 1, lineStyle: 2, title: 'ORB L' }));
        }
      }
      const panel = document.getElementById('trade-panel');
      const liveREl = document.getElementById('live-r');
      const active = data.openTrade || data.pendingSetup;
      if (!active) {
        liveREl.textContent = '';
        panel.innerHTML = '<div class="kv"><span class="k">Status</span><span>No active setup/trade</span></div>';
      } else {
        const sl = data.openTrade ? data.openTrade.currentStopLoss : active.stopLoss;
        const origSl = data.openTrade ? data.openTrade.initialStopLoss : active.stopLoss;
        const dirLabel = active.direction === 'LONG' ? 'CALL' : 'PUT';
        const optHtml = active.optionSuggestion
          ? '<div class="kv"><span class="k">Option (' + (active.optionSuggestion.selectedMode || 'ATM') + ')</span><strong style="color:#f0b90b">' + active.optionSuggestion.contractSymbol + (active.optionSuggestion.premiumLtp ? ' (' + ccy + active.optionSuggestion.premiumLtp.toFixed(2) + ')' : '') + '</strong></div>'
            + (active.optionSuggestion.requiredCapital !== undefined
              ? '<div class="kv"><span class="k">Lot Capital</span><span>' + ccy + active.optionSuggestion.requiredCapital.toFixed(0) + ' (Lot ' + active.optionSuggestion.lotSize + ')</span></div>'
              : '')
            + (active.optionSuggestion.estimatedOptionSl !== undefined
              ? '<div class="kv"><span class="k">Est Opt SL/Tgt</span><span><span class="neg">' + ccy + active.optionSuggestion.estimatedOptionSl.toFixed(2) + '</span> / <span class="pos">' + ccy + active.optionSuggestion.estimatedOptionTarget.toFixed(2) + '</span></span></div>'
              : '')
            + (active.optionSuggestion.pcr !== undefined
              ? '<div class="kv"><span class="k">PCR / OICH</span><span>' + active.optionSuggestion.pcr + (active.optionSuggestion.oichBias ? ' · ' + active.optionSuggestion.oichBias : '') + (active.optionSuggestion.iv !== undefined ? ' · IV ' + active.optionSuggestion.iv + '%' : '') + '</span></div>'
                + '<div class="kv"><span class="k">OI Walls</span><span>P:' + (active.optionSuggestion.putWallStrike || '—') + ' / C:' + (active.optionSuggestion.callWallStrike || '—') + (active.optionSuggestion.isExpiryDay ? ' (0-DTE)' : '') + '</span></div>'
              : '')
            + (active.optionSuggestion.oiBiasWarning
              ? '<div class="kv"><span class="k">OI Warning</span><span class="warn">' + active.optionSuggestion.oiBiasWarning + '</span></div>'
              : '')
          : '';

        let liveHtml = '';
        let progressHtml = '';
        if (data.openTrade && data.lastLtp !== null) {
          const ltp = Number(data.lastLtp);
          const sign = active.direction === 'LONG' ? 1 : -1;
          const uPnl = (ltp - active.entryPrice) * sign * active.qty;
          const riskPerUnit = Math.abs(active.entryPrice - origSl) || 1;
          const rMult = ((ltp - active.entryPrice) * sign) / riskPerUnit;
          const uCls = uPnl >= 0 ? 'pos' : 'neg';
          liveREl.textContent = (rMult >= 0 ? '+' : '') + rMult.toFixed(2) + 'R';
          liveREl.className = uCls;
          liveHtml = '<div class="kv"><span class="k">Unrealized</span><strong class="' + uCls + '">' + (uPnl >= 0 ? '+' : '') + ccy + uPnl.toFixed(2) + '</strong></div>';

          const minP = Math.min(origSl, active.targetPrice);
          const maxP = Math.max(origSl, active.targetPrice);
          const rawPct = maxP > minP ? ((ltp - minP) / (maxP - minP)) * 100 : 50;
          const pct = Math.max(0, Math.min(100, active.direction === 'LONG' ? rawPct : 100 - rawPct));
          progressHtml = '<div class="progress-wrap">'
            + '<div class="progress-labels"><span>SL</span><span>Entry</span><span>1:1</span><span>1:2</span></div>'
            + '<div class="progress-track"><div class="progress-marker" style="left:' + pct.toFixed(1) + '%"></div></div>'
            + '</div>';
        } else {
          liveREl.textContent = data.pendingSetup ? 'PENDING' : '';
          liveREl.className = 'warn';
        }

        const confHtml = active.confluence
          ? '<div class="kv"><span class="k">Confluence</span><strong class="pos">' + active.confluence.grade + ' (' + active.confluence.score + '/100)</strong></div>'
            + (active.confluence.patterns && active.confluence.patterns.length > 0
              ? '<div class="kv"><span class="k">Pattern</span><span style="color:#f0b90b">' + active.confluence.patterns.join(', ') + '</span></div>'
              : '')
          : '';

        const riskHtml = active.riskLevel
          ? '<div class="kv"><span class="k">Risk Level</span><strong class="' + (active.riskLevel === 'LOW' ? 'pos' : active.riskLevel === 'HIGH' ? 'neg' : 'warn') + '">' + active.riskLevel + '</strong></div>'
          : '';

        panel.innerHTML = [
          '<div class="kv"><span class="k">Signal</span><strong>' + dirLabel + ' (' + active.qty + ' qty)</strong></div>',
          riskHtml,
          confHtml,
          optHtml,
          '<div class="kv"><span class="k">Entry</span><span>' + ccy + active.entryPrice.toFixed(2) + '</span></div>',
          '<div class="kv"><span class="k">Stop-Loss</span><span class="neg">' + ccy + sl.toFixed(2) + '</span></div>',
          '<div class="kv"><span class="k">1:1 Trail</span><span>' + ccy + active.trailLevel.toFixed(2) + '</span></div>',
          '<div class="kv"><span class="k">1:2 Target</span><span class="pos">' + ccy + active.targetPrice.toFixed(2) + '</span></div>',
          liveHtml,
          progressHtml,
        ].join('');

        activePriceLines.push(
          candleSeries.createPriceLine({ price: active.entryPrice, color: '#58a6ff', lineWidth: 1.5, title: 'ENTRY' }),
          candleSeries.createPriceLine({ price: sl, color: '#f85149', lineWidth: 1.5, title: 'SL' }),
          candleSeries.createPriceLine({ price: active.trailLevel, color: '#d29922', lineWidth: 1, lineStyle: 2, title: '1:1 TRAIL' }),
          candleSeries.createPriceLine({ price: active.targetPrice, color: '#2ea043', lineWidth: 1.5, title: '1:2 TARGET' })
        );
      }

      const trades = data.dailySummary.trades || [];
      document.getElementById('trades-badge').textContent = String(trades.length);
      const tradesList = document.getElementById('trades-list');
      if (trades.length === 0) {
        tradesList.innerHTML = '<div class="trade-meta">No completed trades yet</div>';
      } else {
        tradesList.innerHTML = trades.map(t => {
          const dir = t.direction === 'LONG' ? 'CALL' : 'PUT';
          const cls = t.netPnl >= 0 ? 'pos' : 'neg';
          const sign = t.netPnl >= 0 ? '+' : '';
          return '<div class="trade-row">'
            + '<div><strong>' + dir + ' ' + t.rawSymbol + '</strong><div class="trade-meta">' + ccy + t.entryPrice.toFixed(2) + ' → ' + ccy + t.exitPrice.toFixed(2) + ' · ' + t.exitReason + '</div></div>'
            + '<strong class="' + cls + '">' + sign + ccy + t.netPnl.toFixed(2) + '</strong>'
            + '</div>';
        }).join('');
      }
    }

    const connDot = document.getElementById('conn-dot');
    let lastNon5mRefresh = 0;

    async function loadTimeframe(tf, fitAfter = false) {
      activeTimeframe = tf;
      document.querySelectorAll('.btn-tf').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.tf) === tf);
      });
      updateClock();
      if (fitAfter) hasFitted = false;
      try {
        const r = await fetch('/api/snapshot?tf=' + tf);
        const data = await r.json();
        render(data);
      } catch {}
    }

    document.querySelectorAll('.btn-tf').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tf = Number(btn.dataset.tf) || 5;
        if (tf === activeTimeframe) return;
        void loadTimeframe(tf, true);
      });
    });

    void loadTimeframe(5, true);
    const evt = new EventSource('/events');
    evt.onopen = () => {
      connDot.className = 'conn-dot live';
      connDot.title = 'Live SSE connected';
    };
    evt.onerror = () => {
      connDot.className = 'conn-dot off';
      connDot.title = 'Reconnecting...';
    };
    evt.onmessage = (e) => {
      connDot.className = 'conn-dot live';
      try {
        const payload = JSON.parse(e.data);
        if (activeTimeframe === 5) {
          render(payload);
        } else {
          // Keep non-5m chart live without overwriting candles with 5m bars
          const nowMs = Date.now();
          if (nowMs - lastNon5mRefresh > 10_000) {
            lastNon5mRefresh = nowMs;
            void loadTimeframe(activeTimeframe, false);
          } else {
            const existingCandles = Array.from(latestCandlesByTime.values());
            if (existingCandles.length > 0 && payload.lastLtp !== null) {
              const last = { ...existingCandles[existingCandles.length - 1] };
              const ltp = Number(payload.lastLtp);
              last.high = Math.max(last.high, ltp);
              last.low = Math.min(last.low, ltp);
              last.close = ltp;
              existingCandles[existingCandles.length - 1] = last;
              payload.candles = existingCandles;
            }
            render(payload);
          }
        }
      } catch {}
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
        const reqUrl = new URL(req.url ?? '/', 'http://localhost');
        const tf = Number(reqUrl.searchParams.get('tf') || '5');
        void this.machine
          .getChartPayloadForTimeframe(tf)
          .then((payload) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(payload));
          })
          .catch((err) => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          });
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

    this.server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.warn(`Port ${this.port} already in use; falling back to an available port...`);
        this.server?.listen(0, this.host, () => {
          const addr = this.server?.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : this.port;
          const displayHost = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
          console.log(`Live Chart Dashboard available at http://${displayHost}:${actualPort}`);
        });
        return;
      }
      console.error('Dashboard server error:', err);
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
