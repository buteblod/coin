// Калькулятор закупа и прибыли золотых монет 900 пробы для Беларуси (с автокурсом bsdm.by)
import { CATEGORIES, getCoinsByCategory } from '../data/catalog.js';
import {
  getBsdmState,
  getRatesState,
  loadRates,
  convertFromUsd,
  convertToUsd,
  formatMoney,
  getMetalPriceUsd,
} from './rates.js';

const CALC_COINS = [
  { id: 'nikolai-15r', label: '15 рублей Николай II', short: '15 руб.', weightGr: 12.9, pureGoldGr: 11.61, pureGoldOz: 0.3733 },
  { id: 'nikolai-10r', label: '10 рублей Николай II', short: '10 руб.', weightGr: 8.6, pureGoldGr: 7.74, pureGoldOz: 0.2488 },
  { id: 'chervonets', label: 'Червонец 10 руб. («Сеятель»)', short: 'Червонец', weightGr: 8.6, pureGoldGr: 7.74, pureGoldOz: 0.2488 },
  { id: 'nikolai-7_5r', label: '7,5 рублей Николай II', short: '7,5 руб.', weightGr: 6.45, pureGoldGr: 5.81, pureGoldOz: 0.1867 },
  { id: 'nikolai-5r', label: '5 рублей Николай II', short: '5 руб.', weightGr: 4.3, pureGoldGr: 3.87, pureGoldOz: 0.1244 },
];

const NIKOLAI_DENOMS = [
  { id: 'nikolai-15r', short: '15 руб.' },
  { id: 'nikolai-10r', short: '10 руб.' },
  { id: 'nikolai-7_5r', short: '7,5 руб.' },
  { id: 'nikolai-5r', short: '5 руб.' },
];

function formatCoinVariantLabel(coin) {
  if (!coin) return '';
  let label = String(coin.year || '');
  if (coin.mintMark) label += ` (${coin.mintMark})`;
  const d = (coin.description || '').toLowerCase();
  if (d.includes('две последние')) label += ' · 2 буквы';
  else if (d.includes('три последние')) label += ' · 3 буквы';
  else if (d.includes('180')) label += ' · 180°';
  else if (d.includes('гладкий гурт')) label += ' · гладкий гурт';
  if (coin.bitkin && coin.bitkin !== '-') label += ` · ${coin.bitkin}`;
  else if (coin.mintageProof && coin.mintageProof !== '-') label += ' · PF';
  return label;
}

function buildVariantOptionsHtml(catId, selectedCoinId = null) {
  if (!catId || catId === 'custom') return '';
  const list = getCoinsByCategory(catId);
  if (!list.length) return '';
  const head = list.length > 1
    ? `<option value="" ${!selectedCoinId ? 'selected' : ''}>Все годы (по номиналу · ${list.length})</option>`
    : '';
  return head + list.map((c) => {
    const isSel = selectedCoinId === c.id || (list.length === 1 && !selectedCoinId);
    return `<option value="${escapeHtml(c.id)}" ${isSel ? 'selected' : ''}>${escapeHtml(formatCoinVariantLabel(c))}</option>`;
  }).join('');
}

