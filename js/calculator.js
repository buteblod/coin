// Калькулятор закупа и маржи золотых монет 900 пробы для Беларуси (с автокурсом bsdm.by)
import { CATEGORIES } from '../data/catalog.js';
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

const TAX_MODES = {
  turnover: { label: 'Налог с выручки (УСН)', defaultRate: 6 },
  npd_by: { label: 'НПД Беларусь (с выручки)', defaultRate: 10 },
  profit: { label: 'Налог с прибыли (маржи)', defaultRate: 13 },
  none: { label: 'Без налога', defaultRate: 0 },
};

const calcState = {
  initialized: false,
  coinId: 'nikolai-10r',
  customWeightGr: 8.6,
  qty: 1,
  inputCurrency: 'BYN',
  customBsdm900Byn: null,
  buyPrice: 0,
  sellPrice: 0,
  taxMode: 'turnover',
  taxRate: 6,
  extraExpense: 0,
  targetNetPct: 5,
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
  if (curr === 'BYN') return Math.round(val);
  if (curr === 'USD') return Math.round(val);
  return Math.round(val / 100) * 100;
}

function fmtCurrPair(amount, baseCurr, targetCurr) {
  const usd = convertToUsd(amount, baseCurr);
  return formatMoney(convertFromUsd(usd, targetCurr), targetCurr);
}