const calcState = {
  initialized: false,
  coinId: 'nikolai-10r',
  selectedVariantId: null,
  customWeightGr: 8.6,
  qty: 1,
  inputCurrency: 'BYN',
  customBsdm900Byn: null,
  buyPrice: 0,
  sellPrice: 0,
  targetPct: 5,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getEffectiveBsdm900() {
  const bsdm = getBsdmState();
  const live = Number(bsdm.gold900PerGramByn) > 0 ? Number(bsdm.gold900PerGramByn) : 316.98;
  return Number.isFinite(calcState.customBsdm900Byn) && calcState.customBsdm900Byn > 0
    ? calcState.customBsdm900Byn
    : live;
}

function getEffectiveBsdmPure() {
  const bsdm = getBsdmState();
  if (Number.isFinite(calcState.customBsdm900Byn) && calcState.customBsdm900Byn > 0) {
    return calcState.customBsdm900Byn / 0.9;
  }
  return Number(bsdm.goldPurePerGramByn) > 0 ? Number(bsdm.goldPurePerGramByn) : (getEffectiveBsdm900() / 0.9);
}

function getCoinDef(coinId = calcState.coinId) {
  if (coinId === 'custom') {
    const w = Math.max(0.1, Number(calcState.customWeightGr) || 8.6);
    const pureGr = w * 0.9;
    return {
      id: 'custom',
      label: 'Свой вес (900 проба)',
      short: `${w.toFixed(2).replace('.', ',')} г`,
      weightGr: w,
      pureGoldGr: pureGr,
      pureGoldOz: pureGr / 31.1034768,
    };
  }
  const found = CALC_COINS.find((c) => c.id === coinId);
  if (found) return found;
  const cat = CATEGORIES.find((c) => c.id === coinId);
  if (cat && cat.specs) {
    return {
      id: cat.id,
      label: cat.shortTitle || cat.navLabel,
      short: cat.navLabel,
      weightGr: Number(cat.specs.weightGr) || 8.6,
      pureGoldGr: Number(cat.specs.pureGoldGr) || 7.74,
      pureGoldOz: Number(cat.specs.pureGoldOz) || 0.2488,
    };
  }
  return CALC_COINS[1];
}

function roundInputAmount(val, curr) {
  if (!Number.isFinite(val)) return 0;
  if (curr === 'BYN' || curr === 'USD') return Math.round(val);
  return Math.round(val / 100) * 100;
}

function fmtCurrPair(amount, baseCurr, targetCurr) {
  const usd = convertToUsd(amount, baseCurr);
  return formatMoney(convertFromUsd(usd, targetCurr), targetCurr);
}

function fmtMulti(amount, baseCurr, includeSign = false) {
  const order = ['BYN', 'USD', 'RUB'];
  const signFn = (v) => (includeSign && v > 0 ? '+' : '');
  const usd = convertToUsd(amount, baseCurr);
  return order.map((c) => {
    const val = c === baseCurr ? amount : convertFromUsd(usd, c);
    return `${signFn(val)}${formatMoney(val, c)}`;
  }).join(' · ');
}

function fmtNum(val, decimals = 1) {
  if (!Number.isFinite(val)) return '—';
  return val.toFixed(decimals).replace('.', ',');
}

function fmtSignedMoney(val, curr) {
  if (!Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${formatMoney(val, curr)}`;
}

function getCurrencySymbol(curr) {
  if (curr === 'RUB') return '₽';
  if (curr === 'USD') return '$';
  return 'BYN';
}

function formatDateRuShort(iso) {
  if (!iso) return '—';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function getScrapInCurrency(coin, curr) {
  const scrapByn = coin.weightGr * getEffectiveBsdm900();
  if (curr === 'BYN') return scrapByn;
  return convertFromUsd(convertToUsd(scrapByn, 'BYN'), curr);
}

function getSpotInCurrency(coin, curr) {
  const spotUsd = getMetalPriceUsd(coin.pureGoldOz);
  if (curr === 'USD') return spotUsd;
  return convertFromUsd(spotUsd, curr);
}

function computeSimpleDeal({ buy, sell, targetPct }) {
  const profit = sell - buy;
  const roiPct = buy > 0 ? (profit / buy) * 100 : 0;
  const marginPct = sell > 0 ? (profit / sell) * 100 : 0;
  const target = Math.max(0, Number(targetPct) || 0) / 100;
  const maxBuy = sell > 0 ? sell / (1 + target) : 0;
  const targetSell = buy > 0 ? buy * (1 + target) : 0;
  return { profit, roiPct, marginPct, maxBuy, targetSell };
}

function ensureInitialized() {
  if (calcState.initialized) return;
  const coin = getCoinDef('nikolai-10r');
  const scrapByn = coin.weightGr * getEffectiveBsdm900();
  calcState.buyPrice = Math.round(scrapByn * 1.08);
  calcState.sellPrice = Math.round(scrapByn * 1.18);
  calcState.initialized = true;
}

const HINT_VARIANTS = [
  { key: 'raw', label: 'Голая (СНГ)', cls: '' },
  { key: 'ru', label: 'РФ-слаб (СНГ)', cls: '' },
  { key: 'intl', label: 'NGC / PCGS', cls: '' },
  { key: 'eu', label: 'Европа (EU)', cls: 'is-eu' },
];

function buildHintTilesHtml(hints, curr, currentSell = 0) {
  return HINT_VARIANTS.map((v) => {
    const d = hints?.[v.key];
    if (!d || !d.avgUsd || d.avgUsd <= 0) {
      return `
        <button type="button" class="sticky-hint-tile ${v.cls} is-empty" disabled>
          <span class="sticky-hint-label">${escapeHtml(v.label)}</span>
          <span class="sticky-hint-price">—</span>
          <span class="sticky-hint-meta">нет проходов</span>
        </button>
      `;
    }
    const val = roundInputAmount(convertFromUsd(d.avgUsd, curr), curr);
    const isActive = currentSell > 0 && Math.abs(currentSell - val) <= Math.max(1, val * 0.005);
    const metaParts = [`${d.count} пр.`];
    if (d.periodLabel) metaParts.push(d.periodLabel);
    if (d.isCategoryFallback) metaParts.push('по ном.');
    return `
      <button type="button" class="sticky-hint-tile ${v.cls} ${isActive ? 'active' : ''}" data-hint-val="${val}" data-hint-key="${v.key}" title="Подставить в продажу: ${formatMoney(val, curr)} (${metaParts.join(' · ')})">
        <span class="sticky-hint-label">${escapeHtml(v.label)}</span>
        <span class="sticky-hint-price">${formatMoney(val, curr)}</span>
        <span class="sticky-hint-meta">${escapeHtml(metaParts.join(' · '))}</span>
      </button>
    `;
  }).join('');
}

export function renderCalculatorPage(container, { getCategoryMarketStats, getRecentMarketHints, onRatesRefreshed } = {}) {
  ensureInitialized();

  const bsdm = getBsdmState();
  const ratesState = getRatesState();
  const rate900 = getEffectiveBsdm900();
  const ratePure = getEffectiveBsdmPure();
  const isCustomRate = Number.isFinite(calcState.customBsdm900Byn) && calcState.customBsdm900Byn > 0;

  const coinOptionsHtml = [
    ...CALC_COINS.map((c) => `<option value="${c.id}" ${calcState.coinId === c.id ? 'selected' : ''}>${escapeHtml(c.label)} · ${fmtNum(c.weightGr, c.weightGr % 1 === 0 ? 1 : 2)} г (900)</option>`),
    `<option value="custom" ${calcState.coinId === 'custom' ? 'selected' : ''}>Свой вес (900 проба)</option>`,
  ].join('');

  const asOfText = bsdm.asOf ? formatDateRuShort(bsdm.asOf) : '—';
  const lastUpdatedText = ratesState.updatedAtMinsk ? ` · обновл. ${escapeHtml(ratesState.updatedAtMinsk)} (Минск)` : '';

  container.innerHTML = `
    <div class="calc-page">
      <div class="calc-header">
        <div>
          <h1 class="page-title">Калькулятор закупа и прибыли (Беларусь)</h1>
          <p class="calc-subtitle">Расчёт закупа и прибыли с учётом живой цены лома 900 пробы <strong>bsdm.by</strong> в <strong>BYN</strong>, <strong>$</strong> и <strong>₽</strong>.</p>
        </div>
      </div>

      <div class="calc-bsdm-bar">
        <div class="calc-bsdm-metrics">
          <div class="calc-bsdm-item">
            <span class="calc-bsdm-label">Скупка 900 проба (bsdm.by)</span>
            <strong class="calc-bsdm-val" id="calcBsdm900Badge">${fmtNum(rate900, 2)} BYN/г</strong>
          </div>
          <div class="calc-bsdm-sep"></div>
          <div class="calc-bsdm-item">
            <span class="calc-bsdm-label">В чистоте (999,9)</span>
            <strong class="calc-bsdm-val">${fmtNum(ratePure, 2)} BYN/г</strong>
          </div>
          <div class="calc-bsdm-sep"></div>
          <div class="calc-bsdm-item">
            <span class="calc-bsdm-label">Прейскурант от</span>
            <span class="calc-bsdm-meta">${escapeHtml(asOfText)}${lastUpdatedText}</span>
          </div>
        </div>
        <div class="calc-bsdm-actions">
          <span class="calc-schedule-badge" title="GitHub Actions ежедневно обновляет курс bsdm.by, ЦБ РФ, НБРБ и спот XAU">Автообновление: 13:00 и 18:30</span>
          <a href="https://bsdm.by/prejskurant/" target="_blank" rel="noopener" class="calc-link-btn">bsdm.by/prejskurant ↗</a>
          <button type="button" class="btn-outline calc-refresh-btn" id="calcRefreshRatesBtn">Обновить курс</button>
        </div>
      </div>

      <div class="calc-presets" role="group" aria-label="Быстрые сценарии">
        <span class="calc-presets-label">Быстрый выбор:</span>
        <button type="button" class="calc-preset-btn" data-preset="nikolai-10r">10 руб. (+8% к лому)</button>
        <button type="button" class="calc-preset-btn" data-preset="nikolai-5r">5 руб. (+8% к лому)</button>
        <button type="button" class="calc-preset-btn" data-preset="nikolai-15r">15 руб. (+8% к лому)</button>
        <button type="button" class="calc-preset-btn" data-preset="chervonets">Червонец (+8% к лому)</button>
      </div>

      <div class="calc-grid">
        <section class="card calc-card">
          <h2 class="calc-card-title">Параметры сделки</h2>

          <div class="calc-row-2">
            <div class="calc-field">
              <label for="calcCoinSelect">Монета (900 проба)</label>
              <select id="calcCoinSelect">${coinOptionsHtml}</select>
            </div>
            <div class="calc-field" id="calcVariantField" ${calcState.coinId === 'custom' ? 'hidden' : ''}>
              <label for="calcVariantSelect">Год и разновидность</label>
              <select id="calcVariantSelect">${buildVariantOptionsHtml(calcState.coinId, calcState.selectedVariantId)}</select>
            </div>
          </div>

          <div class="calc-row-2" id="calcCustomWeightRow" ${calcState.coinId === 'custom' ? '' : 'hidden'}>
            <div class="calc-field">
              <label for="calcCustomWeightInput">Свой вес монеты (г, 900 проба)</label>
              <input type="number" id="calcCustomWeightInput" min="0.1" step="0.01" value="${calcState.customWeightGr}">
            </div>
            <div class="calc-field">
              <label>Чистого золота</label>
              <div class="calc-static-val" id="calcCustomPureLabel">${fmtNum(calcState.customWeightGr * 0.9, 2)} г</div>
            </div>
          </div>

          <div class="calc-row-2">
            <div class="calc-field">
              <label>Валюта ввода</label>
              <div class="calc-curr-toggle" role="group" aria-label="Валюта ввода">
                <button type="button" class="calc-curr-btn ${calcState.inputCurrency === 'BYN' ? 'active' : ''}" data-curr="BYN">BYN</button>
                <button type="button" class="calc-curr-btn ${calcState.inputCurrency === 'USD' ? 'active' : ''}" data-curr="USD">$</button>
                <button type="button" class="calc-curr-btn ${calcState.inputCurrency === 'RUB' ? 'active' : ''}" data-curr="RUB">₽</button>
              </div>
            </div>
            <div class="calc-field">
              <label for="calcQtyInput">Количество (шт.)</label>
              <input type="number" id="calcQtyInput" min="1" step="1" value="${calcState.qty}">
            </div>
          </div>

          <div class="calc-field">
            <label for="calcCustomRateInput">
              Курс лома 900 (BYN/г)
              <button type="button" class="calc-inline-reset" id="calcResetRateBtn" ${isCustomRate ? '' : 'hidden'}>Сбросить к bsdm.by</button>
            </label>
            <input type="number" id="calcCustomRateInput" min="1" step="0.01" value="${rate900.toFixed(2)}" placeholder="${(bsdm.gold900PerGramByn || 316.98).toFixed(2)}">
          </div>

          <div class="calc-divider"></div>

          <div class="calc-field">
            <label for="calcBuyInput">Цена закупки за 1 монету (<span class="calc-curr-sym">${getCurrencySymbol(calcState.inputCurrency)}</span>)</label>
            <input type="number" id="calcBuyInput" min="0" step="any" value="${calcState.buyPrice}">
            <div class="calc-quick-pills">
              <button type="button" class="calc-pill" data-buy-mult="1">= Лом bsdm.by</button>
              <button type="button" class="calc-pill" data-buy-mult="1.10">+10%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.15">+15%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.30">+30%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.35">+35%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.40">+40%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.45">+45%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.50">+50%</button>
              <button type="button" class="calc-pill" data-buy-mult="1.55">+55%</button>
            </div>
          </div>

          <div class="calc-field">
            <label for="calcSellInput">Цена продажи за 1 монету (<span class="calc-curr-sym">${getCurrencySymbol(calcState.inputCurrency)}</span>)</label>
            <input type="number" id="calcSellInput" min="0" step="any" value="${calcState.sellPrice}">
            <div class="calc-quick-pills">
              <button type="button" class="calc-pill" data-sell-mult="1.10">+10%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.15">+15%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.30">+30%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.35">+35%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.40">+40%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.45">+45%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.50">+50%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.55">+55%</button>
            </div>
            <div class="sticky-hints-wrap" id="calcHintsWrap">
              <div class="sticky-hints-head">
                <span>Средние цены (последнее время)</span>
                <span>клик → в продажу</span>
              </div>
              <div class="calc-hints-grid" id="calcCisSegPills"></div>
            </div>
          </div>

          <div class="calc-divider"></div>

          <div class="calc-field">
            <label for="calcTargetInput">Целевая прибыль (%) — для ориентира макс. закупа и продажи</label>
            <input type="number" id="calcTargetInput" min="0" max="200" step="0.5" value="${calcState.targetPct}">
          </div>
        </section>

        <section class="card calc-card calc-results-card" id="calcOutputs"></section>
      </div>

      <section class="card calc-ref-card">
        <div class="calc-ref-head">
          <div>
            <h2 class="calc-card-title">Сводная таблица закупа по всем номиналам (РБ, 900 проба)</h2>
            <p class="calc-ref-sub">Кликните по строке, чтобы загрузить номинал и его расчёт в калькулятор.</p>
          </div>
        </div>
        <div class="calc-table-wrap">
          <table class="calc-ref-table">
            <thead>
              <tr>
                <th>Монета</th>
                <th>Вес 900 / чистое</th>
                <th>Лом bsdm.by (BYN / $ / ₽)</th>
                <th id="calcRefBuyHead">Закуп</th>
                <th id="calcRefTargetHead">Продажа (+целевая)</th>
                <th>СНГ (голая)</th>
                <th>СНГ (РФ-слаб / NGC)</th>
              </tr>
            </thead>
            <tbody id="calcRefTableBody"></tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  function syncVariantDropdown() {
    const field = container.querySelector('#calcVariantField');
    const sel = container.querySelector('#calcVariantSelect');
    if (!field || !sel) return;
    if (calcState.coinId === 'custom') {
      field.hidden = true;
      return;
    }
    field.hidden = false;
    sel.innerHTML = buildVariantOptionsHtml(calcState.coinId, calcState.selectedVariantId);
  }

  function getRecentHints(coinId, variantId = null) {
    if (typeof getRecentMarketHints === 'function' && coinId !== 'custom') {
      return getRecentMarketHints({ catId: coinId, coinId: variantId || null });
    }
    const mkt = getMarketStats(coinId);
    const br = mkt.cisBreakdown || {};
    return {
      raw: { avgUsd: br.raw?.avgUsd || null, count: br.raw?.count || 0, periodLabel: 'все' },
      ru: { avgUsd: br.ru?.avgUsd || null, count: br.ru?.count || 0, periodLabel: 'все' },
      intl: { avgUsd: br.intl?.avgUsd || null, count: br.intl?.count || 0, periodLabel: 'все' },
      eu: { avgUsd: mkt.euAvgUsd || null, count: mkt.euCount || 0, periodLabel: 'все' },
    };
  }

  function getMarketStats(coinId) {
    if (typeof getCategoryMarketStats !== 'function' || coinId === 'custom') {
      return {
        cisAvgUsd: null,
        cisCount: 0,
        cisBreakdown: { raw: { avgUsd: null, count: 0 }, ru: { avgUsd: null, count: 0 }, intl: { avgUsd: null, count: 0 } },
        euAvgUsd: null,
        euCount: 0,
      };
    }
    return getCategoryMarketStats(coinId) || {
      cisAvgUsd: null,
      cisCount: 0,
      cisBreakdown: { raw: { avgUsd: null, count: 0 }, ru: { avgUsd: null, count: 0 }, intl: { avgUsd: null, count: 0 } },
      euAvgUsd: null,
      euCount: 0,
    };
  }

  function isCustomRateNow() {
    return Number.isFinite(calcState.customBsdm900Byn) && calcState.customBsdm900Byn > 0;
  }

  function syncCurrencySymbols() {
    const sym = getCurrencySymbol(calcState.inputCurrency);
    container.querySelectorAll('.calc-curr-sym').forEach((el) => { el.textContent = sym; });
    container.querySelectorAll('.calc-curr-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.curr === calcState.inputCurrency);
    });
  }

  function updateOutputsAndTable() {
    const coin = getCoinDef();
    const curr = calcState.inputCurrency;
    const qty = Math.max(1, Math.round(Number(calcState.qty) || 1));
    const buy = Math.max(0, Number(calcState.buyPrice) || 0);
    const sell = Math.max(0, Number(calcState.sellPrice) || 0);
    const targetPct = Math.max(0, Number(calcState.targetPct) || 0);

    const rate900Now = getEffectiveBsdm900();
    const scrapCurr = getScrapInCurrency(coin, curr);
    const scrapByn = coin.weightGr * rate900Now;
    const spotCurr = getSpotInCurrency(coin, curr);
    const spotUsd = getMetalPriceUsd(coin.pureGoldOz);
    const scrapSpreadPct = spotCurr > 0 ? ((scrapCurr - spotCurr) / spotCurr) * 100 : 0;

    const premiumVsScrap = buy - scrapCurr;
    const premiumVsScrapPct = scrapCurr > 0 ? (premiumVsScrap / scrapCurr) * 100 : 0;

    const deal = computeSimpleDeal({ buy, sell, targetPct });
    const hints = getRecentHints(coin.id, calcState.selectedVariantId);
    const activeVariantObj = calcState.selectedVariantId && coin.id !== 'custom'
      ? getCoinsByCategory(coin.id).find((c) => c.id === calcState.selectedVariantId)
      : null;
    const cardPillLabel = activeVariantObj
      ? `${coin.short} · ${formatCoinVariantLabel(activeVariantObj)} · 1 шт.`
      : `${coin.short} · 1 шт.`;

    // 4 плитки подсказок средней цены за последнее время (клик → в продажу)
    const hintsEl = container.querySelector('#calcCisSegPills');
    if (hintsEl) {
      hintsEl.innerHTML = buildHintTilesHtml(hints, curr, sell);
      hintsEl.querySelectorAll('[data-hint-val]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = parseFloat(btn.dataset.hintVal);
          if (Number.isFinite(val) && val > 0) {
            calcState.sellPrice = val;
            const sellEl = container.querySelector('#calcSellInput');
            if (sellEl) sellEl.value = val;
            updateOutputsAndTable();
          }
        });
      });
    }

    const customPureLabel = container.querySelector('#calcCustomPureLabel');
    if (customPureLabel) {
      customPureLabel.textContent = `${fmtNum((Number(calcState.customWeightGr) || 8.6) * 0.9, 2)} г`;
    }

    const badge900 = container.querySelector('#calcBsdm900Badge');
    if (badge900) {
      badge900.textContent = `${fmtNum(rate900Now, 2)} BYN/г${isCustomRateNow() ? ' (свой)' : ''}`;
    }
    const resetRateBtn = container.querySelector('#calcResetRateBtn');
    if (resetRateBtn) resetRateBtn.hidden = !isCustomRateNow();

    let profitClass = 'is-negative';
    if (deal.profit > 0 && deal.roiPct >= 2) profitClass = 'is-positive';
    else if (deal.profit > 0) profitClass = 'is-warn';

    const otherCurrs = ['BYN', 'USD', 'RUB'].filter((c) => c !== curr);
    const otherProfitLine = otherCurrs.map((c) => {
      const val = convertFromUsd(convertToUsd(deal.profit, curr), c);
      return `<span>${fmtSignedMoney(val, c)}</span>`;
    }).join('<span class="calc-dot">·</span>');

    const totalBlockHtml = qty > 1 ? `
      <div class="calc-batch-box">
        <div class="calc-batch-title">Итого на партию (${qty} шт.)</div>
        <div class="calc-batch-grid">
          <div><span>Закуп</span><strong>${formatMoney(buy * qty, curr)}</strong></div>
          <div><span>Продажа</span><strong>${formatMoney(sell * qty, curr)}</strong></div>
          <div><span>Лом bsdm.by</span><strong>${formatMoney(scrapCurr * qty, curr)}</strong></div>
          <div><span>Прибыль</span><strong class="${deal.profit >= 0 ? 'txt-green' : 'txt-red'}">${fmtSignedMoney(deal.profit * qty, curr)}</strong></div>
        </div>
      </div>
    ` : '';

    const rawAvgCurr = hints.raw?.avgUsd ? convertFromUsd(hints.raw.avgUsd, curr) : null;
    const diffToRaw = rawAvgCurr ? rawAvgCurr - buy : null;

    const outputsEl = container.querySelector('#calcOutputs');
    if (outputsEl) {
      outputsEl.innerHTML = `
        <h2 class="calc-card-title">Ориентиры по металлу и рынку <span class="calc-card-pill">${escapeHtml(cardPillLabel)}</span></h2>
        <div class="calc-market-grid">
          <div class="calc-mkt-box is-bsdm">
            <span class="calc-mkt-label">Лом 900 (bsdm.by)</span>
            <strong class="calc-mkt-val">${formatMoney(scrapByn, 'BYN')}</strong>
            <span class="calc-mkt-sub">${fmtCurrPair(scrapByn, 'BYN', 'USD')} · ${fmtCurrPair(scrapByn, 'BYN', 'RUB')}</span>
          </div>
          <div class="calc-mkt-box">
            <span class="calc-mkt-label">Мировой спот (XAU)</span>
            <strong class="calc-mkt-val">${formatMoney(spotUsd, 'USD')}</strong>
            <span class="calc-mkt-sub">${fmtCurrPair(spotUsd, 'USD', 'BYN')} · скупка ${scrapSpreadPct >= 0 ? '+' : ''}${fmtNum(scrapSpreadPct, 1)}%</span>
          </div>
          <div class="calc-mkt-box">
            <span class="calc-mkt-label">Голая / РФ-слаб (${escapeHtml(hints.raw?.periodLabel || '3 мес.')})</span>
            <strong class="calc-mkt-val">${hints.raw?.avgUsd ? formatMoney(convertFromUsd(hints.raw.avgUsd, curr), curr) : '—'}</strong>
            <span class="calc-mkt-sub">РФ-слаб: ${hints.ru?.avgUsd ? `${formatMoney(convertFromUsd(hints.ru.avgUsd, curr), curr)} (${hints.ru.count} пр.)` : '—'}</span>
          </div>
          <div class="calc-mkt-box">
            <span class="calc-mkt-label">NGC/PCGS · Европа (${escapeHtml(hints.eu?.periodLabel || '3 мес.')})</span>
            <strong class="calc-mkt-val">${hints.intl?.avgUsd ? formatMoney(convertFromUsd(hints.intl.avgUsd, curr), curr) : '—'}</strong>
            <span class="calc-mkt-sub">EU: ${hints.eu?.avgUsd ? `${formatMoney(convertFromUsd(hints.eu.avgUsd, curr), curr)} (${hints.eu.count} пр.)` : '—'}</span>
          </div>
        </div>

        <div class="calc-profit-hero ${profitClass}">
          <div class="calc-profit-top">
            <span class="calc-profit-label">Прибыль на 1 монету</span>
            <span class="calc-profit-roi">ROI к закупу: <strong>${deal.roiPct >= 0 ? '+' : ''}${fmtNum(deal.roiPct, 1)}%</strong></span>
          </div>
          <div class="calc-profit-main">${fmtSignedMoney(deal.profit, curr)}</div>
          <div class="calc-profit-sub">
            ${otherProfitLine}
            <span class="calc-dot">·</span>
            <span>Маржа к продаже: ${fmtNum(deal.marginPct, 1)}%</span>
          </div>
        </div>

        ${totalBlockHtml}

        <div class="calc-summary-rows">
          <div class="calc-srow">
            <span>Премия закупа к лому bsdm.by</span>
            <span class="calc-srow-val ${premiumVsScrap <= 0 ? 'txt-green' : ''}">
              <strong>${fmtSignedMoney(premiumVsScrap, curr)}</strong>
              <small>(${premiumVsScrapPct >= 0 ? '+' : ''}${fmtNum(premiumVsScrapPct, 1)}%)</small>
              <div class="calc-srow-multi">${fmtMulti(premiumVsScrap, curr, true)}</div>
            </span>
          </div>
          ${diffToRaw !== null ? `
          <div class="calc-srow">
            <span>Закуп vs СНГ «Голая»</span>
            <span class="calc-srow-val ${diffToRaw >= 0 ? 'txt-green' : 'txt-red'}">
              <strong>${fmtSignedMoney(diffToRaw, curr)}</strong>
              <small>(${diffToRaw >= 0 ? 'запас' : 'выше рынка'})</small>
            </span>
          </div>` : ''}
        </div>

        <div class="calc-guardrails">
          <div class="calc-guard-box">
            <span class="calc-guard-label">Макс. закуп под +${fmtNum(targetPct, targetPct % 1 === 0 ? 0 : 1)}%</span>
            <strong class="calc-guard-val">${formatMoney(deal.maxBuy, curr)}</strong>
            <span class="calc-guard-sub">${fmtMulti(deal.maxBuy, curr)}</span>
          </div>
          <div class="calc-guard-box">
            <span class="calc-guard-label">Продажа под +${fmtNum(targetPct, targetPct % 1 === 0 ? 0 : 1)}%</span>
            <strong class="calc-guard-val">${formatMoney(deal.targetSell, curr)}</strong>
            <span class="calc-guard-sub">${fmtMulti(deal.targetSell, curr)}</span>
          </div>
        </div>
      `;
    }

    const usedPremiumPct = Number.isFinite(premiumVsScrapPct) && premiumVsScrapPct >= -20 && premiumVsScrapPct <= 100
      ? premiumVsScrapPct
      : 8;
    const buyHead = container.querySelector('#calcRefBuyHead');
    if (buyHead) buyHead.textContent = `Закуп (${usedPremiumPct >= 0 ? '+' : ''}${fmtNum(usedPremiumPct, 1)}% к лому)`;
    const targetHead = container.querySelector('#calcRefTargetHead');
    if (targetHead) targetHead.textContent = `Продажа (+${fmtNum(targetPct, targetPct % 1 === 0 ? 0 : 1)}%)`;

    const refBody = container.querySelector('#calcRefTableBody');
    if (refBody) {
      refBody.innerHTML = CALC_COINS.map((c) => {
        const sByn = c.weightGr * rate900Now;
        const bCurr = roundInputAmount(getScrapInCurrency(c, curr) * (1 + usedPremiumPct / 100), curr);
        const rowDeal = computeSimpleDeal({ buy: bCurr, sell: bCurr, targetPct });
        const ch = getRecentHints(c.id);
        const isActive = calcState.coinId === c.id;
        return `
          <tr class="calc-ref-row ${isActive ? 'active' : ''}" data-ref-coin="${c.id}" data-ref-buy="${bCurr}" data-ref-sell="${roundInputAmount(rowDeal.targetSell, curr)}">
            <td><strong>${escapeHtml(c.short)}</strong><div class="calc-ref-tiny">${escapeHtml(c.label)}</div></td>
            <td>${fmtNum(c.weightGr, c.weightGr % 1 === 0 ? 1 : 2)} г <span class="calc-ref-tiny">/ ${fmtNum(c.pureGoldGr, 2)} г</span></td>
            <td>
              <strong>${formatMoney(sByn, 'BYN')}</strong>
              <div class="calc-ref-tiny">${fmtCurrPair(sByn, 'BYN', 'USD')} · ${fmtCurrPair(sByn, 'BYN', 'RUB')}</div>
            </td>
            <td>
              <strong>${formatMoney(bCurr, curr)}</strong>
              <div class="calc-ref-tiny">${fmtCurrPair(bCurr, curr, curr === 'BYN' ? 'USD' : 'BYN')}</div>
            </td>
            <td>
              <strong class="txt-green">${formatMoney(rowDeal.targetSell, curr)}</strong>
              <div class="calc-ref-tiny">${fmtCurrPair(rowDeal.targetSell, curr, curr === 'BYN' ? 'USD' : 'BYN')}</div>
            </td>
            <td>
              ${ch.raw?.avgUsd ? `<strong>${formatMoney(convertFromUsd(ch.raw.avgUsd, curr), curr)}</strong><div class="calc-ref-tiny">${ch.raw.count} пр. · ${escapeHtml(ch.raw.periodLabel || '3 мес.')}</div>` : '<span class="muted">—</span>'}
            </td>
            <td>
              <div class="calc-ref-tiny">РФ: <strong>${ch.ru?.avgUsd ? formatMoney(convertFromUsd(ch.ru.avgUsd, curr), curr) : '—'}</strong> · NGC: <strong>${ch.intl?.avgUsd ? formatMoney(convertFromUsd(ch.intl.avgUsd, curr), curr) : '—'}</strong></div>
              <div class="calc-ref-tiny">EU: <strong>${ch.eu?.avgUsd ? formatMoney(convertFromUsd(ch.eu.avgUsd, curr), curr) : '—'}</strong>${ch.eu?.count ? ` (${ch.eu.count} пр.)` : ''}</div>
            </td>
          </tr>
        `;
      }).join('');

      refBody.querySelectorAll('.calc-ref-row').forEach((tr) => {
        tr.addEventListener('click', () => {
          const cid = tr.dataset.refCoin;
          const bVal = Number(tr.dataset.refBuy) || 0;
          const sVal = Number(tr.dataset.refSell) || 0;
          calcState.coinId = cid;
          calcState.selectedVariantId = null;
          calcState.buyPrice = bVal;
          calcState.sellPrice = sVal;
          const sel = container.querySelector('#calcCoinSelect');
          if (sel) sel.value = cid;
          syncVariantDropdown();
          const customRow = container.querySelector('#calcCustomWeightRow');
          if (customRow) customRow.hidden = cid !== 'custom';
          const buyEl = container.querySelector('#calcBuyInput');
          if (buyEl) buyEl.value = bVal;
          const sellEl = container.querySelector('#calcSellInput');
          if (sellEl) sellEl.value = sVal;
          updateOutputsAndTable();
        });
      });
    }
  }

  function applyPreset(coinId) {
    calcState.coinId = coinId;
    calcState.selectedVariantId = null;
    const scrap = getScrapInCurrency(getCoinDef(coinId), calcState.inputCurrency);
    calcState.buyPrice = roundInputAmount(scrap * 1.08, calcState.inputCurrency);
    calcState.sellPrice = roundInputAmount(scrap * 1.18, calcState.inputCurrency);
    const coinSelect = container.querySelector('#calcCoinSelect');
    const customRow = container.querySelector('#calcCustomWeightRow');
    const buyEl = container.querySelector('#calcBuyInput');
    const sellEl = container.querySelector('#calcSellInput');
    if (coinSelect) coinSelect.value = coinId;
    syncVariantDropdown();
    if (customRow) customRow.hidden = coinId !== 'custom';
    if (buyEl) buyEl.value = calcState.buyPrice;
    if (sellEl) sellEl.value = calcState.sellPrice;
    updateOutputsAndTable();
  }

  const coinSelect = container.querySelector('#calcCoinSelect');
  coinSelect?.addEventListener('change', () => {
    const prevBuy = Number(calcState.buyPrice) || 0;
    const prevScrap = getScrapInCurrency(getCoinDef(calcState.coinId), calcState.inputCurrency);
    const ratio = prevScrap > 0 && prevBuy > 0 ? prevBuy / prevScrap : 1.08;
    const sellRatio = prevBuy > 0 && calcState.sellPrice > 0 ? calcState.sellPrice / prevBuy : 1.1;

    calcState.coinId = coinSelect.value;
    calcState.selectedVariantId = null;
    syncVariantDropdown();
    const customRow = container.querySelector('#calcCustomWeightRow');
    if (customRow) customRow.hidden = calcState.coinId !== 'custom';

    const newScrap = getScrapInCurrency(getCoinDef(calcState.coinId), calcState.inputCurrency);
    calcState.buyPrice = roundInputAmount(newScrap * ratio, calcState.inputCurrency);
    calcState.sellPrice = roundInputAmount(calcState.buyPrice * sellRatio, calcState.inputCurrency);
    const buyEl = container.querySelector('#calcBuyInput');
    const sellEl = container.querySelector('#calcSellInput');
    if (buyEl) buyEl.value = calcState.buyPrice;
    if (sellEl) sellEl.value = calcState.sellPrice;
    updateOutputsAndTable();
  });

  container.querySelector('#calcVariantSelect')?.addEventListener('change', (e) => {
    calcState.selectedVariantId = e.target.value || null;
    updateOutputsAndTable();
  });

  container.querySelector('#calcCustomWeightInput')?.addEventListener('input', (e) => {
    calcState.customWeightGr = Math.max(0.1, parseFloat(e.target.value) || 0.1);
    updateOutputsAndTable();
  });

  container.querySelector('#calcQtyInput')?.addEventListener('input', (e) => {
    calcState.qty = Math.max(1, parseInt(e.target.value, 10) || 1);
    updateOutputsAndTable();
  });

  container.querySelectorAll('.calc-curr-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextCurr = btn.dataset.curr;
      if (!nextCurr || nextCurr === calcState.inputCurrency) return;
      const oldCurr = calcState.inputCurrency;
      calcState.buyPrice = roundInputAmount(convertFromUsd(convertToUsd(calcState.buyPrice, oldCurr), nextCurr), nextCurr);
      calcState.sellPrice = roundInputAmount(convertFromUsd(convertToUsd(calcState.sellPrice, oldCurr), nextCurr), nextCurr);
      calcState.inputCurrency = nextCurr;
      const buyEl = container.querySelector('#calcBuyInput');
      const sellEl = container.querySelector('#calcSellInput');
      if (buyEl) buyEl.value = calcState.buyPrice;
      if (sellEl) sellEl.value = calcState.sellPrice;
      syncCurrencySymbols();
      updateOutputsAndTable();
    });
  });

  container.querySelector('#calcCustomRateInput')?.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    const live = Number(getBsdmState().gold900PerGramByn) || 316.98;
    if (Number.isFinite(val) && val > 0 && Math.abs(val - live) > 0.001) {
      calcState.customBsdm900Byn = val;
    } else {
      calcState.customBsdm900Byn = null;
    }
    updateOutputsAndTable();
  });

  container.querySelector('#calcResetRateBtn')?.addEventListener('click', () => {
    calcState.customBsdm900Byn = null;
    const rateInput = container.querySelector('#calcCustomRateInput');
    const live = Number(getBsdmState().gold900PerGramByn) || 316.98;
    if (rateInput) rateInput.value = live.toFixed(2);
    updateOutputsAndTable();
  });

  container.querySelector('#calcBuyInput')?.addEventListener('input', (e) => {
    calcState.buyPrice = Math.max(0, parseFloat(e.target.value) || 0);
    updateOutputsAndTable();
  });

  container.querySelector('#calcSellInput')?.addEventListener('input', (e) => {
    calcState.sellPrice = Math.max(0, parseFloat(e.target.value) || 0);
    updateOutputsAndTable();
  });

  container.querySelectorAll('[data-buy-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mult = parseFloat(btn.dataset.buyMult) || 1;
      const scrap = getScrapInCurrency(getCoinDef(), calcState.inputCurrency);
      calcState.buyPrice = roundInputAmount(scrap * mult, calcState.inputCurrency);
      const buyEl = container.querySelector('#calcBuyInput');
      if (buyEl) buyEl.value = calcState.buyPrice;
      updateOutputsAndTable();
    });
  });

  container.querySelectorAll('[data-sell-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mult = parseFloat(btn.dataset.sellMult) || 1.1;
      calcState.sellPrice = roundInputAmount(calcState.buyPrice * mult, calcState.inputCurrency);
      const sellEl = container.querySelector('#calcSellInput');
      if (sellEl) sellEl.value = calcState.sellPrice;
      updateOutputsAndTable();
    });
  });

  container.querySelector('#calcTargetInput')?.addEventListener('input', (e) => {
    calcState.targetPct = Math.max(0, Math.min(200, parseFloat(e.target.value) || 0));
    updateOutputsAndTable();
  });

  container.querySelectorAll('.calc-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });

  const refreshBtn = container.querySelector('#calcRefreshRatesBtn');
  refreshBtn?.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Обновляем...';
    try {
      await loadRates(true);
      calcState.customBsdm900Byn = null;
      if (typeof onRatesRefreshed === 'function') {
        onRatesRefreshed();
      } else {
        renderCalculatorPage(container, { getCategoryMarketStats, onRatesRefreshed });
      }
    } finally {
      if (document.body.contains(refreshBtn)) {
        refreshBtn.disabled = false;
        refreshBtn.textContent = 'Обновить курс';
      }
    }
  });

  updateOutputsAndTable();
}

// === КОМПАКТНЫЙ ЛИПКИЙ КАЛЬКУЛЯТОР В ПРАВОЙ КОЛОНКЕ НА ВСЕХ СТРАНИЦАХ ===
const FORMAT_DEFS = [
  { key: 'raw', label: 'Голая' },
  { key: 'ru', label: 'РФ-слаб' },
  { key: 'intl', label: 'NGC / PCGS' },
];

const SLAB_GRADE_OPTIONS = [
  { key: 'all', label: 'Все' },
  { key: 'AU', label: 'AU' },
  { key: 'MS60-61', label: 'MS60–61' },
  { key: 'MS62', label: 'MS62' },
  { key: 'MS63', label: 'MS63' },
  { key: 'MS64', label: 'MS64' },
  { key: 'MS65', label: 'MS65' },
  { key: 'MS66', label: 'MS66' },
  { key: 'MS67+', label: 'MS67+' },
];

const RAW_GRADE_OPTIONS = [
  { key: 'all', label: 'Все' },
  { key: 'VF-XF', label: 'VF/XF' },
  { key: 'AU', label: 'AU' },
  { key: 'UNC', label: 'UNC' },
];

const stickyPrefs = {
  selectedCatId: 'nikolai-10r',
  selectedCoinId: null,
  lastNikolaiCatId: 'nikolai-10r',
  inputCurrency: 'BYN',
  targetPct: 5,
  qty: 1,
  mobileOpen: false,
  format: 'ru',
  gradeBucket: 'all',
};