function fmtMulti(amount, baseCurr, includeSign = false) {
  const order = ['BYN', 'USD', 'RUB'];
  const prefix = includeSign && amount > 0 ? '+' : '';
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

function ensureInitialized() {
  if (calcState.initialized) return;
  const coin = getCoinDef('nikolai-10r');
  const scrapByn = coin.weightGr * getEffectiveBsdm900();
  calcState.buyPrice = Math.round(scrapByn * 1.08);
  calcState.sellPrice = Math.round(scrapByn * 1.18);
  calcState.initialized = true;
}

function computeDeal({ buy, sell, expense, taxMode, taxRate, targetNetPct }) {
  const gross = sell - buy;
  const t = taxMode === 'none' ? 0 : Math.max(0, Math.min(99, Number(taxRate) || 0)) / 100;
  const target = Math.max(0, Number(targetNetPct) || 0) / 100;

  let tax = 0;
  if (taxMode === 'turnover' || taxMode === 'npd_by') {
    tax = Math.max(0, sell) * t;
  } else if (taxMode === 'profit') {
    tax = Math.max(0, sell - buy - expense) * t;
  }

  const net = sell - buy - expense - tax;
  const roiPct = buy > 0 ? (net / buy) * 100 : 0;
  const netMarginPct = sell > 0 ? (net / sell) * 100 : 0;
  const grossPct = buy > 0 ? (gross / buy) * 100 : 0;

  let breakEvenSell = buy + expense;
  if (taxMode === 'turnover' || taxMode === 'npd_by') {
    breakEvenSell = t < 0.99 ? (buy + expense) / (1 - t) : Infinity;
  }

  let maxBuy = 0;
  if (taxMode === 'turnover' || taxMode === 'npd_by') {
    maxBuy = (sell * (1 - t) - expense) / (1 + target);
  } else if (taxMode === 'profit') {
    const denom = 1 - t + target;
    maxBuy = denom > 0 ? ((sell - expense) * (1 - t)) / denom : 0;
  } else {
    maxBuy = (sell - expense) / (1 + target);
  }
  maxBuy = Math.max(0, maxBuy);

  let targetSell = buy * (1 + target) + expense;
  if (taxMode === 'turnover' || taxMode === 'npd_by') {
    targetSell = t < 0.99 ? (buy * (1 + target) + expense) / (1 - t) : Infinity;
  } else if (taxMode === 'profit') {
    targetSell = t < 0.99 ? buy + expense + (buy * target) / (1 - t) : Infinity;
  }

  return { gross, grossPct, tax, net, roiPct, netMarginPct, breakEvenSell, maxBuy, targetSell };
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

export function renderCalculatorPage(container, { getCategoryMarketStats, onRatesRefreshed } = {}) {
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

  const taxOptionsHtml = Object.entries(TAX_MODES).map(([key, def]) => (
    `<option value="${key}" ${calcState.taxMode === key ? 'selected' : ''}>${escapeHtml(def.label)}</option>`
  )).join('');

  const asOfText = bsdm.asOf ? formatDateRuShort(bsdm.asOf) : '—';
  const lastUpdatedText = ratesState.updatedAtMinsk ? ` · обновл. ${escapeHtml(ratesState.updatedAtMinsk)} (Минск)` : '';

  container.innerHTML = `
    <div class="calc-page">
      <div class="calc-header">
        <div>
          <h1 class="page-title">Калькулятор закупа и маржи (Беларусь)</h1>
          <p class="calc-subtitle">Расчёт сделки с учётом живой цены лома 900 пробы <strong>bsdm.by</strong>, налогов и целевой чистой прибыли в <strong>BYN</strong>, <strong>₽</strong> и <strong>$</strong>.</p>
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

      <div class="calc-presets" role="group" aria-label="Быстрые пресеты">
        <span class="calc-presets-label">Быстрые сценарии:</span>
        <button type="button" class="calc-preset-btn" data-preset="by-10r">РБ: 10 руб. (от лома bsdm.by)</button>
        <button type="button" class="calc-preset-btn" data-preset="ru-10r">Пример РФ: 10 руб. (115 → 125 тыс. ₽)</button>
        <button type="button" class="calc-preset-btn" data-preset="ru-5r">Пример РФ: 5 руб. (55 → 65 тыс. ₽)</button>
        <button type="button" class="calc-preset-btn" data-preset="by-npd">НПД РБ 10% (10 руб.)</button>
      </div>

      <div class="calc-grid">
        <section class="card calc-card">
          <h2 class="calc-card-title">Параметры сделки</h2>

          <div class="calc-row-2">
            <div class="calc-field">
              <label for="calcCoinSelect">Монета (900 проба)</label>
              <select id="calcCoinSelect">${coinOptionsHtml}</select>
            </div>
            <div class="calc-field">
              <label for="calcQtyInput">Количество (шт.)</label>
              <input type="number" id="calcQtyInput" min="1" step="1" value="${calcState.qty}">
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
                <button type="button" class="calc-curr-btn ${calcState.inputCurrency === 'RUB' ? 'active' : ''}" data-curr="RUB">₽</button>
                <button type="button" class="calc-curr-btn ${calcState.inputCurrency === 'USD' ? 'active' : ''}" data-curr="USD">$</button>
              </div>
            </div>
            <div class="calc-field">
              <label for="calcCustomRateInput">
                Курс лома 900 (BYN/г)
                <button type="button" class="calc-inline-reset" id="calcResetRateBtn" ${isCustomRate ? '' : 'hidden'}>Сбросить к bsdm.by</button>
              </label>
              <input type="number" id="calcCustomRateInput" min="1" step="0.01" value="${rate900.toFixed(2)}" placeholder="${(bsdm.gold900PerGramByn || 316.98).toFixed(2)}">
            </div>
          </div>

          <div class="calc-divider"></div>

          <div class="calc-field">
            <label for="calcBuyInput">Цена закупки за 1 монету (<span class="calc-curr-sym">${getCurrencySymbol(calcState.inputCurrency)}</span>)</label>
            <input type="number" id="calcBuyInput" min="0" step="any" value="${calcState.buyPrice}">
            <div class="calc-quick-pills">
              <button type="button" class="calc-pill" data-buy-mult="1">= Лом bsdm.by</button>
              <button type="button" class="calc-pill" data-buy-mult="1.05">+5% к лому</button>
              <button type="button" class="calc-pill" data-buy-mult="1.10">+10% к лому</button>
              <button type="button" class="calc-pill" data-buy-mult="1.15">+15% к лому</button>
            </div>
          </div>

          <div class="calc-field">
            <label for="calcSellInput">Цена продажи за 1 монету (<span class="calc-curr-sym">${getCurrencySymbol(calcState.inputCurrency)}</span>)</label>
            <input type="number" id="calcSellInput" min="0" step="any" value="${calcState.sellPrice}">
            <div class="calc-quick-pills">
              <button type="button" class="calc-pill" data-sell-mult="1.08">+8% к закупу</button>
              <button type="button" class="calc-pill" data-sell-mult="1.10">+10%</button>
              <button type="button" class="calc-pill" data-sell-mult="1.15">+15%</button>
              <button type="button" class="calc-pill calc-pill-cis" id="calcQuickCisBtn" hidden>Средняя СНГ</button>
            </div>
          </div>

          <div class="calc-divider"></div>

          <div class="calc-row-tax">
            <div class="calc-field">
              <label for="calcTaxModeSelect">Налоговый режим</label>
              <select id="calcTaxModeSelect">${taxOptionsHtml}</select>
            </div>
            <div class="calc-field">
              <label for="calcTaxRateInput">Ставка (%)</label>
              <input type="number" id="calcTaxRateInput" min="0" max="99" step="0.5" value="${calcState.taxRate}" ${calcState.taxMode === 'none' ? 'disabled' : ''}>
            </div>
          </div>

          <div class="calc-row-2">
            <div class="calc-field">
              <label for="calcExpenseInput">Доп. расходы на 1 шт. (<span class="calc-curr-sym">${getCurrencySymbol(calcState.inputCurrency)}</span>)</label>
              <input type="number" id="calcExpenseInput" min="0" step="any" value="${calcState.extraExpense}" placeholder="Доставка, слаб, комиссия">
            </div>
            <div class="calc-field">
              <label for="calcTargetNetInput">Целевая чистая прибыль (%)</label>
              <input type="number" id="calcTargetNetInput" min="0" max="200" step="0.5" value="${calcState.targetNetPct}">
            </div>
          </div>
        </section>

        <section class="card calc-card calc-results-card" id="calcOutputs"></section>
      </div>

      <section class="card calc-ref-card">
        <div class="calc-ref-head">
          <div>
            <h2 class="calc-card-title">Сводная таблица закупа по всем номиналам (РБ, 900 проба)</h2>
            <p class="calc-ref-sub" id="calcRefSub">Кликните по строке, чтобы загрузить номинал и его расчёт в калькулятор.</p>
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
                <th>Мин. продажа в 0</th>
                <th id="calcRefTargetHead">Продажа (+целевая)</th>
                <th>Средняя СНГ</th>
              </tr>
            </thead>
            <tbody id="calcRefTableBody"></tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  function getMarketStats(coinId) {
    if (typeof getCategoryMarketStats !== 'function' || coinId === 'custom') {
      return { cisAvgUsd: null, cisCount: 0, euAvgUsd: null, euCount: 0 };
    }
    return getCategoryMarketStats(coinId) || { cisAvgUsd: null, cisCount: 0, euAvgUsd: null, euCount: 0 };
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
    const expense = Math.max(0, Number(calcState.extraExpense) || 0);
    const taxMode = calcState.taxMode;
    const taxRate = taxMode === 'none' ? 0 : Math.max(0, Math.min(99, Number(calcState.taxRate) || 0));
    const targetNetPct = Math.max(0, Number(calcState.targetNetPct) || 0);

    const rate900Now = getEffectiveBsdm900();
    const scrapCurr = getScrapInCurrency(coin, curr);
    const scrapByn = coin.weightGr * rate900Now;
    const spotCurr = getSpotInCurrency(coin, curr);
    const spotUsd = getMetalPriceUsd(coin.pureGoldOz);
    const scrapSpreadPct = spotCurr > 0 ? ((scrapCurr - spotCurr) / spotCurr) * 100 : 0;

    const premiumVsScrap = buy - scrapCurr;
    const premiumVsScrapPct = scrapCurr > 0 ? (premiumVsScrap / scrapCurr) * 100 : 0;

    const deal = computeDeal({ buy, sell, expense, taxMode, taxRate, targetNetPct });
    const mkt = getMarketStats(coin.id);

    const quickCisBtn = container.querySelector('#calcQuickCisBtn');
    if (quickCisBtn) {
      if (mkt.cisAvgUsd && mkt.cisAvgUsd > 0) {
        const cisVal = convertFromUsd(mkt.cisAvgUsd, curr);
        quickCisBtn.hidden = false;
        quickCisBtn.textContent = `Средняя СНГ (${formatMoney(cisVal, curr)})`;
        quickCisBtn.dataset.cisVal = String(roundInputAmount(cisVal, curr));
      } else {
        quickCisBtn.hidden = true;
      }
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
    if (deal.net > 0 && deal.roiPct >= 2) profitClass = 'is-positive';
    else if (deal.net > 0) profitClass = 'is-warn';

    const otherCurrs = ['BYN', 'USD', 'RUB'].filter((c) => c !== curr);
    const otherProfitLine = otherCurrs.map((c) => {
      const val = convertFromUsd(convertToUsd(deal.net, curr), c);
      return `<span>${fmtSignedMoney(val, c)}</span>`;
    }).join('<span class="calc-dot">·</span>');

    const taxLabel = taxMode === 'none'
      ? 'Налог (0%)'
      : `${TAX_MODES[taxMode].label} (${fmtNum(taxRate, taxRate % 1 === 0 ? 0 : 1)}%)`;

    const totalBlockHtml = qty > 1 ? `
      <div class="calc-batch-box">
        <div class="calc-batch-title">Итого на партию (${qty} шт.)</div>
        <div class="calc-batch-grid">
          <div><span>Закуп</span><strong>${formatMoney(buy * qty, curr)}</strong></div>
          <div><span>Выручка</span><strong>${formatMoney(sell * qty, curr)}</strong></div>
          <div><span>Налог + расх.</span><strong>${formatMoney((deal.tax + expense) * qty, curr)}</strong></div>
          <div><span>Чистая</span><strong class="${deal.net >= 0 ? 'txt-green' : 'txt-red'}">${fmtSignedMoney(deal.net * qty, curr)}</strong></div>
        </div>
      </div>
    ` : '';

    const outputsEl = container.querySelector('#calcOutputs');
    if (outputsEl) {
      outputsEl.innerHTML = `
        <h2 class="calc-card-title">Ориентиры по металлу и рынку <span class="calc-card-pill">${escapeHtml(coin.short)} · 1 шт.</span></h2>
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
            <span class="calc-mkt-label">Средняя СНГ (Мешок)</span>
            <strong class="calc-mkt-val">${mkt.cisAvgUsd ? formatMoney(convertFromUsd(mkt.cisAvgUsd, curr), curr) : '—'}</strong>
            <span class="calc-mkt-sub">${mkt.cisAvgUsd ? `${fmtCurrPair(mkt.cisAvgUsd, 'USD', 'BYN')} · ${mkt.cisCount} прод.` : 'нет данных'}</span>
          </div>
          <div class="calc-mkt-box">
            <span class="calc-mkt-label">Средняя EU (аукционы)</span>
            <strong class="calc-mkt-val">${mkt.euAvgUsd ? formatMoney(convertFromUsd(mkt.euAvgUsd, curr), curr) : '—'}</strong>
            <span class="calc-mkt-sub">${mkt.euAvgUsd ? `${fmtCurrPair(mkt.euAvgUsd, 'USD', 'BYN')} · ${mkt.euCount} прод.` : 'нет данных'}</span>
          </div>
        </div>

        <div class="calc-profit-hero ${profitClass}">
          <div class="calc-profit-top">
            <span class="calc-profit-label">Чистая прибыль на 1 монету (на руки)</span>
            <span class="calc-profit-roi">ROI к закупу: <strong>${deal.roiPct >= 0 ? '+' : ''}${fmtNum(deal.roiPct, 1)}%</strong></span>
          </div>
          <div class="calc-profit-main">${fmtSignedMoney(deal.net, curr)}</div>
          <div class="calc-profit-sub">
            ${otherProfitLine}
            <span class="calc-dot">·</span>
            <span>Маржа к выручке: ${fmtNum(deal.netMarginPct, 1)}%</span>
          </div>
        </div>

        ${totalBlockHtml}

        <div class="calc-summary-rows">
          <div class="calc-srow">
            <span>Премия закупа к лому bsdm.by</span>
            <span class="calc-srow-val ${premiumVsScrap <= 0 ? 'txt-green' : ''}">
              <strong>${fmtSignedMoney(premiumVsScrap, curr)}</strong>
              <small>(${premiumVsScrapPct >= 0 ? '+' : ''}${fmtNum(premiumVsScrapPct, 1)}%)</small>
            </span>
          </div>
          <div class="calc-srow">
            <span>Грязная маржа (Продажа − Закупка)</span>
            <span class="calc-srow-val">
              <strong>${fmtSignedMoney(deal.gross, curr)}</strong>
              <small>(${deal.grossPct >= 0 ? '+' : ''}${fmtNum(deal.grossPct, 1)}%)</small>
              <div class="calc-srow-multi">${fmtMulti(deal.gross, curr, true)}</div>
            </span>
          </div>
          <div class="calc-srow">
            <span>${escapeHtml(taxLabel)}</span>
            <span class="calc-srow-val txt-muted-dark">
              <strong>−${formatMoney(deal.tax, curr)}</strong>
              <div class="calc-srow-multi">${fmtMulti(deal.tax, curr, false)}</div>
            </span>
          </div>
          ${expense > 0 ? `
          <div class="calc-srow">
            <span>Доп. расходы на 1 монету</span>
            <span class="calc-srow-val txt-muted-dark">
              <strong>−${formatMoney(expense, curr)}</strong>
            </span>
          </div>` : ''}
        </div>

        <div class="calc-guardrails">
          <div class="calc-guard-box">
            <span class="calc-guard-label">Точка безубыточности (мин. продажа в 0)</span>
            <strong class="calc-guard-val">${Number.isFinite(deal.breakEvenSell) ? formatMoney(deal.breakEvenSell, curr) : '—'}</strong>
            <span class="calc-guard-sub">${Number.isFinite(deal.breakEvenSell) ? fmtMulti(deal.breakEvenSell, curr) : 'проверьте ставку налога'}</span>
          </div>
          <div class="calc-guard-box">
            <span class="calc-guard-label">Макс. закуп под +${fmtNum(targetNetPct, targetNetPct % 1 === 0 ? 0 : 1)}% чистыми</span>
            <strong class="calc-guard-val">${formatMoney(deal.maxBuy, curr)}</strong>
            <span class="calc-guard-sub">${fmtMulti(deal.maxBuy, curr)}</span>
          </div>
        </div>
      `;
    }

    // Сводная таблица по всем 5 номиналам (считаем с текущей премией к лому, ограниченной -20..+100%, иначе +8%)
    const usedPremiumPct = Number.isFinite(premiumVsScrapPct) && premiumVsScrapPct >= -20 && premiumVsScrapPct <= 100
      ? premiumVsScrapPct
      : 8;
    const buyHead = container.querySelector('#calcRefBuyHead');
    if (buyHead) buyHead.textContent = `Закуп (${usedPremiumPct >= 0 ? '+' : ''}${fmtNum(usedPremiumPct, 1)}% к лому)`;
    const targetHead = container.querySelector('#calcRefTargetHead');
    if (targetHead) targetHead.textContent = `Продажа (+${fmtNum(targetNetPct, targetNetPct % 1 === 0 ? 0 : 1)}% чистыми)`;

    const refBody = container.querySelector('#calcRefTableBody');
    if (refBody) {
      refBody.innerHTML = CALC_COINS.map((c) => {
        const sByn = c.weightGr * rate900Now;
        const bCurr = roundInputAmount(getScrapInCurrency(c, curr) * (1 + usedPremiumPct / 100), curr);
        const rowDeal = computeDeal({
          buy: bCurr,
          sell: bCurr,
          expense,
          taxMode,
          taxRate,
          targetNetPct,
        });
        const cm = getMarketStats(c.id);
        const isActive = calcState.coinId === c.id;
        return `
          <tr class="calc-ref-row ${isActive ? 'active' : ''}" data-ref-coin="${c.id}" data-ref-buy="${bCurr}" data-ref-sell="${Number.isFinite(rowDeal.targetSell) ? roundInputAmount(rowDeal.targetSell, curr) : bCurr}">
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
              <strong>${Number.isFinite(rowDeal.breakEvenSell) ? formatMoney(rowDeal.breakEvenSell, curr) : '—'}</strong>
              <div class="calc-ref-tiny">${Number.isFinite(rowDeal.breakEvenSell) ? fmtCurrPair(rowDeal.breakEvenSell, curr, curr === 'BYN' ? 'USD' : 'BYN') : ''}</div>
            </td>
            <td>
              <strong class="txt-green">${Number.isFinite(rowDeal.targetSell) ? formatMoney(rowDeal.targetSell, curr) : '—'}</strong>
              <div class="calc-ref-tiny">${Number.isFinite(rowDeal.targetSell) ? fmtCurrPair(rowDeal.targetSell, curr, curr === 'BYN' ? 'USD' : 'BYN') : ''}</div>
            </td>
            <td>
              ${cm.cisAvgUsd ? `<strong>${formatMoney(convertFromUsd(cm.cisAvgUsd, curr), curr)}</strong><div class="calc-ref-tiny">${cm.cisCount} прод.</div>` : '<span class="muted">—</span>'}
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
          calcState.buyPrice = bVal;
          calcState.sellPrice = sVal;
          const sel = container.querySelector('#calcCoinSelect');
          if (sel) sel.value = cid;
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

  function isCustomRateNow() {
    return Number.isFinite(calcState.customBsdm900Byn) && calcState.customBsdm900Byn > 0;
  }

  function applyPreset(presetId) {
    const coinSelect = container.querySelector('#calcCoinSelect');
    const customRow = container.querySelector('#calcCustomWeightRow');
    const buyEl = container.querySelector('#calcBuyInput');
    const sellEl = container.querySelector('#calcSellInput');
    const taxModeEl = container.querySelector('#calcTaxModeSelect');
    const taxRateEl = container.querySelector('#calcTaxRateInput');
    const expEl = container.querySelector('#calcExpenseInput');

    if (presetId === 'by-10r') {
      calcState.inputCurrency = 'BYN';
      calcState.coinId = 'nikolai-10r';
      const scrap = getScrapInCurrency(getCoinDef('nikolai-10r'), 'BYN');
      calcState.buyPrice = Math.round(scrap * 1.08);
      calcState.sellPrice = Math.round(scrap * 1.18);
      calcState.taxMode = 'turnover';
      calcState.taxRate = 6;
      calcState.extraExpense = 0;
    } else if (presetId === 'ru-10r') {
      calcState.inputCurrency = 'RUB';
      calcState.coinId = 'nikolai-10r';
      calcState.buyPrice = 115000;
      calcState.sellPrice = 125000;
      calcState.taxMode = 'turnover';
      calcState.taxRate = 6;
      calcState.extraExpense = 0;
    } else if (presetId === 'ru-5r') {
      calcState.inputCurrency = 'RUB';
      calcState.coinId = 'nikolai-5r';
      calcState.buyPrice = 55000;
      calcState.sellPrice = 65000;
      calcState.taxMode = 'turnover';
      calcState.taxRate = 6;
      calcState.extraExpense = 0;
    } else if (presetId === 'by-npd') {
      calcState.inputCurrency = 'BYN';
      calcState.coinId = 'nikolai-10r';
      const scrap = getScrapInCurrency(getCoinDef('nikolai-10r'), 'BYN');
      calcState.buyPrice = Math.round(scrap * 1.05);
      calcState.sellPrice = Math.round(scrap * 1.22);
      calcState.taxMode = 'npd_by';
      calcState.taxRate = 10;
      calcState.extraExpense = 0;
    }

    if (coinSelect) coinSelect.value = calcState.coinId;
    if (customRow) customRow.hidden = calcState.coinId !== 'custom';
    if (buyEl) buyEl.value = calcState.buyPrice;
    if (sellEl) sellEl.value = calcState.sellPrice;
    if (taxModeEl) taxModeEl.value = calcState.taxMode;
    if (taxRateEl) {
      taxRateEl.value = calcState.taxRate;
      taxRateEl.disabled = calcState.taxMode === 'none';
    }
    if (expEl) expEl.value = calcState.extraExpense;
    syncCurrencySymbols();
    updateOutputsAndTable();
  }

  // Слушатели событий
  const coinSelect = container.querySelector('#calcCoinSelect');
  coinSelect?.addEventListener('change', () => {
    const prevBuy = Number(calcState.buyPrice) || 0;
    const prevScrap = getScrapInCurrency(getCoinDef(calcState.coinId), calcState.inputCurrency);
    const ratio = prevScrap > 0 && prevBuy > 0 ? prevBuy / prevScrap : 1.08;
    const sellRatio = prevBuy > 0 && calcState.sellPrice > 0 ? calcState.sellPrice / prevBuy : 1.1;

    calcState.coinId = coinSelect.value;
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
      calcState.extraExpense = roundInputAmount(convertFromUsd(convertToUsd(calcState.extraExpense, oldCurr), nextCurr), nextCurr);
      calcState.inputCurrency = nextCurr;
      const buyEl = container.querySelector('#calcBuyInput');
      const sellEl = container.querySelector('#calcSellInput');
      const expEl = container.querySelector('#calcExpenseInput');
      if (buyEl) buyEl.value = calcState.buyPrice;
      if (sellEl) sellEl.value = calcState.sellPrice;
      if (expEl) expEl.value = calcState.extraExpense;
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

  container.querySelector('#calcQuickCisBtn')?.addEventListener('click', (e) => {
    const val = parseFloat(e.currentTarget.dataset.cisVal);
    if (Number.isFinite(val) && val > 0) {
      calcState.sellPrice = val;
      const sellEl = container.querySelector('#calcSellInput');
      if (sellEl) sellEl.value = val;
      updateOutputsAndTable();
    }
  });

  container.querySelector('#calcTaxModeSelect')?.addEventListener('change', (e) => {
    const mode = e.target.value;
    calcState.taxMode = mode;
    calcState.taxRate = TAX_MODES[mode]?.defaultRate ?? 0;
    const rateEl = container.querySelector('#calcTaxRateInput');
    if (rateEl) {
      rateEl.value = calcState.taxRate;
      rateEl.disabled = mode === 'none';
    }
    updateOutputsAndTable();
  });

  container.querySelector('#calcTaxRateInput')?.addEventListener('input', (e) => {
    calcState.taxRate = Math.max(0, Math.min(99, parseFloat(e.target.value) || 0));
    updateOutputsAndTable();
  });

  container.querySelector('#calcExpenseInput')?.addEventListener('input', (e) => {
    calcState.extraExpense = Math.max(0, parseFloat(e.target.value) || 0);
    updateOutputsAndTable();
  });

  container.querySelector('#calcTargetNetInput')?.addEventListener('input', (e) => {
    calcState.targetNetPct = Math.max(0, Math.min(200, parseFloat(e.target.value) || 0));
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

// === КОМПАКТНЫЙ ЛИПКИЙ КАЛЬКУЛЯТОР В ПРАВОЙ КОЛОНКЕ СТРАНИЦЫ МОНЕТЫ ===
const stickyPrefs = {
  inputCurrency: 'BYN',
  taxMode: 'turnover',
  taxRate: 6,
  extraExpense: 0,
  targetNetPct: 5,
  qty: 1,
};

const stickyCoinDeals = new Map();

export function renderStickyCoinCalculator(container, { coin, cat, specs, cisAvgUsd, euAvgUsd, onRatesRefreshed } = {}) {
  if (!container || !coin || !specs) return;

  const weightGr = Number(specs.weightGr) || 8.6;
  const pureGoldGr = Number(specs.pureGoldGr) || (weightGr * 0.9);
  const pureGoldOz = Number(specs.pureGoldOz) || (pureGoldGr / 31.1034768);
  const coinDef = {
    id: coin.id,
    label: cat?.navLabel || specs.denomination || 'Монета',
    short: `${cat?.navLabel || ''} ${coin.year || ''}`.trim(),
    weightGr,
    pureGoldGr,
    pureGoldOz,
  };

  function getDealState() {
    const curr = stickyPrefs.inputCurrency;
    let saved = stickyCoinDeals.get(coin.id);
    if (!saved) {
      const scrap = getScrapInCurrency(coinDef, curr);
      const buy = roundInputAmount(scrap * 1.08, curr);
      let sell = roundInputAmount(scrap * 1.18, curr);
      if (cisAvgUsd && cisAvgUsd > 0) {
        const cisCurr = roundInputAmount(convertFromUsd(cisAvgUsd, curr), curr);
        if (cisCurr >= buy * 1.03) sell = cisCurr;
      }
      saved = { curr, buyPrice: buy, sellPrice: sell };
      stickyCoinDeals.set(coin.id, saved);
    } else if (saved.curr !== curr) {
      saved.buyPrice = roundInputAmount(convertFromUsd(convertToUsd(saved.buyPrice, saved.curr), curr), curr);
      saved.sellPrice = roundInputAmount(convertFromUsd(convertToUsd(saved.sellPrice, saved.curr), curr), curr);
      saved.curr = curr;
    }
    return saved;
  }

  const dealState = getDealState();
  const rate900 = getEffectiveBsdm900();
  const scrapByn = weightGr * rate900;
  const bsdm = getBsdmState();
  const asOfText = bsdm.asOf ? formatDateRuShort(bsdm.asOf) : '—';
  const sym = getCurrencySymbol(stickyPrefs.inputCurrency);

  container.innerHTML = `
    <div class="sticky-calc-card">
      <div class="sticky-calc-head">
        <div>
          <h3 class="sticky-calc-title">Калькулятор закупа (РБ)</h3>
          <div class="sticky-calc-sub">${escapeHtml(coinDef.label)} · ${fmtNum(weightGr, weightGr % 1 === 0 ? 1 : 2)} г (900)</div>
        </div>
        <div class="sticky-calc-head-actions">
          <button type="button" class="sticky-icon-btn" id="stickyCalcRefreshBtn" title="Обновить курс bsdm.by и валют">↻</button>
          <a href="#/calculator" class="sticky-full-link" title="Открыть полный калькулятор со сводной таблицей">Полный ↗</a>
        </div>
      </div>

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
          <button type="button" class="calc-curr-btn ${stickyPrefs.inputCurrency === 'RUB' ? 'active' : ''}" data-scurr="RUB">₽</button>
          <button type="button" class="calc-curr-btn ${stickyPrefs.inputCurrency === 'USD' ? 'active' : ''}" data-scurr="USD">$</button>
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
          <button type="button" class="sticky-pill" data-sbuy="1.05">+5%</button>
          <button type="button" class="sticky-pill" data-sbuy="1.10">+10%</button>
          <button type="button" class="sticky-pill" data-sbuy="1.15">+15%</button>
        </div>
      </div>

      <div class="sticky-field">
        <label for="stickySellInput">Продажа за 1 шт. (<span class="sc-sym">${sym}</span>)</label>
        <input type="number" id="stickySellInput" min="0" step="any" value="${dealState.sellPrice}">
        <div class="sticky-pills">
          <button type="button" class="sticky-pill" data-ssell="1.08">+8%</button>
          <button type="button" class="sticky-pill" data-ssell="1.10">+10%</button>
          <button type="button" class="sticky-pill" data-ssell="1.15">+15%</button>
          ${cisAvgUsd && cisAvgUsd > 0 ? `<button type="button" class="sticky-pill sticky-pill-cis" id="stickyCisBtn">Ср. СНГ</button>` : ''}
        </div>
      </div>

      <div class="sticky-row-tax">
        <div class="sticky-field">
          <label for="stickyTaxMode">Налог</label>
          <select id="stickyTaxMode">
            <option value="turnover" ${stickyPrefs.taxMode === 'turnover' ? 'selected' : ''}>УСН (с выручки)</option>
            <option value="npd_by" ${stickyPrefs.taxMode === 'npd_by' ? 'selected' : ''}>НПД РБ (10%)</option>
            <option value="profit" ${stickyPrefs.taxMode === 'profit' ? 'selected' : ''}>С прибыли</option>
            <option value="none" ${stickyPrefs.taxMode === 'none' ? 'selected' : ''}>Без налога</option>
          </select>
        </div>
        <div class="sticky-field">
          <label for="stickyTaxRate">%</label>
          <input type="number" id="stickyTaxRate" min="0" max="99" step="0.5" value="${stickyPrefs.taxRate}" ${stickyPrefs.taxMode === 'none' ? 'disabled' : ''}>
        </div>
        <div class="sticky-field">
          <label for="stickyExpInput">Расх.</label>
          <input type="number" id="stickyExpInput" min="0" step="any" value="${stickyPrefs.extraExpense}">
        </div>
      </div>

      <div id="stickyCalcOut"></div>
    </div>
  `;

  function updateStickyOut() {
    const curr = stickyPrefs.inputCurrency;
    const qty = Math.max(1, Math.round(Number(stickyPrefs.qty) || 1));
    const buy = Math.max(0, Number(dealState.buyPrice) || 0);
    const sell = Math.max(0, Number(dealState.sellPrice) || 0);
    const expense = Math.max(0, Number(stickyPrefs.extraExpense) || 0);
    const taxMode = stickyPrefs.taxMode;
    const taxRate = taxMode === 'none' ? 0 : Math.max(0, Math.min(99, Number(stickyPrefs.taxRate) || 0));
    const targetNetPct = stickyPrefs.targetNetPct || 5;

    const scrapCurr = getScrapInCurrency(coinDef, curr);
    const prem = buy - scrapCurr;
    const premPct = scrapCurr > 0 ? (prem / scrapCurr) * 100 : 0;

    const deal = computeDeal({ buy, sell, expense, taxMode, taxRate, targetNetPct });

    let cls = 'is-negative';
    if (deal.net > 0 && deal.roiPct >= 2) cls = 'is-positive';
    else if (deal.net > 0) cls = 'is-warn';

    const otherCurrs = ['BYN', 'USD', 'RUB'].filter((c) => c !== curr);
    const otherLine = otherCurrs.map((c) => {
      const v = convertFromUsd(convertToUsd(deal.net, curr), c);
      return `${fmtSignedMoney(v, c)}`;
    }).join(' · ');

    const euLine = euAvgUsd && euAvgUsd > 0 ? `EU: ${formatMoney(convertFromUsd(euAvgUsd, curr), curr)}` : '';
    const cisLine = cisAvgUsd && cisAvgUsd > 0 ? `СНГ: ${formatMoney(convertFromUsd(cisAvgUsd, curr), curr)}` : '';
    const marketLine = [cisLine, euLine].filter(Boolean).join(' · ');

    const outEl = container.querySelector('#stickyCalcOut');
    if (!outEl) return;
    outEl.innerHTML = `
      <div class="sticky-profit-box ${cls}">
        <div class="sticky-profit-top">
          <span>Чистая прибыль (1 шт.)</span>
          <strong>ROI ${deal.roiPct >= 0 ? '+' : ''}${fmtNum(deal.roiPct, 1)}%</strong>
        </div>
        <div class="sticky-profit-val">${fmtSignedMoney(deal.net, curr)}</div>
        <div class="sticky-profit-sub">${otherLine}</div>
        ${qty > 1 ? `<div class="sticky-batch-line">За ${qty} шт.: <strong>${fmtSignedMoney(deal.net * qty, curr)}</strong> (закуп ${formatMoney(buy * qty, curr)})</div>` : ''}
      </div>

      <div class="sticky-rows">
        <div class="sticky-row">
          <span>К лому bsdm.by</span>
          <strong class="${prem <= 0 ? 'txt-green' : ''}">${fmtSignedMoney(prem, curr)} <small>(${premPct >= 0 ? '+' : ''}${fmtNum(premPct, 1)}%)</small></strong>
        </div>
        <div class="sticky-row">
          <span>Грязная маржа</span>
          <strong>${fmtSignedMoney(deal.gross, curr)} <small>(${deal.grossPct >= 0 ? '+' : ''}${fmtNum(deal.grossPct, 1)}%)</small></strong>
        </div>
        <div class="sticky-row">
          <span>Налог${taxMode === 'none' ? '' : ` (${fmtNum(taxRate, taxRate % 1 === 0 ? 0 : 1)}%)`}</span>
          <strong class="txt-muted-dark">−${formatMoney(deal.tax, curr)}</strong>
        </div>
      </div>

      <div class="sticky-guards">
        <div class="sticky-guard">
          <span>Продажа в 0</span>
          <strong>${Number.isFinite(deal.breakEvenSell) ? formatMoney(deal.breakEvenSell, curr) : '—'}</strong>
        </div>
        <div class="sticky-guard">
          <span>Макс. закуп (+${targetNetPct}%)</span>
          <strong>${formatMoney(deal.maxBuy, curr)}</strong>
        </div>
      </div>

      ${marketLine ? `<div class="sticky-mkt-note">${marketLine}</div>` : ''}
    `;
  }

  // Слушатели событий
  container.querySelectorAll('[data-scurr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.scurr;
      if (!next || next === stickyPrefs.inputCurrency) return;
      const old = stickyPrefs.inputCurrency;
      dealState.buyPrice = roundInputAmount(convertFromUsd(convertToUsd(dealState.buyPrice, old), next), next);
      dealState.sellPrice = roundInputAmount(convertFromUsd(convertToUsd(dealState.sellPrice, old), next), next);
      dealState.curr = next;
      stickyPrefs.extraExpense = roundInputAmount(convertFromUsd(convertToUsd(stickyPrefs.extraExpense, old), next), next);
      stickyPrefs.inputCurrency = next;

      container.querySelectorAll('[data-scurr]').forEach((b) => b.classList.toggle('active', b.dataset.scurr === next));
      container.querySelectorAll('.sc-sym').forEach((s) => { s.textContent = getCurrencySymbol(next); });
      const buyEl = container.querySelector('#stickyBuyInput');
      const sellEl = container.querySelector('#stickySellInput');
      const expEl = container.querySelector('#stickyExpInput');
      if (buyEl) buyEl.value = dealState.buyPrice;
      if (sellEl) sellEl.value = dealState.sellPrice;
      if (expEl) expEl.value = stickyPrefs.extraExpense;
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

  container.querySelector('#stickyCisBtn')?.addEventListener('click', () => {
    if (!cisAvgUsd || cisAvgUsd <= 0) return;
    dealState.sellPrice = roundInputAmount(convertFromUsd(cisAvgUsd, stickyPrefs.inputCurrency), stickyPrefs.inputCurrency);
    const el = container.querySelector('#stickySellInput');
    if (el) el.value = dealState.sellPrice;
    updateStickyOut();
  });

  container.querySelector('#stickyTaxMode')?.addEventListener('change', (e) => {
    const mode = e.target.value;
    stickyPrefs.taxMode = mode;
    stickyPrefs.taxRate = TAX_MODES[mode]?.defaultRate ?? 0;
    const rateEl = container.querySelector('#stickyTaxRate');
    if (rateEl) {
      rateEl.value = stickyPrefs.taxRate;
      rateEl.disabled = mode === 'none';
    }
    updateStickyOut();
  });

  container.querySelector('#stickyTaxRate')?.addEventListener('input', (e) => {
    stickyPrefs.taxRate = Math.max(0, Math.min(99, parseFloat(e.target.value) || 0));
    updateStickyOut();
  });

  container.querySelector('#stickyExpInput')?.addEventListener('input', (e) => {
    stickyPrefs.extraExpense = Math.max(0, parseFloat(e.target.value) || 0);
    updateStickyOut();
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
        updateStickyOut();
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