const stickyCoinDeals = new Map();

export function renderStickyCoinCalculator(container, options = {}) {
  if (!container) return;
  const {
    pageMode = 'home',
    activeCatId = null,
    coin = null,
    cisAvgUsd = null,
    euAvgUsd = null,
    cisBreakdown = null,
    getCategoryMarketStats = null,
    getRecentMarketHints = null,
    getGradedMarketHint = null,
    onRatesRefreshed = null,
  } = options;

  const isContextual = (pageMode === 'coin' || pageMode === 'category') && typeof getGradedMarketHint === 'function';

  if (coin && coin.id && coin.categoryId && CALC_COINS.some((c) => c.id === coin.categoryId)) {
    stickyPrefs.selectedCatId = coin.categoryId;
    stickyPrefs.selectedCoinId = coin.id;
    if (coin.categoryId !== 'chervonets') stickyPrefs.lastNikolaiCatId = coin.categoryId;
  } else if (activeCatId && CALC_COINS.some((c) => c.id === activeCatId)) {
    stickyPrefs.selectedCatId = activeCatId;
    stickyPrefs.selectedCoinId = null;
    if (activeCatId !== 'chervonets') stickyPrefs.lastNikolaiCatId = activeCatId;
  }

  function renderWidget() {
    const selectedId = stickyPrefs.selectedCatId || 'nikolai-10r';
    const isSower = selectedId === 'chervonets';
    const coinDef = CALC_COINS.find((c) => c.id === selectedId) || CALC_COINS[1];
    const catCoins = getCoinsByCategory(selectedId);
    const activeCoinObj = stickyPrefs.selectedCoinId
      ? catCoins.find((c) => c.id === stickyPrefs.selectedCoinId) || null
      : (catCoins.length === 1 ? catCoins[0] : null);
    const activeCoinId = activeCoinObj ? activeCoinObj.id : null;

    const matchesPageCoin = Boolean(coin && activeCoinId && coin.id === activeCoinId);
    const catMkt = typeof getCategoryMarketStats === 'function' ? getCategoryMarketStats(selectedId) : null;

    const effHints = (!isContextual && typeof getRecentMarketHints === 'function')
      ? getRecentMarketHints({ catId: selectedId, coinId: activeCoinId })
      : {
        raw: { avgUsd: (matchesPageCoin && cisBreakdown?.raw?.avgUsd) || catMkt?.cisBreakdown?.raw?.avgUsd || null, count: 0, periodLabel: 'все' },
        ru: { avgUsd: (matchesPageCoin && cisBreakdown?.ru?.avgUsd) || catMkt?.cisBreakdown?.ru?.avgUsd || null, count: 0, periodLabel: 'все' },
        intl: { avgUsd: (matchesPageCoin && cisBreakdown?.intl?.avgUsd) || catMkt?.cisBreakdown?.intl?.avgUsd || null, count: 0, periodLabel: 'все' },
        eu: { avgUsd: (matchesPageCoin && euAvgUsd) || catMkt?.euAvgUsd || null, count: 0, periodLabel: 'все' },
      };

    const gradedHint = isContextual
      ? getGradedMarketHint({
        catId: selectedId,
        coinId: activeCoinId,
        format: stickyPrefs.format,
        gradeBucket: stickyPrefs.gradeBucket,
      })
      : null;

    const effRawAvg = isContextual
      ? (gradedHint?.cis?.avgUsd || gradedHint?.eu?.avgUsd || null)
      : (effHints.raw?.avgUsd || null);
    const effCisFallback = matchesPageCoin && cisAvgUsd ? cisAvgUsd : (catMkt?.cisAvgUsd || null);

    const dealKey = isContextual
      ? `${activeCoinId ? `coin:${activeCoinId}` : `cat:${selectedId}`}:${stickyPrefs.format}:${stickyPrefs.gradeBucket}`
      : (activeCoinId ? `coin:${activeCoinId}` : `cat:${selectedId}`);

    function getDealState() {
      const curr = stickyPrefs.inputCurrency;
      let saved = stickyCoinDeals.get(dealKey);
      if (!saved) {
        const scrap = getScrapInCurrency(coinDef, curr);
        const buy = roundInputAmount(scrap * 1.08, curr);
        let sell = roundInputAmount(scrap * 1.18, curr);
        const defaultSellRef = effRawAvg || effCisFallback;
        if (defaultSellRef && defaultSellRef > 0) {
          const refCurr = roundInputAmount(convertFromUsd(defaultSellRef, curr), curr);
          if (refCurr >= buy * 1.03) sell = refCurr;
        }
        saved = { curr, buyPrice: buy, sellPrice: sell };
        stickyCoinDeals.set(dealKey, saved);
      } else if (saved.curr !== curr) {
        saved.buyPrice = roundInputAmount(convertFromUsd(convertToUsd(saved.buyPrice, saved.curr), curr), curr);
        saved.sellPrice = roundInputAmount(convertFromUsd(convertToUsd(saved.sellPrice, saved.curr), curr), curr);
        saved.curr = curr;
      }
      return saved;
    }

    const dealState = getDealState();
    const rate900 = getEffectiveBsdm900();
    const scrapByn = coinDef.weightGr * rate900;
    const bsdm = getBsdmState();
    const asOfText = bsdm.asOf ? formatDateRuShort(bsdm.asOf) : '—';
    const sym = getCurrencySymbol(stickyPrefs.inputCurrency);

    const denomHtml = isSower
      ? `<button type="button" class="sticky-denom-btn active" data-sdenom="chervonets">Червонец 10 руб. · 8,6 г (900)</button>`
      : NIKOLAI_DENOMS.map((d) => (
        `<button type="button" class="sticky-denom-btn ${selectedId === d.id ? 'active' : ''}" data-sdenom="${d.id}">${escapeHtml(d.short)}</button>`
      )).join('');

    const subtitleText = activeCoinObj
      ? `${coinDef.short} · ${formatCoinVariantLabel(activeCoinObj)} · ${fmtNum(coinDef.weightGr, coinDef.weightGr % 1 === 0 ? 1 : 2)} г (900)`
      : `${coinDef.label} · ${fmtNum(coinDef.weightGr, coinDef.weightGr % 1 === 0 ? 1 : 2)} г (900)`;

    let selectorBlockHtml = '';
    if (isContextual) {
      const fmtButtonsHtml = FORMAT_DEFS.map((f) => (
        `<button type="button" class="sticky-format-btn ${stickyPrefs.format === f.key ? 'active' : ''}" data-sfmt="${f.key}">${escapeHtml(f.label)}</button>`
      )).join('');

      const gradeList = stickyPrefs.format === 'raw'
        ? RAW_GRADE_OPTIONS
        : [
          ...SLAB_GRADE_OPTIONS,
          ...((gradedHint?.hasProof || (activeCoinObj && activeCoinObj.mintageProof && activeCoinObj.mintageProof !== '-'))
            ? [{ key: 'PF', label: 'PF' }]
            : []),
        ];
      const gradeButtonsHtml = gradeList.map((g) => {
        const gc = gradedHint?.gradeCounts?.[g.key];
        const cnt = pageMode === 'coin' && activeCoinId ? (gc?.coinCount || 0) : (gc?.catCount || 0);
        const totalAvail = (gc?.coinCount || 0) + (gc?.catCount || 0);
        const dimCls = g.key !== 'all' && totalAvail === 0 ? 'is-dim' : '';
        return `<button type="button" class="sticky-grade-btn ${stickyPrefs.gradeBucket === g.key ? 'active' : ''} ${dimCls}" data-sgrade="${escapeHtml(g.key)}">${escapeHtml(g.label)}${g.key !== 'all' && cnt > 0 ? `<span class="grade-cnt">${cnt}</span>` : ''}</button>`;
      }).join('');

      const yearSelectHtml = pageMode === 'category'
        ? `<select id="stickyCoinVariantSelect" class="sticky-variant-select" aria-label="Год и разновидность">${buildVariantOptionsHtml(selectedId, activeCoinId)}</select>`
        : '';

      selectorBlockHtml = `
        <div class="sticky-selector-block">
          ${yearSelectHtml}
          <div class="sticky-format-toggle" role="group" aria-label="Вид: голая или слаб">
            ${fmtButtonsHtml}
          </div>
          <div class="sticky-grade-block">
            <div class="sticky-grade-label">${stickyPrefs.format === 'raw' ? 'Сохранность (голая)' : 'Грейд слаба (MS / AU / PF)'}</div>
            <div class="sticky-grade-pills" role="group" aria-label="Грейд">
              ${gradeButtonsHtml}
            </div>
          </div>
        </div>
      `;
    } else {
      selectorBlockHtml = `
        <div class="sticky-selector-block">
          <div class="sticky-type-toggle" role="group" aria-label="Вид монеты">
            <button type="button" class="sticky-type-btn ${!isSower ? 'active' : ''}" data-stype="nikolai">Николай II</button>
            <button type="button" class="sticky-type-btn ${isSower ? 'active' : ''}" data-stype="chervonets">Сеятель (СССР)</button>
          </div>
          <div class="sticky-denom-pills ${isSower ? 'is-single' : ''}" role="group" aria-label="Номинал">
            ${denomHtml}
          </div>
          <select id="stickyCoinVariantSelect" class="sticky-variant-select" aria-label="Год и разновидность">
            ${buildVariantOptionsHtml(selectedId, activeCoinId)}
          </select>
        </div>
      `;
    }

    const headTitleText = pageMode === 'coin'
      ? 'Калькулятор монеты (РБ)'
      : (pageMode === 'category' ? `Калькулятор · ${coinDef.short}` : 'Калькулятор закупа (РБ)');

    container.innerHTML = `
      <div class="sticky-calc-card ${stickyPrefs.mobileOpen ? 'is-open' : ''}">
        <button type="button" class="sticky-mobile-toggle" id="stickyMobileToggle" aria-expanded="${stickyPrefs.mobileOpen ? 'true' : 'false'}">
          <span class="sticky-mobile-title">${escapeHtml(headTitleText)} · <strong>${fmtNum(rate900, 2)} BYN/г</strong></span>
          <span class="sticky-mobile-chev">${stickyPrefs.mobileOpen ? '▲' : '▼'}</span>
        </button>

        <div class="sticky-calc-body">
          <div class="sticky-calc-head">
            <div>
              <h3 class="sticky-calc-title">${escapeHtml(headTitleText)}</h3>
              <div class="sticky-calc-sub">${escapeHtml(subtitleText)}</div>
            </div>
            <div class="sticky-calc-head-actions">
              <button type="button" class="sticky-icon-btn" id="stickyCalcRefreshBtn" title="Обновить курс bsdm.by и валют">↻</button>
              <a href="#/calculator" class="sticky-full-link" title="Открыть полный калькулятор со сводной таблицей">Полный ↗</a>
            </div>
          </div>

          ${selectorBlockHtml}

          <div class="sticky-bsdm-strip">
            <div>
              <span class="sticky-bsdm-k">Лом 900 (<a href="https://bsdm.by/prejskurant/" target="_blank" rel="noopener">bsdm.by</a>)</span>
              <strong>${fmtNum(rate900, 2)} BYN/г</strong>
            </div>
            <div class="sticky-bsdm-right">
              <span class="sticky-bsdm-k">Монета · ${escapeHtml(asOfText)}</span>
              <strong>${formatMoney(scrapByn, 'BYN')}</strong>
            </div>
          </div>

          <div class="sticky-row-curr-qty">
            <div class="calc-curr-toggle sticky-curr-toggle" role="group" aria-label="Валюта">
              <button type="button" class="calc-curr-btn ${stickyPrefs.inputCurrency === 'BYN' ? 'active' : ''}" data-scurr="BYN">BYN</button>
              <button type="button" class="calc-curr-btn ${stickyPrefs.inputCurrency === 'USD' ? 'active' : ''}" data-scurr="USD">$</button>
              <button type="button" class="calc-curr-btn ${stickyPrefs.inputCurrency === 'RUB' ? 'active' : ''}" data-scurr="RUB">₽</button>
            </div>
            <div class="sticky-qty-wrap">
              <label for="stickyQtyInput">Шт.</label>
              <input type="number" id="stickyQtyInput" min="1" step="1" value="${stickyPrefs.qty}">
            </div>
          </div>

          <div class="sticky-field">
            <label for="stickyBuyInput">Закуп за 1 шт. (<span class="sc-sym">${sym}</span>)</label>
            <input type="number" id="stickyBuyInput" min="0" step="any" value="${dealState.buyPrice}">
            <div class="sticky-pills">
              <button type="button" class="sticky-pill" data-sbuy="1">Лом</button>
              <button type="button" class="sticky-pill" data-sbuy="1.10">+10%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.15">+15%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.30">+30%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.35">+35%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.40">+40%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.45">+45%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.50">+50%</button>
              <button type="button" class="sticky-pill" data-sbuy="1.55">+55%</button>
            </div>
          </div>

          <div class="sticky-field">
            <label for="stickySellInput">Продажа за 1 шт. (<span class="sc-sym">${sym}</span>)</label>
            <input type="number" id="stickySellInput" min="0" step="any" value="${dealState.sellPrice}">
            <div class="sticky-pills">
              <button type="button" class="sticky-pill" data-ssell="1.10">+10%</button>
              <button type="button" class="sticky-pill" data-ssell="1.15">+15%</button>
              <button type="button" class="sticky-pill" data-ssell="1.30">+30%</button>
              <button type="button" class="sticky-pill" data-ssell="1.35">+35%</button>
              <button type="button" class="sticky-pill" data-ssell="1.40">+40%</button>
              <button type="button" class="sticky-pill" data-ssell="1.45">+45%</button>
              <button type="button" class="sticky-pill" data-ssell="1.50">+50%</button>
              <button type="button" class="sticky-pill" data-ssell="1.55">+55%</button>
            </div>
            <div class="sticky-hints-wrap">
              <div class="sticky-hints-head">
                <span>${isContextual ? 'Средняя по выбранному грейду' : 'Средние цены (недавние)'}</span>
                <span>клик → в продажу</span>
              </div>
              <div class="sticky-hints-grid" id="stickyHintsGrid"></div>
            </div>
          </div>

          <div id="stickyCalcOut"></div>
        </div>
      </div>
    `;

    function updateStickyOut() {
      const curr = stickyPrefs.inputCurrency;
      const qty = Math.max(1, Math.round(Number(stickyPrefs.qty) || 1));
      const buy = Math.max(0, Number(dealState.buyPrice) || 0);
      const sell = Math.max(0, Number(dealState.sellPrice) || 0);
      const targetPct = stickyPrefs.targetPct || 5;

      const scrapCurr = getScrapInCurrency(coinDef, curr);
      const prem = buy - scrapCurr;
      const premPct = scrapCurr > 0 ? (prem / scrapCurr) * 100 : 0;

      const deal = computeSimpleDeal({ buy, sell, targetPct });

      let cls = 'is-negative';
      if (deal.profit > 0 && deal.roiPct >= 2) cls = 'is-positive';
      else if (deal.profit > 0) cls = 'is-warn';

      const otherCurrs = ['BYN', 'USD', 'RUB'].filter((c) => c !== curr);
      const otherLine = otherCurrs.map((c) => {
        const v = convertFromUsd(convertToUsd(deal.profit, curr), c);
        return fmtSignedMoney(v, c);
      }).join(' · ');

      const hintsGridEl = container.querySelector('#stickyHintsGrid');
      if (hintsGridEl) {
        if (isContextual && gradedHint) {
          const fmtLabel = FORMAT_DEFS.find((f) => f.key === stickyPrefs.format)?.label || stickyPrefs.format;
          const gLabel = stickyPrefs.gradeBucket === 'all' ? '' : ` ${stickyPrefs.gradeBucket}`;
          const buildTile = (label, d, cls) => {
            if (!d || !d.avgUsd || d.avgUsd <= 0) {
              return `<button type="button" class="sticky-hint-tile ${cls} is-empty" disabled><span class="sticky-hint-label">${escapeHtml(label)}</span><span class="sticky-hint-price">—</span><span class="sticky-hint-meta">нет проходов</span></button>`;
            }
            const val = roundInputAmount(convertFromUsd(d.avgUsd, curr), curr);
            const isActive = sell > 0 && Math.abs(sell - val) <= Math.max(1, val * 0.005);
            const metaParts = [`${d.count} пр.`];
            if (d.periodLabel) metaParts.push(d.periodLabel);
            if (d.isCategoryFallback) metaParts.push('по ном.');
            return `<button type="button" class="sticky-hint-tile ${cls} ${isActive ? 'active' : ''}" data-hint-val="${val}" title="Подставить в продажу: ${formatMoney(val, curr)}"><span class="sticky-hint-label">${escapeHtml(label)}</span><span class="sticky-hint-price">${formatMoney(val, curr)}</span><span class="sticky-hint-meta">${escapeHtml(metaParts.join(' · '))}</span></button>`;
          };
          hintsGridEl.innerHTML =
            buildTile(`СНГ · ${fmtLabel}${gLabel}`, gradedHint.cis, '') +
            buildTile(`Европа (EU)${gLabel}`, gradedHint.eu, 'is-eu');
        } else {
          hintsGridEl.innerHTML = buildHintTilesHtml(effHints, curr, sell);
        }
        hintsGridEl.querySelectorAll('[data-hint-val]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const val = parseFloat(btn.dataset.hintVal);
            if (Number.isFinite(val) && val > 0) {
              dealState.sellPrice = val;
              const el = container.querySelector('#stickySellInput');
              if (el) el.value = val;
              updateStickyOut();
            }
          });
        });
      }

      const outEl = container.querySelector('#stickyCalcOut');
      if (!outEl) return;
      outEl.innerHTML = `
        <div class="sticky-profit-box ${cls}">
          <div class="sticky-profit-top">
            <span>Прибыль (1 шт.)</span>
            <strong>ROI ${deal.roiPct >= 0 ? '+' : ''}${fmtNum(deal.roiPct, 1)}%</strong>
          </div>
          <div class="sticky-profit-val">${fmtSignedMoney(deal.profit, curr)}</div>
          <div class="sticky-profit-sub">${otherLine}</div>
          ${qty > 1 ? `<div class="sticky-batch-line">За ${qty} шт.: <strong>${fmtSignedMoney(deal.profit * qty, curr)}</strong> (закуп ${formatMoney(buy * qty, curr)})</div>` : ''}
        </div>

        <div class="sticky-rows">
          <div class="sticky-row">
            <span>К лому bsdm.by</span>
            <strong class="${prem <= 0 ? 'txt-green' : ''}">${fmtSignedMoney(prem, curr)} <small>(${premPct >= 0 ? '+' : ''}${fmtNum(premPct, 1)}%)</small></strong>
          </div>
          <div class="sticky-row">
            <span>Макс. закуп (+${targetPct}%)</span>
            <strong>${formatMoney(deal.maxBuy, curr)}</strong>
          </div>
        </div>
      `;
    }

    container.querySelector('#stickyMobileToggle')?.addEventListener('click', () => {
      stickyPrefs.mobileOpen = !stickyPrefs.mobileOpen;
      const card = container.querySelector('.sticky-calc-card');
      const btn = container.querySelector('#stickyMobileToggle');
      const chev = container.querySelector('.sticky-mobile-chev');
      if (card) card.classList.toggle('is-open', stickyPrefs.mobileOpen);
      if (btn) btn.setAttribute('aria-expanded', String(stickyPrefs.mobileOpen));
      if (chev) chev.textContent = stickyPrefs.mobileOpen ? '▲' : '▼';
    });

    container.querySelectorAll('[data-stype]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.stype;
        if (type === 'chervonets') {
          if (stickyPrefs.selectedCatId === 'chervonets') return;
          stickyPrefs.selectedCatId = 'chervonets';
          stickyPrefs.selectedCoinId = null;
        } else {
          if (stickyPrefs.selectedCatId !== 'chervonets') return;
          stickyPrefs.selectedCatId = stickyPrefs.lastNikolaiCatId || 'nikolai-10r';
          stickyPrefs.selectedCoinId = null;
        }
        renderWidget();
      });
    });

    container.querySelectorAll('[data-sdenom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.sdenom;
        if (!id || id === stickyPrefs.selectedCatId) return;
        stickyPrefs.selectedCatId = id;
        stickyPrefs.selectedCoinId = null;
        if (id !== 'chervonets') stickyPrefs.lastNikolaiCatId = id;
        renderWidget();
      });
    });

    container.querySelector('#stickyCoinVariantSelect')?.addEventListener('change', (e) => {
      stickyPrefs.selectedCoinId = e.target.value || null;
      renderWidget();
    });

    container.querySelectorAll('[data-sfmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextFmt = btn.dataset.sfmt;
        if (!nextFmt || nextFmt === stickyPrefs.format) return;
        stickyPrefs.format = nextFmt;
        stickyPrefs.gradeBucket = 'all';
        renderWidget();
      });
    });

    container.querySelectorAll('[data-sgrade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextG = btn.dataset.sgrade;
        if (!nextG || nextG === stickyPrefs.gradeBucket) return;
        stickyPrefs.gradeBucket = nextG;
        renderWidget();
      });
    });

    container.querySelectorAll('[data-scurr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.scurr;
        if (!next || next === stickyPrefs.inputCurrency) return;
        const old = stickyPrefs.inputCurrency;
        dealState.buyPrice = roundInputAmount(convertFromUsd(convertToUsd(dealState.buyPrice, old), next), next);
        dealState.sellPrice = roundInputAmount(convertFromUsd(convertToUsd(dealState.sellPrice, old), next), next);
        dealState.curr = next;
        stickyPrefs.inputCurrency = next;

        container.querySelectorAll('[data-scurr]').forEach((b) => b.classList.toggle('active', b.dataset.scurr === next));
        container.querySelectorAll('.sc-sym').forEach((s) => { s.textContent = getCurrencySymbol(next); });
        const buyEl = container.querySelector('#stickyBuyInput');
        const sellEl = container.querySelector('#stickySellInput');
        if (buyEl) buyEl.value = dealState.buyPrice;
        if (sellEl) sellEl.value = dealState.sellPrice;
        updateStickyOut();
      });
    });

    container.querySelector('#stickyQtyInput')?.addEventListener('input', (e) => {
      stickyPrefs.qty = Math.max(1, parseInt(e.target.value, 10) || 1);
      updateStickyOut();
    });

    container.querySelector('#stickyBuyInput')?.addEventListener('input', (e) => {
      dealState.buyPrice = Math.max(0, parseFloat(e.target.value) || 0);
      updateStickyOut();
    });

    container.querySelector('#stickySellInput')?.addEventListener('input', (e) => {
      dealState.sellPrice = Math.max(0, parseFloat(e.target.value) || 0);
      updateStickyOut();
    });

    container.querySelectorAll('[data-sbuy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mult = parseFloat(btn.dataset.sbuy) || 1;
        const scrap = getScrapInCurrency(coinDef, stickyPrefs.inputCurrency);
        dealState.buyPrice = roundInputAmount(scrap * mult, stickyPrefs.inputCurrency);
        const el = container.querySelector('#stickyBuyInput');
        if (el) el.value = dealState.buyPrice;
        updateStickyOut();
      });
    });

    container.querySelectorAll('[data-ssell]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mult = parseFloat(btn.dataset.ssell) || 1.1;
        dealState.sellPrice = roundInputAmount(dealState.buyPrice * mult, stickyPrefs.inputCurrency);
        const el = container.querySelector('#stickySellInput');
        if (el) el.value = dealState.sellPrice;
        updateStickyOut();
      });
    });

    const refreshBtn = container.querySelector('#stickyCalcRefreshBtn');
    refreshBtn?.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      refreshBtn.classList.add('spinning');
      try {
        await loadRates(true);
        if (typeof onRatesRefreshed === 'function') {
          onRatesRefreshed();
        } else {
          renderWidget();
        }
      } finally {
        if (document.body.contains(refreshBtn)) {
          refreshBtn.disabled = false;
          refreshBtn.classList.remove('spinning');
        }
      }
    });

    updateStickyOut();
  }

  renderWidget();
}
