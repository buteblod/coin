import { CONFIG } from '../config.js';
import {
  CATEGORIES,
  getCategoryById,
  getCoinById,
  getCoinsByCategory,
  getCoinSpecs,
  getCoinTitle,
  getCoinImages,
} from '../data/catalog.js';
import {
  loadRates,
  getRatesState,
  getBsdmState,
  getMetalValueForDisplay,
  formatUsd,
  formatMoney,
  formatGoldTicker,
  convertFromUsd,
  convertToUsd,
} from './rates.js';
import {
  loadMarketData,
  loadEuSalesData,
  loadCisSalesData,
  parseCsv,
  normalizeSaleRecord,
  classifySlabGroup,
  fetchSalesFromCsvUrl,
  getSavedSheetUrl,
  saveSheetUrl,
  saveCustomSales,
  clearCustomSource,
} from './dataLoader.js';
import { renderSalesChart, destroyChart } from './chart.js';
import { renderCalculatorPage, renderStickyCoinCalculator } from './calculator.js';

const CURRENCY_STORAGE_KEY = 'gold_coins_currency_v1';
const MARKET_STORAGE_KEY = 'gold_coins_market_v1';

const appState = {
  currency: (() => {
    try {
      const c = localStorage.getItem(CURRENCY_STORAGE_KEY);
      return ['USD', 'RUB', 'EUR', 'BYN'].includes(c) ? c : CONFIG.defaultCurrency;
    } catch {
      return CONFIG.defaultCurrency;
    }
  })(),
  globalMarket: (() => {
    try {
      const m = localStorage.getItem(MARKET_STORAGE_KEY);
      return ['all', 'eu', 'cis'].includes(m) ? m : 'all';
    } catch {
      return 'all';
    }
  })(),
  euSales: [],
  euSalesByCoin: new Map(),
  euSourceInfo: { sourceType: 'coinstrail', sourceLabel: 'Европа (аукционы)', sourceDetail: '' },
  cisSales: [],
  cisSalesByCoin: new Map(),
  cisSourceInfo: { sourceType: 'empty', sourceLabel: 'Не загружено', sourceDetail: '' },
  marketByCoin: {},
  // Навигация
  currentView: 'home',
  homeFilter: 'all',
  currentCoinId: null,
  currentCategoryId: null,
  expandedCategories: new Set(['nikolai-10r']),
  // Вкладка на странице монеты: 'compare' | 'eu' | 'cis'
  activeMarketTab: 'compare',
  // Вкладка в модальном окне: 'eu' | 'cis'
  modalMarket: 'eu',
  // Фильтры внутренней страницы
  filters: {
    condition: 'all',
    grade: 'all',
    grader: 'all',
    slabGroup: 'all',
    auction: 'all',
    other: 'all',
    yearFrom: null,
    yearTo: null,
    includeCommission: true,
    showSales: true,
    showTrend: true,
    showMetal: true,
  },
  sort: { field: 'date', dir: 'desc' },
};

function indexSales(sales) {
  const map = new Map();
  sales.forEach((s) => {
    if (!map.has(s.coinId)) map.set(s.coinId, []);
    map.get(s.coinId).push(s);
  });
  return map;
}

function setEuData(loaded) {
  appState.euSales = loaded.sales || [];
  appState.euSalesByCoin = indexSales(appState.euSales);
  appState.euSourceInfo = loaded;
}

function setCisData(loaded) {
  appState.cisSales = loaded.sales || [];
  appState.cisSalesByCoin = indexSales(appState.cisSales);
  appState.cisSourceInfo = loaded;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getEffectiveUsd(sale, includeCommission) {
  if (typeof sale.priceUsd !== 'number' || sale.priceUsd <= 0) return null;
  if (sale.market === 'cis') {
    const pct = Number.isFinite(sale.commissionPct) ? sale.commissionPct : CONFIG.defaultCisCommissionPct;
    return includeCommission ? sale.priceUsd * (1 + pct / 100) : sale.priceUsd;
  }
  if (!includeCommission) return sale.priceUsd;
  const pct = Number.isFinite(sale.commissionPct) ? sale.commissionPct : CONFIG.defaultBuyerPremiumPct;
  return sale.priceUsd * (1 + pct / 100);
}

function getEuCoinStats(coinId, includeCommission = true) {
  const coinSales = appState.euSalesByCoin.get(coinId) || [];
  const market = appState.marketByCoin[coinId] || null;
  const tiered = coinSales.filter((s) => s.tier && typeof s.priceUsd === 'number' && s.priceUsd > 0);

  if (tiered.length > 0) {
    const euTiered = tiered.filter((s) => s.region === 'EU');
    const usjpTiered = tiered.filter((s) => s.region === 'US/JP');
    const euEff = euTiered.map((s) => getEffectiveUsd(s, includeCommission)).sort((a, b) => a - b);
    const usjpEff = usjpTiered.map((s) => getEffectiveUsd(s, includeCommission)).sort((a, b) => a - b);
    const avgUsd = euEff.length ? euEff.reduce((a, b) => a + b, 0) / euEff.length : null;
    const usjpAvgUsd = usjpEff.length ? usjpEff.reduce((a, b) => a + b, 0) / usjpEff.length : null;
    return {
      avgUsd,
      lowUsd: euEff.length ? euEff[Math.floor((euEff.length - 1) * 0.1)] : null,
      highUsd: euEff.length ? euEff[Math.floor((euEff.length - 1) * 0.9)] : null,
      trendPct: null,
      total: euTiered.length,
      recent: 0,
      useMarket: false,
      hasVerifiedEu: true,
      usjpAvgUsd,
      usjpCount: usjpTiered.length,
      allTieredCount: tiered.length,
    };
  }

  const useMarket = appState.euSourceInfo.sourceType === 'coinstrail' && market;

  if (useMarket) {
    const ps = market.priceSummary;
    const bucket = ps ? (includeCommission ? ps.withFees : ps.withoutFees) : null;
    const avgUsd = (bucket && Number.isFinite(bucket.trend) && bucket.trend > 0)
      ? bucket.trend
      : (market.approxPrices && market.approxPrices.USD ? market.approxPrices.USD : null);
    return {
      avgUsd,
      lowUsd: bucket && bucket.corridor ? bucket.corridor.lower : null,
      highUsd: bucket && bucket.corridor ? bucket.corridor.upper : null,
      trendPct: bucket && Number.isFinite(bucket.trendChangePercent) ? bucket.trendChangePercent : null,
      total: (market.counts && market.counts.totalLots) ? market.counts.totalLots : coinSales.length,
      recent: (market.counts && market.counts.currentCount) ? market.counts.currentCount : 0,
      useMarket: true,
      hasVerifiedEu: false,
      usjpAvgUsd: null,
      usjpCount: 0,
    };
  }

  const priced = coinSales.filter((s) => typeof s.priceUsd === 'number' && s.priceUsd > 0);
  const effPrices = priced.map((s) => getEffectiveUsd(s, includeCommission)).sort((a, b) => a - b);
  const avgUsd = effPrices.length ? effPrices.reduce((a, b) => a + b, 0) / effPrices.length : null;
  return {
    avgUsd,
    lowUsd: effPrices.length ? effPrices[Math.floor((effPrices.length - 1) * 0.1)] : null,
    highUsd: effPrices.length ? effPrices[Math.floor((effPrices.length - 1) * 0.9)] : null,
    trendPct: null,
    total: coinSales.length,
    recent: 0,
    useMarket: false,
    hasVerifiedEu: false,
    usjpAvgUsd: null,
    usjpCount: 0,
  };
}

function getCategoryMarketStats(catId) {
  const catCoins = getCoinsByCategory(catId);
  const cisPrices = [];
  const euPrices = [];
  const buckets = { intl: [], ru: [], raw: [] };
  catCoins.forEach((coin) => {
    const cSales = appState.cisSalesByCoin.get(coin.id) || [];
    cSales.forEach((s) => {
      const val = getEffectiveUsd(s, true);
      if (typeof val === 'number' && val > 0) {
        cisPrices.push(val);
        const grp = s.slabGroup || classifySlabGroup(s.grader);
        if (buckets[grp]) buckets[grp].push(val);
      }
    });
    const eSales = appState.euSalesByCoin.get(coin.id) || [];
    eSales.forEach((s) => {
      const val = getEffectiveUsd(s, true);
      if (typeof val === 'number' && val > 0) euPrices.push(val);
    });
  });
  const summarize = (arr) => ({
    count: arr.length,
    avgUsd: arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null,
  });
  return {
    cisAvgUsd: cisPrices.length ? cisPrices.reduce((a, b) => a + b, 0) / cisPrices.length : null,
    cisCount: cisPrices.length,
    cisBreakdown: {
      intl: summarize(buckets.intl),
      ru: summarize(buckets.ru),
      raw: summarize(buckets.raw),
    },
    euAvgUsd: euPrices.length ? euPrices.reduce((a, b) => a + b, 0) / euPrices.length : null,
    euCount: euPrices.length,
  };
}

function computeRecentStats(salesList, windowDays = 90) {
  const priced = (salesList || []).filter((s) => {
    const val = getEffectiveUsd(s, true);
    return typeof val === 'number' && val > 0;
  });
  if (!priced.length) {
    return { avgUsd: null, count: 0, periodLabel: '', latestDate: null };
  }

  const dates = priced
    .map((s) => String(s.date || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const latestDate = dates.length ? dates[dates.length - 1] : null;

  const filterByDays = (days) => {
    if (!latestDate) return priced;
    const baseMs = Date.parse(`${latestDate}T12:00:00Z`);
    if (!Number.isFinite(baseMs)) return priced;
    const cutoffIso = new Date(baseMs - days * 86400000).toISOString().slice(0, 10);
    return priced.filter((s) => {
      const d = String(s.date || '').slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= cutoffIso;
    });
  };

  let subset = filterByDays(windowDays);
  let periodLabel = '3 мес.';
  if (subset.length < 3 && priced.length > subset.length) {
    const wider = filterByDays(180);
    if (wider.length >= 3 || wider.length > subset.length) {
      subset = wider;
      periodLabel = '6 мес.';
    }
  }
  if (subset.length < 3 && priced.length > subset.length) {
    subset = priced;
    periodLabel = 'все';
  }
  if (!subset.length) {
    subset = priced;
    periodLabel = 'все';
  }

  const vals = subset.map((s) => getEffectiveUsd(s, true)).sort((a, b) => a - b);
  let avgUsd = null;
  if (vals.length >= 5) {
    const trim = Math.floor(vals.length * 0.1);
    const trimmed = vals.slice(trim, vals.length - trim);
    const used = trimmed.length ? trimmed : vals;
    avgUsd = used.reduce((a, b) => a + b, 0) / used.length;
  } else if (vals.length > 0) {
    avgUsd = vals.reduce((a, b) => a + b, 0) / vals.length;
  }

  return { avgUsd, count: subset.length, periodLabel, latestDate };
}

function getRecentMarketHints({ catId, coinId = null } = {}) {
  const catCoins = catId ? getCoinsByCategory(catId) : [];
  const catCis = [];
  const catEu = [];
  catCoins.forEach((c) => {
    (appState.cisSalesByCoin.get(c.id) || []).forEach((s) => catCis.push(s));
    (appState.euSalesByCoin.get(c.id) || []).forEach((s) => catEu.push(s));
  });

  const groupCis = (list) => ({
    raw: list.filter((s) => (s.slabGroup || classifySlabGroup(s.grader)) === 'raw'),
    ru: list.filter((s) => (s.slabGroup || classifySlabGroup(s.grader)) === 'ru'),
    intl: list.filter((s) => (s.slabGroup || classifySlabGroup(s.grader)) === 'intl'),
  });

  const catGroups = groupCis(catCis);
  const coinCis = coinId ? (appState.cisSalesByCoin.get(coinId) || []) : null;
  const coinEu = coinId ? (appState.euSalesByCoin.get(coinId) || []) : null;
  const coinGroups = coinCis ? groupCis(coinCis) : null;

  const resolveVariant = (coinList, catList) => {
    if (coinList && coinList.length > 0) {
      const coinStats = computeRecentStats(coinList, 90);
      if (coinStats.count > 0 && coinStats.avgUsd) {
        return { ...coinStats, isCategoryFallback: false };
      }
    }
    const catStats = computeRecentStats(catList, 90);
    return { ...catStats, isCategoryFallback: Boolean(coinId && catStats.count > 0) };
  };

  return {
    raw: resolveVariant(coinGroups?.raw, catGroups.raw),
    ru: resolveVariant(coinGroups?.ru, catGroups.ru),
    intl: resolveVariant(coinGroups?.intl, catGroups.intl),
    eu: resolveVariant(coinEu, catEu),
  };
}

function classifyCalcGradeBucket(sale) {
  const g = String((sale && (sale.grade || sale.condition)) || '').toUpperCase();
  if (/PF\s*\d*|PROOF/.test(g)) return 'PF';
  if (/MS\s*(6[7-9]|70)/.test(g)) return 'MS67+';
  if (/MS\s*66/.test(g)) return 'MS66';
  if (/MS\s*65/.test(g)) return 'MS65';
  if (/MS\s*64/.test(g)) return 'MS64';
  if (/MS\s*63/.test(g)) return 'MS63';
  if (/MS\s*62/.test(g)) return 'MS62';
  if (/MS\s*6[01]/.test(g)) return 'MS60-61';
  if (/\bAU\b|AU\s*5\d|AUNC/.test(g)) return 'AU';
  if (/\bUNC\b|\bBU\b/.test(g)) return 'UNC';
  if (/\bXF\b|\bEF\b|\bVF\b|XF\s*4\d|VF\s*\d/.test(g)) return 'VF-XF';
  return '';
}

function getGradedMarketHint({ catId, coinId = null, format = 'raw', gradeBucket = 'all' } = {}) {
  const catCoins = catId ? getCoinsByCategory(catId) : [];
  const catCis = [];
  const catEu = [];
  catCoins.forEach((c) => {
    (appState.cisSalesByCoin.get(c.id) || []).forEach((s) => catCis.push(s));
    (appState.euSalesByCoin.get(c.id) || []).forEach((s) => catEu.push(s));
  });

  const coinCis = coinId ? (appState.cisSalesByCoin.get(coinId) || []) : [];
  const coinEu = coinId ? (appState.euSalesByCoin.get(coinId) || []) : [];

  const filterCis = (list) => list.filter((s) => (s.slabGroup || classifySlabGroup(s.grader)) === format);
  const filterEu = (list) => {
    if (format === 'intl') {
      const intlOnly = list.filter((s) => (s.slabGroup || classifySlabGroup(s.grader)) === 'intl');
      return intlOnly.length ? intlOnly : list;
    }
    if (format === 'raw') {
      return list.filter((s) => !s.grader || (s.slabGroup || classifySlabGroup(s.grader)) === 'raw');
    }
    return list;
  };
  const filterGrade = (list) => (gradeBucket === 'all' ? list : list.filter((s) => classifyCalcGradeBucket(s) === gradeBucket));

  const catCisFmt = filterCis(catCis);
  const coinCisFmt = filterCis(coinCis);
  const catEuFmt = filterEu(catEu);
  const coinEuFmt = filterEu(coinEu);

  const countBuckets = (list) => {
    const counts = { all: list.length };
    list.forEach((s) => {
      const b = classifyCalcGradeBucket(s);
      if (b) counts[b] = (counts[b] || 0) + 1;
    });
    return counts;
  };
  const coinCounts = countBuckets(coinCisFmt);
  const catCounts = countBuckets(catCisFmt);
  const gradeCounts = {};
  const allKeys = new Set([...Object.keys(coinCounts), ...Object.keys(catCounts)]);
  allKeys.forEach((k) => {
    gradeCounts[k] = { coinCount: coinCounts[k] || 0, catCount: catCounts[k] || 0 };
  });

  const resolve = (coinList, catList) => {
    if (coinId && coinList.length > 0) {
      const cs = computeRecentStats(coinList, 90);
      if (cs.count > 0 && cs.avgUsd) return { ...cs, isCategoryFallback: false };
    }
    const cats = computeRecentStats(catList, 90);
    return { ...cats, isCategoryFallback: Boolean(coinId && cats.count > 0) };
  };

  return {
    cis: resolve(filterGrade(coinCisFmt), filterGrade(catCisFmt)),
    eu: resolve(filterGrade(coinEuFmt), filterGrade(catEuFmt)),
    gradeCounts,
    hasProof: (catCounts.PF || 0) > 0 || (coinCounts.PF || 0) > 0 || catEu.some((s) => classifyCalcGradeBucket(s) === 'PF'),
  };
}

function getCisCoinStats(coinId, includeCommission = true) {
  const coinSales = appState.cisSalesByCoin.get(coinId) || [];
  const priced = coinSales.filter((s) => typeof s.priceUsd === 'number' && s.priceUsd > 0);
  const effPrices = priced.map((s) => getEffectiveUsd(s, includeCommission)).sort((a, b) => a - b);
  const avgUsd = effPrices.length ? effPrices.reduce((a, b) => a + b, 0) / effPrices.length : null;
  return {
    avgUsd,
    lowUsd: effPrices.length ? effPrices[Math.floor((effPrices.length - 1) * 0.1)] : null,
    highUsd: effPrices.length ? effPrices[Math.floor((effPrices.length - 1) * 0.9)] : null,
    total: coinSales.length,
  };
}

function getCisBreakdown(coinId, includeCommission = true) {
  const coinSales = appState.cisSalesByCoin.get(coinId) || [];
  const buckets = { intl: [], ru: [], raw: [] };
  coinSales.forEach((s) => {
    const grp = s.slabGroup || classifySlabGroup(s.grader);
    const val = getEffectiveUsd(s, includeCommission);
    if (typeof val === 'number' && val > 0) {
      buckets[grp].push(val);
    }
  });
  const summarize = (arr) => ({
    count: arr.length,
    avgUsd: arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null,
  });
  return {
    intl: summarize(buckets.intl),
    ru: summarize(buckets.ru),
    raw: summarize(buckets.raw),
  };
}

function buildCisSegmentsBarHtml(coinId, includeCommission, interactive = true) {
  const br = getCisBreakdown(coinId, includeCommission);
  const activeGrp = appState.filters.slabGroup || 'all';
  const defs = [
    { key: 'intl', label: 'NGC / PCGS', data: br.intl },
    { key: 'ru', label: 'РФ-слабы (NGS / DNC / ННР / CPRC / КЦС / NRG / RNGA / GIN / ANG / ЦИКЦ)', data: br.ru },
    { key: 'raw', label: 'Без слаба (голая)', data: br.raw },
  ];
  return `
    <div class="cis-segments-bar" role="group" aria-label="Сегменты цен СНГ (Мешок)">
      ${defs.map((d) => {
        const isActive = interactive && activeGrp === d.key;
        const valText = d.data.avgUsd ? formatUsd(d.data.avgUsd, appState.currency) : '—';
        const subText = d.data.count > 0 ? `${d.data.count} прод. · клик — фильтр` : 'нет загруженных проходов';
        if (!interactive) {
          return `
            <div class="cis-segment-card static">
              <span class="cis-seg-label"><span class="cis-seg-dot ${d.key}"></span>${escapeHtml(d.label)}</span>
              <span class="cis-seg-value ${d.data.avgUsd ? '' : 'muted'}">${valText}</span>
              <span class="cis-seg-sub">${subText}</span>
            </div>
          `;
        }
        return `
          <button type="button" class="cis-segment-card ${isActive ? 'active' : ''}" data-slab-group="${d.key}">
            <span class="cis-seg-label"><span class="cis-seg-dot ${d.key}"></span>${escapeHtml(d.label)}</span>
            <span class="cis-seg-value ${d.data.avgUsd ? '' : 'muted'}">${valText}</span>
            <span class="cis-seg-sub">${subText}</span>
          </button>
        `;
      }).join('')}
    </div>
  `;
}

function formatDateRu(iso) {
  if (!iso) return '—';
  const d = new Date(iso + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function renderTopbarMeta() {
  const ticker = formatGoldTicker(appState.currency);
  const tickerWrap = document.getElementById('goldTicker');
  const labelEl = tickerWrap ? tickerWrap.querySelector('.gold-label') : null;
  const spotEl = document.getElementById('goldSpotValue');
  const unitEl = tickerWrap ? tickerWrap.querySelector('.gold-unit') : null;
  if (labelEl) labelEl.textContent = ticker.label;
  if (spotEl) spotEl.textContent = ticker.value;
  if (unitEl) unitEl.textContent = ticker.unit;
  if (tickerWrap) tickerWrap.title = ticker.title;

  const metaEl = document.getElementById('ratesMetaText');
  if (metaEl) {
    const rs = getRatesState();
    const labelMap = {
      live: 'Онлайн-курсы',
      partial: 'Частично онлайн',
      cache: 'Из кэша',
      fallback: 'Базовые курсы (оффлайн)',
    };
    const r = rs.rates;
    const bsdm = getBsdmState();
    const bsdmText = appState.currency === 'BYN'
      ? ` · Скупка 900: ${(bsdm.gold900PerGramByn || 316.98).toFixed(2).replace('.', ',')} BYN/г (bsdm.by)`
      : '';
    metaEl.textContent = `(${labelMap[rs.source] || rs.source}: 1$ = ${r.RUB.toFixed(1)} ₽, ${r.EUR.toFixed(2)} €, ${r.BYN.toFixed(2)} BYN${bsdmText})`;
  }

  document.querySelectorAll('#marketSwitcher button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.globalMarket === appState.globalMarket);
  });

  document.querySelectorAll('#currencySwitcher button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.currency === appState.currency);
  });

  const srcLabel = document.getElementById('sourceLabel');
  if (srcLabel) {
    const euTotal = appState.euSourceInfo.sourceType === 'coinstrail'
      ? Object.values(appState.marketByCoin).reduce((s, m) => s + ((m.counts && m.counts.totalLots) || 0), 0)
      : appState.euSales.length;
    const cisTotal = appState.cisSales.length;
    srcLabel.textContent = `EU: ${euTotal.toLocaleString('ru-RU')} · СНГ: ${cisTotal}`;
  }
}

function getNavCoinShortLabel(coin) {
  let label = String(coin.year);
  if (coin.mintMark) label += ` (${coin.mintMark})`;
  const d = (coin.description || '').toLowerCase();
  if (d.includes('две последние')) label += ' · 2 буквы';
  else if (d.includes('три последние')) label += ' · 3 буквы';
  else if (d.includes('180')) label += ' · 180°';
  else if (d.includes('гладкий гурт')) label += ' · гладкий гурт';
  return label;
}

function renderSidebar() {
  const nav = document.getElementById('sidebarNav');
  if (!nav) return;

  const groups = [
    { id: 'gold-nikolai', label: 'Золото (Николай II)' },
    { id: 'rsfsr-ussr', label: 'РСФСР и СССР' },
  ];

  const totalCoinsAll = CATEGORIES.reduce((sum, c) => sum + getCoinsByCategory(c.id).length, 0);
  const homeActive = appState.currentView === 'home';
  const calcActive = appState.currentView === 'calculator';

  const groupsHtml = groups.map((g) => {
    const cats = CATEGORIES.filter((c) => c.group === g.id);
    const itemsHtml = cats.map((cat) => {
      const catCoins = getCoinsByCategory(cat.id);
      const isCatActive = !homeActive && !calcActive && appState.currentCategoryId === cat.id;
      const isExpanded = appState.expandedCategories.has(cat.id);

      const subItemsHtml = catCoins.map((coin) => {
        const isCoinActive = appState.currentCoinId === coin.id;
        const label = getNavCoinShortLabel(coin);
        let badgeHtml = '';
        if (coin.bitkin && coin.bitkin !== '-') {
          badgeHtml = `<span class="nav-sub-badge">${escapeHtml(coin.bitkin)}</span>`;
        } else if (coin.mintageProof && coin.mintageProof !== '-') {
          badgeHtml = `<span class="nav-sub-badge pf">PF</span>`;
        }
        return `
          <a href="#/coin/${coin.id}" class="nav-subitem ${isCoinActive ? 'active' : ''}" data-coin="${coin.id}" title="${escapeHtml(getCoinTitle(coin))}">
            <span class="nav-subitem-label">${escapeHtml(label)}</span>
            ${badgeHtml}
          </a>
        `;
      }).join('');

      return `
        <div class="nav-cat-block ${isExpanded ? 'expanded' : ''}" data-cat-block="${cat.id}">
          <div class="nav-cat-row ${isCatActive && !appState.currentCoinId ? 'active' : ''}">
            <a href="#/category/${cat.id}" class="nav-item ${isCatActive ? 'active' : ''}" data-cat="${cat.id}">
              <span>${escapeHtml(cat.navLabel)}</span>
              <span class="nav-count">${catCoins.length}</span>
            </a>
            <button type="button" class="nav-cat-toggle" data-toggle-cat="${cat.id}" aria-label="Показать погодовку ${escapeHtml(cat.navLabel)}" aria-expanded="${isExpanded}">▼</button>
          </div>
          <div class="nav-sublist">${subItemsHtml}</div>
        </div>
      `;
    }).join('');

    return `
      <div class="nav-group" data-group="${g.id}">
        <button type="button" class="nav-group-header">
          <span>${escapeHtml(g.label)}</span>
          <span class="nav-group-chevron">▲</span>
        </button>
        <div class="nav-group-items">${itemsHtml}</div>
      </div>
    `;
  }).join('');

  nav.innerHTML = `
    <a href="#/" class="nav-home-link ${homeActive ? 'active' : ''}">
      <span>Главная (все монеты)</span>
      <span class="nav-count">${totalCoinsAll}</span>
    </a>
    <a href="#/calculator" class="nav-home-link nav-calc-link ${calcActive ? 'active' : ''}">
      <span>Калькулятор закупа (РБ)</span>
      <span class="nav-count">BYN</span>
    </a>
    ${groupsHtml}
  `;

  nav.querySelectorAll('.nav-group-header').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('.nav-group').classList.toggle('collapsed');
    });
  });

  nav.querySelectorAll('.nav-cat-toggle').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const catId = btn.dataset.toggleCat;
      if (appState.expandedCategories.has(catId)) {
        appState.expandedCategories.delete(catId);
      } else {
        appState.expandedCategories.add(catId);
      }
      const block = btn.closest('.nav-cat-block');
      const nowExpanded = appState.expandedCategories.has(catId);
      block.classList.toggle('expanded', nowExpanded);
      btn.setAttribute('aria-expanded', String(nowExpanded));
    });
  });

  nav.querySelectorAll('.nav-home-link, .nav-item, .nav-subitem').forEach((a) => {
    a.addEventListener('click', () => closeMobileSidebar());
  });
}

function renderBreadcrumbs(parts) {
  const el = document.getElementById('breadcrumbs');
  if (!el) return;
  el.innerHTML = parts.map((p, idx) => {
    const isLast = idx === parts.length - 1;
    const sep = idx > 0 ? '<span class="crumb-sep">/</span>' : '';
    if (isLast || !p.href) {
      return `${sep}<span class="crumb-current">${escapeHtml(p.label)}</span>`;
    }
    return `${sep}<a href="${p.href}">${escapeHtml(p.label)}</a>`;
  }).join('');
}

function buildCoinPreviewCardHtml(coin) {
  const images = getCoinImages(coin);
  const label = getNavCoinShortLabel(coin);
  const gm = appState.globalMarket || 'all';
  const eu = getEuCoinStats(coin.id, true);
  const cis = getCisCoinStats(coin.id, true);

  let badgeHtml = '';
  if (coin.bitkin && coin.bitkin !== '-') {
    badgeHtml = `<span class="nav-sub-badge">${escapeHtml(coin.bitkin)}</span>`;
  } else if (coin.mintageProof && coin.mintageProof !== '-') {
    badgeHtml = `<span class="nav-sub-badge pf">PF</span>`;
  }

  const renderMarketBlock = (tagClass, tagText, avgUsd, countHtml) => {
    const usdStr = avgUsd ? formatUsd(avgUsd, 'USD') : '—';
    const subpricesHtml = avgUsd
      ? `
        <div class="preview-subprices">
          <span class="preview-subprice ${appState.currency === 'BYN' ? 'active-curr' : ''}">${formatUsd(avgUsd, 'BYN')}</span>
          <span class="subprice-sep">·</span>
          <span class="preview-subprice ${appState.currency === 'RUB' ? 'active-curr' : ''}">${formatUsd(avgUsd, 'RUB')}</span>
        </div>
      `
      : '';
    return `
      <div class="preview-market-block">
        <div class="preview-market-row">
          <span class="preview-market-left">
            <span class="market-tag ${tagClass}">${tagText}</span>
            <span class="coin-preview-price ${avgUsd ? '' : 'muted'} ${appState.currency === 'USD' && avgUsd ? 'active-curr' : ''}">${usdStr}</span>
          </span>
          <span class="coin-preview-sales">${countHtml}</span>
        </div>
        ${subpricesHtml}
      </div>
    `;
  };

  const euRow = renderMarketBlock('eu', 'EU', eu.avgUsd, `${eu.recent > 0 ? '<span class="mini-recent-dot"></span>' : ''}${eu.total}`);
  const cisRow = renderMarketBlock('cis', 'СНГ', cis.avgUsd, `${cis.total > 0 ? cis.total : ''}`);

  return `
    <a href="#/coin/${coin.id}" class="coin-preview-card" title="${escapeHtml(getCoinTitle(coin))}">
      <div class="coin-preview-images">
        <img src="${images.obv}" alt="${escapeHtml(label)} — аверс" loading="lazy" decoding="async" />
        <img src="${images.rev}" alt="${escapeHtml(label)} — реверс" loading="lazy" decoding="async" />
      </div>
      <div class="coin-preview-title-row">
        <span class="coin-preview-year">${escapeHtml(label)}</span>
        ${badgeHtml}
      </div>
      <div class="coin-preview-footer">
        ${gm === 'eu' ? euRow : (gm === 'cis' ? cisRow : `${euRow}${cisRow}`)}
      </div>
    </a>
  `;
}

function formatMetalMultiCurrency(specs) {
  const usd = getMetalValueForDisplay(specs, 'USD');
  const byn = getMetalValueForDisplay(specs, 'BYN');
  const rub = getMetalValueForDisplay(specs, 'RUB');
  const title = [usd.title, byn.title, rub.title].filter(Boolean).join(' | ');
  const html = `<strong>${usd.formatted}</strong> · <strong>${byn.formatted}</strong>${byn.isBsdm ? ' <span class="metal-bsdm-note">(bsdm.by)</span>' : ''} · <strong>${rub.formatted}</strong>${rub.isCbr ? ' <span class="metal-bsdm-note">(ЦБ РФ)</span>' : ''}`;
  return { html, title };
}

function renderGlobalStickyCalculator({ pageMode = 'home', activeCatId = null, coin = null, cisAvgUsd = null, euAvgUsd = null, cisBreakdown = null } = {}) {
  const aside = document.getElementById('globalStickyAside');
  const calcEl = document.getElementById('globalStickyCalc');
  if (!aside || !calcEl) return;
  if (appState.currentView === 'calculator') {
    aside.hidden = true;
    return;
  }
  aside.hidden = false;
  renderStickyCoinCalculator(calcEl, {
    pageMode,
    activeCatId,
    coin,
    cisAvgUsd,
    euAvgUsd,
    cisBreakdown,
    getCategoryMarketStats,
    getRecentMarketHints,
    getGradedMarketHint,
    onRatesRefreshed: () => {
      renderTopbarMeta();
      route();
    },
  });
}

function renderHomePage() {
  destroyChart();
  appState.currentView = 'home';
  appState.currentCategoryId = null;
  appState.currentCoinId = null;
  renderSidebar();

  renderBreadcrumbs([{ label: 'Главная' }]);

  const totalCoinsAll = CATEGORIES.reduce((sum, c) => sum + getCoinsByCategory(c.id).length, 0);
  const filter = appState.homeFilter || 'all';

  const quickChips = [
    { id: 'all', label: `Все (${totalCoinsAll})` },
    { id: 'nikolai-15r', label: '15 рублей' },
    { id: 'nikolai-10r', label: '10 рублей' },
    { id: 'nikolai-7_5r', label: '7,5 рублей' },
    { id: 'nikolai-5r', label: '5 рублей' },
    { id: 'chervonets', label: 'Червонец' },
  ];

  const renderNominationBlock = (cat) => {
    const coins = getCoinsByCategory(cat.id);
    const metalMulti = formatMetalMultiCurrency(cat.specs);
    return `
      <div class="home-nomination">
        <div class="home-nomination-header">
          <div class="home-nomination-left">
            <h3><a href="#/category/${cat.id}">${escapeHtml(cat.shortTitle)}</a></h3>
            <span class="home-metal-chip" title="${escapeHtml(metalMulti.title)}">По металлу: ${metalMulti.html}</span>
          </div>
          <a href="#/category/${cat.id}" class="home-table-link">Таблица (${coins.length}) →</a>
        </div>
        <div class="coin-preview-grid">
          ${coins.map(buildCoinPreviewCardHtml).join('')}
        </div>
      </div>
    `;
  };

  const nikolaiCats = CATEGORIES.filter((c) => c.group === 'gold-nikolai' && (filter === 'all' || filter === c.id));
  const ussrCats = CATEGORIES.filter((c) => c.group === 'rsfsr-ussr' && (filter === 'all' || filter === c.id));

  const nikolaiHtml = nikolaiCats.length
    ? `
      <section class="home-section">
        <h2 class="home-section-title">
          <span>Золото (Николай II)</span>
          <small>${nikolaiCats.reduce((s, c) => s + getCoinsByCategory(c.id).length, 0)} монет по номиналам и годам</small>
        </h2>
        ${nikolaiCats.map(renderNominationBlock).join('')}
      </section>
    `
    : '';

  const ussrHtml = ussrCats.length
    ? `
      <section class="home-section">
        <h2 class="home-section-title">
          <span>РСФСР и СССР</span>
          <small>Червонец (10 рублей) «Сеятель» — ${ussrCats.reduce((s, c) => s + getCoinsByCategory(c.id).length, 0)} монет по годам</small>
        </h2>
        ${ussrCats.map(renderNominationBlock).join('')}
      </section>
    `
    : '';

  const gm = appState.globalMarket || 'all';
  const subtitleText = gm === 'eu'
    ? 'Рынок <strong>Европа (аукционы)</strong> — цены с комиссией аукционов'
    : (gm === 'cis'
      ? 'Рынок <strong>СНГ (Мешок · 2026)</strong> — цены на руки (NGC/PCGS, РФ-слабы, без слаба)'
      : 'Два рынка рядом: <strong>EU</strong> — Европа (аукционы, с комиссией) и <strong>СНГ</strong> — Мешок (цена на руки, 2026)');

  const content = document.getElementById('appContent');
  content.innerHTML = `
    <div class="home-header">
      <div>
        <h1 class="page-title">Каталог золотых монет</h1>
        <p class="home-subtitle">${subtitleText}</p>
      </div>
    </div>

    <div class="home-quick-nav" role="group" aria-label="Фильтр по номиналам">
      ${quickChips.map((ch) => `
        <button type="button" class="quick-chip ${filter === ch.id ? 'active' : ''}" data-home-filter="${ch.id}">
          ${escapeHtml(ch.label)}
        </button>
      `).join('')}
    </div>

    ${nikolaiHtml}
    ${ussrHtml}
  `;

  content.querySelectorAll('.quick-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.homeFilter = btn.dataset.homeFilter;
      renderHomePage();
    });
  });

  renderGlobalStickyCalculator({ pageMode: 'home', activeCatId: null });
  document.title = 'Каталог золотых монет: Николай II и Червонец РСФСР/СССР';
}

function renderCategoryPage(categoryId) {
  destroyChart();
  const cat = getCategoryById(categoryId);
  appState.currentView = 'category';
  appState.currentCategoryId = cat.id;
  appState.currentCoinId = null;
  appState.expandedCategories.add(cat.id);
  renderSidebar();

  const coins = getCoinsByCategory(cat.id);
  const metalInfo = getMetalValueForDisplay(cat.specs, appState.currency);

  renderBreadcrumbs([
    { label: 'Главная', href: '#/' },
    { label: cat.groupLabel, href: `#/category/${cat.id}` },
    { label: cat.navLabel },
  ]);

  const gm = appState.globalMarket || 'all';
  const headCols = gm === 'eu'
    ? '<th>Европа<small>аукционы</small></th><th>Продажи<small>EU</small></th>'
    : (gm === 'cis'
      ? '<th>NGC / PCGS<small>СНГ</small></th><th title="NGS, DNC, ННР, CPRC, КЦС, NRG, RNGA, GIN, ANG, ЦИКЦ">РФ-слабы<small>NGS/DNC/ННР/…</small></th><th>Без слаба<small>голая</small></th><th>Продажи<small>СНГ</small></th>'
      : '<th>Европа<small>аукционы</small></th><th>СНГ<small>Мешок</small></th><th>Продажи<small>EU / СНГ</small></th>');

  const rowsHtml = coins.map((coin) => {
    const eu = getEuCoinStats(coin.id, true);
    const cis = getCisCoinStats(coin.id, true);
    const extraVal = cat.extraColType === 'mintageProof' ? (coin.mintageProof || '-') : (coin.bitkin || '-');
    const isRare = cat.extraColType === 'bitkin' && extraVal && extraVal !== '-';

    let marketCells = '';
    if (gm === 'eu') {
      marketCells = `
        <td class="price-cell">${eu.avgUsd ? formatUsd(eu.avgUsd, appState.currency) : '—'}</td>
        <td>
          <div class="sales-badges">
            ${eu.recent > 0 ? `<span class="badge-circle badge-recent" title="EU: сейчас на торгах">${eu.recent}</span>` : ''}
            <span class="badge-circle badge-total" title="EU: всего проходов">${eu.total}</span>
          </div>
        </td>
      `;
    } else if (gm === 'cis') {
      const br = getCisBreakdown(coin.id, true);
      marketCells = `
        <td class="price-cell">${br.intl.avgUsd ? formatUsd(br.intl.avgUsd, appState.currency) : '—'}</td>
        <td class="price-cell">${br.ru.avgUsd ? formatUsd(br.ru.avgUsd, appState.currency) : '—'}</td>
        <td class="price-cell">${br.raw.avgUsd ? formatUsd(br.raw.avgUsd, appState.currency) : '—'}</td>
        <td>
          <div class="sales-badges">
            <span class="badge-circle badge-total" title="СНГ: всего проходов">${cis.total}</span>
          </div>
        </td>
      `;
    } else {
      marketCells = `
        <td class="price-cell">${eu.avgUsd ? formatUsd(eu.avgUsd, appState.currency) : '—'}</td>
        <td class="price-cell">${cis.avgUsd ? formatUsd(cis.avgUsd, appState.currency) : '—'}</td>
        <td>
          <div class="sales-badges">
            ${eu.recent > 0 ? `<span class="badge-circle badge-recent" title="EU: сейчас на торгах">${eu.recent}</span>` : ''}
            <span class="badge-circle badge-total" title="EU: всего проходов">${eu.total}</span>
            ${cis.total > 0 ? `<span class="badge-circle" style="background:#047857;" title="СНГ: проходов Мешка">${cis.total}</span>` : ''}
          </div>
        </td>
      `;
    }

    return `
      <tr data-href="#/coin/${coin.id}">
        <td><a class="coin-year-link" href="#/coin/${coin.id}">${coin.year}</a></td>
        <td>${coin.mintMark ? `(${escapeHtml(coin.mintMark)})` : ''}</td>
        <td class="col-desc">${escapeHtml(coin.description)}</td>
        <td>${escapeHtml(coin.mintageUnc)}</td>
        <td>${isRare ? `<span class="rarity-badge">${escapeHtml(extraVal)}</span>` : escapeHtml(extraVal)}</td>
        ${marketCells}
      </tr>
    `;
  }).join('');

  const content = document.getElementById('appContent');
  content.innerHTML = `
    <h1 class="page-title">${escapeHtml(cat.title)}</h1>

    <section class="card">
      <div class="category-hero">
        <div class="coin-pair">
          <img src="${cat.imageObv}" alt="${escapeHtml(cat.navLabel)} — аверс" loading="lazy" />
          <img src="${cat.imageRev}" alt="${escapeHtml(cat.navLabel)} — реверс" loading="lazy" />
        </div>
        <div class="category-hero-text">
          <h2>${escapeHtml(cat.shortTitle)}</h2>
          ${cat.subtitle ? `<p>${escapeHtml(cat.subtitle)}</p>` : ''}
          <div class="category-meta-chips">
            <span class="meta-chip">Проба: <strong>900 (0,9)</strong></span>
            <span class="meta-chip">Чистого золота: <strong>${String(cat.specs.pureGoldGr).replace('.', ',')} г</strong> (${cat.specs.pureGoldOz} oz)</span>
            <span class="meta-chip" title="${escapeHtml(formatMetalMultiCurrency(cat.specs).title)}">По металлу сейчас: ${formatMetalMultiCurrency(cat.specs).html}</span>
          </div>
        </div>
      </div>

      <div class="table-wrap">
        <table class="catalog-table">
          <thead>
            <tr>
              <th>Год</th>
              <th>Знак</th>
              <th class="col-desc">Описание</th>
              <th>Тираж<small>UNC</small></th>
              <th>${escapeHtml(cat.extraColLabel)}${cat.extraColSublabel ? `<small>${escapeHtml(cat.extraColSublabel)}</small>` : ''}</th>
              ${headCols}
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>
  `;

  content.querySelectorAll('tbody tr[data-href]').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      window.location.hash = tr.dataset.href;
    });
  });

  renderGlobalStickyCalculator({ pageMode: 'category', activeCatId: cat.id });
  document.title = `${cat.title} — Каталог золотых монет`;
}

function resetCoinFilters(coinSales) {
  const years = coinSales.map((s) => Number(String(s.date || '').slice(0, 4))).filter((y) => y > 1990);
  const minY = years.length ? Math.min(...years) : 2012;
  const maxY = years.length ? Math.max(...years) : 2026;
  appState.filters = {
    condition: 'all',
    grade: 'all',
    grader: 'all',
    slabGroup: 'all',
    auction: 'all',
    other: 'all',
    yearFrom: minY,
    yearTo: maxY,
    includeCommission: true,
    showSales: true,
    showTrend: true,
    showMetal: true,
  };
  appState.sort = { field: 'date', dir: 'desc' };
}

function applyFiltersToList(list) {
  const f = appState.filters;
  return list
    .filter((s) => {
      const y = Number(String(s.date || '').slice(0, 4));
      if (f.yearFrom && y && y < f.yearFrom) return false;
      if (f.yearTo && y && y > f.yearTo) return false;
      if (f.condition !== 'all' && s.condition !== f.condition) return false;
      if (f.grade !== 'all' && s.grade !== f.grade) return false;
      if (f.slabGroup && f.slabGroup !== 'all') {
        const grp = s.slabGroup || classifySlabGroup(s.grader);
        if (grp !== f.slabGroup) return false;
      }
      if (f.grader !== 'all') {
        if (f.grader === 'NONE' && s.grader !== '') return false;
        if (f.grader === 'GRP_INTL' && classifySlabGroup(s.grader) !== 'intl') return false;
        if (f.grader === 'GRP_RU' && classifySlabGroup(s.grader) !== 'ru') return false;
        if (f.grader !== 'NONE' && f.grader !== 'GRP_INTL' && f.grader !== 'GRP_RU' && s.grader !== f.grader) return false;
      }
      if (f.auction !== 'all') {
        const ah = (s.auctionHouse || s.auction || '').toLowerCase();
        const target = f.auction.toLowerCase();
        if (!ah.includes(target) && !(s.auction || '').toLowerCase().includes(target)) return false;
      }
      if (f.other === 'graded' && !s.grader) return false;
      if (f.other === 'raw' && s.grader) return false;
      if (f.other === 'withNote' && !s.note) return false;
      return true;
    })
    .map((s) => ({
      ...s,
      effectiveUsd: getEffectiveUsd(s, f.includeCommission),
    }));
}

function sortSalesList(list) {
  const { field, dir } = appState.sort;
  const mult = dir === 'asc' ? 1 : -1;
  return list.slice().sort((a, b) => {
    if (field === 'price') return ((a.effectiveUsd || 0) - (b.effectiveUsd || 0)) * mult;
    if (field === 'auction') return a.auction.localeCompare(b.auction, 'ru') * mult;
    if (field === 'grade') return (a.grade || a.condition).localeCompare(b.grade || b.condition) * mult;
    return String(a.date || '').localeCompare(String(b.date || '')) * mult;
  });
}

function formatCorridor(lowUsd, highUsd) {
  if (lowUsd === null || highUsd === null) return '—';
  if (CONFIG.currencyMeta[appState.currency].position === 'prefix') {
    return `${formatUsd(lowUsd, appState.currency)} – ${formatUsd(highUsd, appState.currency)}`;
  }
  return `${formatUsd(lowUsd, appState.currency, { noSymbol: true })} – ${formatUsd(highUsd, appState.currency)}`;
}

function renderCoinPage(coinId, keepFilters = false) {
  const coin = getCoinById(coinId);
  if (!coin) {
    renderHomePage();
    return;
  }
  const cat = getCategoryById(coin.categoryId);
  const specs = getCoinSpecs(coin);
  const images = getCoinImages(coin);

  const euSales = appState.euSalesByCoin.get(coin.id) || [];
  const cisSales = appState.cisSalesByCoin.get(coin.id) || [];
  const combinedSales = euSales.concat(cisSales);

  if (!keepFilters) {
    appState.activeMarketTab = appState.globalMarket === 'eu'
      ? 'eu'
      : (appState.globalMarket === 'cis' ? 'cis' : 'compare');
    resetCoinFilters(combinedSales);
  }
  const activeTab = appState.activeMarketTab || 'compare';

  appState.currentView = 'coin';
  appState.currentCategoryId = cat.id;
  appState.currentCoinId = coin.id;
  appState.expandedCategories.add(cat.id);
  renderSidebar();

  const title = getCoinTitle(coin);
  renderBreadcrumbs([
    { label: 'Главная', href: '#/' },
    { label: cat.groupLabel, href: `#/category/${cat.id}` },
    { label: cat.navLabel, href: `#/category/${cat.id}` },
    { label: `${coin.year}${coin.mintMark ? ' (' + coin.mintMark + ')' : ''}` },
  ]);

  const market = appState.marketByCoin[coin.id] || null;
  const hasTieredEu = euSales.some((s) => s.tier);
  const useEuMarket = !hasTieredEu && appState.euSourceInfo.sourceType === 'coinstrail' && market;
  const euTotalCount = (useEuMarket && market.counts && market.counts.totalLots) ? market.counts.totalLots : euSales.length;
  const cisTotalCount = cisSales.length;

  const content = document.getElementById('appContent');
  content.innerHTML = `
    <h1 class="page-title">${escapeHtml(title)}</h1>

    <section class="card coin-detail-top">
      <div class="coin-detail-pair">
        <img src="${images.obv}" alt="${escapeHtml(title)} — аверс" />
        <img src="${images.rev}" alt="${escapeHtml(title)} — реверс" />
      </div>
      <div class="coin-photo-credit">${coin.photoCredit ? `Фотография: ${escapeHtml(coin.photoCredit)}` : 'Фотографии: нумизматический каталог'}</div>

      <div class="specs-grid">
        <div class="specs-col">
          <h3>Техническая информация</h3>
          <table class="specs-table">
            <tr><td>Металл</td><td>${escapeHtml(specs.metal)}</td></tr>
            <tr><td>Вес</td><td>${String(specs.weightGr).replace('.', ',')} гр</td></tr>
            <tr><td>Чистого золота</td><td>(${specs.pureGoldOz} oz) ${String(specs.pureGoldGr).replace('.', ',')} гр</td></tr>
            <tr><td>Диаметр</td><td>${escapeHtml(specs.diameterMm)}</td></tr>
            <tr><td>Гурт</td><td>${escapeHtml(specs.edge)}</td></tr>
            <tr><td>Отношение сторон</td><td>${escapeHtml(specs.alignment)}</td></tr>
            <tr><td>Тираж UNC</td><td>${escapeHtml(specs.mintageUnc)}</td></tr>
            ${cat.extraColType === 'mintageProof'
              ? `<tr><td>Тираж PROOF</td><td>${escapeHtml(specs.mintageProof || '-')}</td></tr>`
              : (specs.bitkin && specs.bitkin !== '-' ? `<tr><td>Биткин</td><td>${escapeHtml(specs.bitkin)}</td></tr>` : '')}
          </table>
        </div>
        <div class="specs-col">
          <h3>Описание</h3>
          <table class="specs-table">
            <tr><td>Страна</td><td>${escapeHtml(specs.country)}</td></tr>
            <tr><td>Период</td><td>${escapeHtml(specs.period)}</td></tr>
            <tr><td>Номинал</td><td>${escapeHtml(specs.denomination)}</td></tr>
            <tr><td>Год</td><td>${escapeHtml(specs.year)}</td></tr>
            <tr><td>Правитель</td><td>${escapeHtml(specs.ruler)}</td></tr>
            <tr><td>Монетный двор</td><td>${escapeHtml(specs.mint)}</td></tr>
            <tr><td>Назначение</td><td>${escapeHtml(specs.purpose)}</td></tr>
          </table>
        </div>
      </div>
    </section>

    <div class="section-bar" id="salesSectionBar">Продажи (проходы)</div>
    <section class="card sales-card">
      <div class="market-tabs" role="tablist" aria-label="Рынок продаж">
        <button type="button" class="market-tab ${activeTab === 'compare' ? 'active' : ''}" data-market-tab="compare" role="tab">
          Сравнение (EU vs СНГ)
        </button>
        <button type="button" class="market-tab ${activeTab === 'eu' ? 'active' : ''}" data-market-tab="eu" role="tab">
          Европа (аукционы) <span class="market-tab-count">${euTotalCount}</span>
        </button>
        <button type="button" class="market-tab ${activeTab === 'cis' ? 'active' : ''}" data-market-tab="cis" role="tab">
          СНГ (Мешок) <span class="market-tab-count">${cisTotalCount}</span>
        </button>
      </div>

      <div id="marketTabBody"></div>
    </section>
  `;

  content.querySelectorAll('.market-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.activeMarketTab = btn.dataset.marketTab;
      appState.filters.auction = 'all';
      resetCoinFilters(combinedSales);
      renderCoinPage(coin.id, true);
    });
  });

  renderMarketTabBody(coin, specs, euSales, cisSales, market, useEuMarket);

  const cisStats = getCisCoinStats(coin.id, true);
  const euStats = getEuCoinStats(coin.id, true);
  const cisBreakdown = getCisBreakdown(coin.id, true);
  renderGlobalStickyCalculator({
    pageMode: 'coin',
    activeCatId: cat.id,
    coin,
    cisAvgUsd: cisStats.avgUsd,
    euAvgUsd: euStats.avgUsd,
    cisBreakdown,
  });

  document.title = `${title} — Каталог золотых монет`;
}

function renderMarketTabBody(coin, specs, euSales, cisSales, market, useEuMarket) {
  const body = document.getElementById('marketTabBody');
  const tab = appState.activeMarketTab || 'compare';
  const title = getCoinTitle(coin);

  // Пустое состояние для вкладки СНГ (Мешок), если данные ещё не загружены
  if (tab === 'cis' && cisSales.length === 0) {
    destroyChart();
    const bar = document.getElementById('salesSectionBar');
    if (bar) bar.textContent = 'СНГ (Мешок) — проходы ещё не загружены';
    body.innerHTML = `
      ${buildCisSegmentsBarHtml(coin.id, appState.filters.includeCommission, false)}
      <div class="cis-empty-card">
        <h3>Проходы с Мешка (СНГ) за 2026 год ещё не загружены</h3>
        <p>
          Подключите отдельную Google Таблицу (CSV) или загрузите локальный файл с продажами с <code>meshok.net</code>.
          Цены автоматически разделятся на <strong>NGC / PCGS</strong>, <strong>РФ-слабы (NGS / DNC / ННР / CPRC / КЦС / NRG / RNGA / GIN / ANG / ЦИКЦ)</strong> и <strong>Без слаба (голая)</strong>.
        </p>
        <div class="cis-empty-actions">
          <button type="button" class="btn-primary" id="openCisUploadBtn">Загрузить проходы Мешка (CSV / Таблица)</button>
          <a href="data/template-cis-meshok.csv" download="template-cis-meshok.csv" class="btn-outline">Скачать шаблон для Мешка (.csv)</a>
        </div>
      </div>
    `;
    document.getElementById('openCisUploadBtn').addEventListener('click', () => openModal('cis'));
    return;
  }

  const activeList = tab === 'eu' ? euSales : (tab === 'cis' ? cisSales : euSales.concat(cisSales));
  const years = activeList.map((s) => Number(String(s.date || '').slice(0, 4))).filter((y) => y > 1990);
  const allMinY = years.length ? Math.min(...years) : 2024;
  const allMaxY = years.length ? Math.max(...years) : 2026;
  const yearOptions = [];
  for (let y = allMinY; y <= allMaxY; y++) yearOptions.push(y);

  const conditions = Array.from(new Set(activeList.map((s) => s.condition).filter(Boolean))).sort();
  const grades = Array.from(new Set(activeList.map((s) => s.grade).filter(Boolean))).sort();
  const graders = Array.from(new Set(activeList.map((s) => s.grader).filter(Boolean))).sort();

  const marketAuctions = (tab !== 'cis' && useEuMarket && Array.isArray(market.auctionHouses)) ? market.auctionHouses : [];
  const auctionNamesMap = new Map();
  marketAuctions.forEach((a) => auctionNamesMap.set(a.name, a.count));
  activeList.forEach((s) => {
    const nm = s.auctionHouse || s.auction;
    if (nm && !auctionNamesMap.has(nm)) auctionNamesMap.set(nm, null);
  });
  const auctions = Array.from(auctionNamesMap.entries()).sort((a, b) => (b[1] || 0) - (a[1] || 0) || a[0].localeCompare(b[0], 'ru'));

  // Рекордная продажа для EU
  let recordHtml = '';
  if (tab !== 'cis' && useEuMarket && market.recordSale && market.recordSale.price) {
    const rs = market.recordSale;
    const recUsd = convertToUsd(Number(rs.price), rs.currency || 'USD');
    const origFormatted = formatMoney(Number(rs.price), ['USD', 'RUB', 'EUR', 'BYN'].includes(rs.currency) ? rs.currency : 'USD');
    const showOrig = rs.currency && rs.currency !== appState.currency && ['USD', 'RUB', 'EUR', 'BYN'].includes(rs.currency);
    const displayPrice = showOrig ? `${formatUsd(recUsd, appState.currency)} (${origFormatted})` : `${Number(rs.price).toLocaleString('ru-RU').replace(/\u00a0/g, ' ')} ${rs.currency}`;
    recordHtml = `Рекордная продажа EU — лот ${escapeHtml(rs.lotNumber || '—')}, <strong>${escapeHtml(rs.auctionHouse)}</strong>, <strong>${escapeHtml(displayPrice)}</strong> (${formatDateRu(rs.date)}).`;
  }

  const euTotalCount = (useEuMarket && market.counts && market.counts.totalLots) ? market.counts.totalLots : euSales.length;
  const topAuctionChips = marketAuctions.slice(0, 10);
  const auctionChipsHtml = (tab === 'eu' && useEuMarket && topAuctionChips.length > 0)
    ? `
      <div class="auction-chips-block">
        <div class="auction-chips-title">Основные аукционные дома (${marketAuctions.length} площадок · ${euTotalCount} проходов)</div>
        <div class="auction-chips">
          ${topAuctionChips.map((a) => `
            <button type="button" class="auction-chip ${appState.filters.auction === a.name ? 'active' : ''}" data-ah="${escapeHtml(a.name)}">
              <span>${escapeHtml(a.name)}</span>
              <strong>${a.count}</strong>
            </button>
          `).join('')}
        </div>
      </div>
    `
    : '';

  const showMarketCol = tab === 'compare';
  const headingText = tab === 'compare'
    ? 'Сравнение рынков: Европа vs СНГ'
    : (tab === 'eu' ? 'Европа — аукционы' : 'СНГ — Мешок (2026)');

  body.innerHTML = `
    <h2>${headingText}</h2>
    <p class="sales-summary-text">
      Монета <strong>${escapeHtml(title)}</strong>. Монетный двор: ${escapeHtml(specs.mint)}.
      ${recordHtml}
    </p>

    ${auctionChipsHtml}
    ${tab !== 'eu' ? `<div id="cisSegmentsContainer">${buildCisSegmentsBarHtml(coin.id, appState.filters.includeCommission, true)}</div>` : ''}

    <div class="filters-grid">
      <div class="filter-field">
        <label for="fCondition">Сохранность</label>
        <select id="fCondition">
          <option value="all">Все</option>
          ${conditions.map((c) => `<option value="${escapeHtml(c)}" ${appState.filters.condition === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>
      </div>

      <div class="filter-field">
        <label for="fGrade">Грейд</label>
        <select id="fGrade">
          <option value="all">Все</option>
          ${grades.map((g) => `<option value="${escapeHtml(g)}" ${appState.filters.grade === g ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}
        </select>
      </div>

      <div class="filter-field">
        <label for="fGrader">Грейдинговая компания</label>
        <select id="fGrader">
          <option value="all">Все</option>
          <option value="GRP_INTL" ${appState.filters.grader === 'GRP_INTL' ? 'selected' : ''}>NGC / PCGS (международные)</option>
          <option value="GRP_RU" ${appState.filters.grader === 'GRP_RU' ? 'selected' : ''}>РФ-слабы (NGS / DNC / ННР / CPRC / КЦС / NRG / RNGA / GIN / ANG / ЦИКЦ)</option>
          <option value="NONE" ${appState.filters.grader === 'NONE' ? 'selected' : ''}>Без слаба (голая монета)</option>
          ${graders.map((g) => `<option value="${escapeHtml(g)}" ${appState.filters.grader === g ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}
        </select>
      </div>

      <div class="filter-field">
        <label for="fAuction">Площадка / Аукцион</label>
        <select id="fAuction">
          <option value="all">Все площадки</option>
          ${auctions.map(([a, cnt]) => `<option value="${escapeHtml(a)}" ${appState.filters.auction === a ? 'selected' : ''}>${escapeHtml(a)}${cnt ? ` (${cnt})` : ''}</option>`).join('')}
        </select>
      </div>

      <div class="filter-field">
        <label for="fOther">Прочие фильтры</label>
        <select id="fOther">
          <option value="all" ${appState.filters.other === 'all' ? 'selected' : ''}>Все</option>
          <option value="graded" ${appState.filters.other === 'graded' ? 'selected' : ''}>Только в слабах</option>
          <option value="raw" ${appState.filters.other === 'raw' ? 'selected' : ''}>Только без слаба</option>
          <option value="withNote" ${appState.filters.other === 'withNote' ? 'selected' : ''}>С примечанием</option>
        </select>
      </div>

      <div class="filter-field">
        <label>Период продаж</label>
        <div class="period-range">
          <select id="fYearFrom">
            ${yearOptions.map((y) => `<option value="${y}" ${appState.filters.yearFrom === y ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
          <span>–</span>
          <select id="fYearTo">
            ${yearOptions.map((y) => `<option value="${y}" ${appState.filters.yearTo === y ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>

    <div class="toggle-row">
      <label class="switch-label">
        <input type="checkbox" class="switch-input" id="fCommission" ${appState.filters.includeCommission ? 'checked' : ''} />
        <span>Цены Европы с комиссией аукциона (для Мешка — 0% по умолчанию)</span>
      </label>
      <button type="button" class="btn-outline" id="resetFiltersBtn" style="padding: 5px 12px; font-size: 12.5px;">Сбросить фильтры</button>
    </div>

    <div class="kpi-box" id="kpiBox"></div>

    <div class="chart-container">
      <canvas id="salesChart"></canvas>
    </div>

    <div class="chart-legend-controls">
      <label><input type="checkbox" id="chkSales" ${appState.filters.showSales ? 'checked' : ''} /><span class="legend-dot" style="background:#232852"></span> Продажи</label>
      <label><input type="checkbox" id="chkTrend" ${appState.filters.showTrend ? 'checked' : ''} /><span class="legend-line" style="background:#2563eb"></span> Европа (средняя / коридор)</label>
      ${tab !== 'eu' ? `<label><span class="legend-line" style="background:#10b981"></span> СНГ / Мешок</label>` : ''}
      <label><input type="checkbox" id="chkMetal" ${appState.filters.showMetal ? 'checked' : ''} /><span class="legend-line" style="background:#d97706"></span> Цена по металлу</label>
    </div>

    <div class="sales-table-header">
      <h3 id="salesTableCount">Проходы продаж</h3>
      ${tab === 'compare' && cisSales.length === 0
        ? `<button type="button" class="btn-outline" id="quickUploadCisBtn" style="padding: 5px 12px; font-size: 12.5px;">+ Загрузить проходы Мешка (СНГ)</button>`
        : ''}
    </div>
    <div class="table-wrap">
      <table class="sales-table" id="salesTable">
        <thead>
          <tr>
            ${showMarketCol ? '<th>Рынок</th>' : ''}
            <th data-sort="date">Дата</th>
            <th>Фото</th>
            <th data-sort="auction">Аукцион</th>
            <th>Лот</th>
            <th data-sort="grade">Сохранность / Грейд</th>
            <th data-sort="price" class="num">Цена (${escapeHtml(CONFIG.currencyMeta[appState.currency].symbol)})</th>
            <th>Примечание</th>
          </tr>
        </thead>
        <tbody id="salesTableBody"></tbody>
      </table>
    </div>
  `;

  const bind = (id, key, transform = (v) => v) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => {
      appState.filters[key] = el.type === 'checkbox' ? el.checked : transform(el.value);
      updateCoinAnalytics(coin, specs, euSales, cisSales, market, useEuMarket);
    });
  };
  bind('fCondition', 'condition');
  bind('fGrade', 'grade');
  bind('fGrader', 'grader');
  bind('fAuction', 'auction');
  bind('fOther', 'other');
  bind('fYearFrom', 'yearFrom', Number);
  bind('fYearTo', 'yearTo', Number);
  bind('fCommission', 'includeCommission');
  bind('chkSales', 'showSales');
  bind('chkTrend', 'showTrend');
  bind('chkMetal', 'showMetal');

  body.querySelectorAll('.auction-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const name = chip.dataset.ah;
      const next = appState.filters.auction === name ? 'all' : name;
      appState.filters.auction = next;
      const sel = document.getElementById('fAuction');
      if (sel) sel.value = next;
      body.querySelectorAll('.auction-chip').forEach((c) => c.classList.toggle('active', c.dataset.ah === next));
      updateCoinAnalytics(coin, specs, euSales, cisSales, market, useEuMarket);
    });
  });

  body.querySelectorAll('.cis-segment-card[data-slab-group]').forEach((card) => {
    card.addEventListener('click', () => {
      const grp = card.dataset.slabGroup;
      const next = appState.filters.slabGroup === grp ? 'all' : grp;
      appState.filters.slabGroup = next;
      body.querySelectorAll('.cis-segment-card[data-slab-group]').forEach((c) => {
        c.classList.toggle('active', c.dataset.slabGroup === next);
      });
      updateCoinAnalytics(coin, specs, euSales, cisSales, market, useEuMarket);
    });
  });

  const quickCisBtn = document.getElementById('quickUploadCisBtn');
  if (quickCisBtn) {
    quickCisBtn.addEventListener('click', () => openModal('cis'));
  }

  document.getElementById('resetFiltersBtn').addEventListener('click', () => {
    resetCoinFilters(activeList);
    renderCoinPage(coin.id, true);
  });

  body.querySelectorAll('#salesTable th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const f = th.dataset.sort;
      if (appState.sort.field === f) {
        appState.sort.dir = appState.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        appState.sort = { field: f, dir: f === 'date' || f === 'price' ? 'desc' : 'asc' };
      }
      updateCoinAnalytics(coin, specs, euSales, cisSales, market, useEuMarket);
    });
  });

  updateCoinAnalytics(coin, specs, euSales, cisSales, market, useEuMarket);
}

function updateCoinAnalytics(coin, specs, euSales, cisSales, market, useEuMarket) {
  const tab = appState.activeMarketTab || 'compare';
  const euFiltered = applyFiltersToList(euSales);
  const cisFiltered = applyFiltersToList(cisSales);
  const combinedFiltered = tab === 'eu' ? euFiltered : (tab === 'cis' ? cisFiltered : euFiltered.concat(cisFiltered));

  const metalInfo = getMetalValueForDisplay(specs, appState.currency);
  const metalSubHtml = metalInfo.sourceUrl
    ? `<a href="${escapeHtml(metalInfo.sourceUrl)}" target="_blank" rel="noopener" style="color:#6f5209;text-decoration:underline;">${escapeHtml(metalInfo.subText)}</a>`
    : escapeHtml(metalInfo.subText);
  const euTotalCount = (useEuMarket && market.counts && market.counts.totalLots) ? market.counts.totalLots : euSales.length;

  const isUnfiltered = appState.filters.condition === 'all'
    && appState.filters.grade === 'all'
    && appState.filters.grader === 'all'
    && appState.filters.slabGroup === 'all'
    && appState.filters.auction === 'all'
    && appState.filters.other === 'all';

  const bar = document.getElementById('salesSectionBar');
  if (bar) {
    if (tab === 'compare') {
      bar.textContent = `Сравнение рынков · EU: ${isUnfiltered ? euTotalCount : euFiltered.length} | СНГ: ${cisFiltered.length}`;
    } else if (tab === 'eu') {
      bar.textContent = `Европа (аукционы) · ${isUnfiltered ? euTotalCount : euFiltered.length}`;
    } else {
      bar.textContent = `СНГ (Мешок) · ${cisFiltered.length}`;
    }
  }

  // KPI данные
  const euStats = getEuCoinStats(coin.id, appState.filters.includeCommission);
  const cisPriced = cisFiltered.filter((s) => typeof s.effectiveUsd === 'number' && s.effectiveUsd > 0).map((s) => s.effectiveUsd).sort((a, b) => a - b);
  const cisAvgUsd = cisPriced.length ? cisPriced.reduce((a, b) => a + b, 0) / cisPriced.length : null;
  const cisLowUsd = cisPriced.length ? cisPriced[Math.floor((cisPriced.length - 1) * 0.1)] : null;
  const cisHighUsd = cisPriced.length ? cisPriced[Math.floor((cisPriced.length - 1) * 0.9)] : null;

  let recordSaleUsd = null;
  let recordSaleMeta = null;
  if (useEuMarket && market.recordSale && market.recordSale.price) {
    recordSaleUsd = convertToUsd(Number(market.recordSale.price), market.recordSale.currency || 'USD');
    recordSaleMeta = market.recordSale;
  }

  const kpiBox = document.getElementById('kpiBox');
  if (kpiBox) {
    const euDeltaHtml = euStats.trendPct !== null
      ? `<span class="kpi-delta ${euStats.trendPct < 0 ? 'neg' : ''}">${euStats.trendPct >= 0 ? '+' : ''}${euStats.trendPct.toFixed(1)}%</span>`
      : '';
    const asOfText = (useEuMarket && market.priceSummary && market.priceSummary.asOf)
      ? formatDateRu(market.priceSummary.asOf)
      : new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
    const spanYears = (useEuMarket && market.priceSummary && market.priceSummary.yearsPeriod)
      ? Number(market.priceSummary.yearsPeriod)
      : 0;

    if (tab === 'compare') {
      let spreadHtml = '<span class="kpi-value" style="font-size:15px;color:#98a2b3;">Загрузите Мешок</span>';
      if (euStats.avgUsd && cisAvgUsd) {
        const diffUsd = cisAvgUsd - euStats.avgUsd;
        const diffPct = (diffUsd / euStats.avgUsd) * 100;
        const cls = diffPct >= 0 ? 'kpi-spread-pos' : 'kpi-spread-neg';
        const sign = diffPct >= 0 ? '+' : '';
        spreadHtml = `
          <span class="kpi-value ${cls}">${sign}${diffPct.toFixed(1)}%</span>
          <span class="kpi-sub">${sign}${formatUsd(diffUsd, appState.currency)}</span>
        `;
      }

      kpiBox.innerHTML = `
        <div class="kpi-metrics">
          <div class="kpi-item">
            <span class="kpi-label"><span class="market-tag eu">EU</span> Европа (аукционы)</span>
            <span class="kpi-value">${euStats.avgUsd ? formatUsd(euStats.avgUsd, appState.currency) : '—'} ${euDeltaHtml}</span>
            <span class="kpi-sub">${appState.filters.includeCommission ? 'с комиссией аукциона' : 'без комиссии'} · ${euStats.hasVerifiedEu ? `${euStats.total} прод. (Tier 1+2)` : `${euTotalCount} прод.`}</span>
          </div>
          ${euStats.usjpCount > 0 ? `
          <div class="kpi-item">
            <span class="kpi-label"><span class="tier-badge usjp">US/JP</span> США / Япония</span>
            <span class="kpi-value">${euStats.usjpAvgUsd ? formatUsd(euStats.usjpAvgUsd, appState.currency) : '—'}</span>
            <span class="kpi-sub">${euStats.usjpCount} прод. · отдельно от EU</span>
          </div>` : ''}
          <div class="kpi-item">
            <span class="kpi-label"><span class="market-tag cis">СНГ</span> Мешок (2026)</span>
            <span class="kpi-value">${cisAvgUsd ? formatUsd(cisAvgUsd, appState.currency) : '—'}</span>
            <span class="kpi-sub">${cisPriced.length ? `${cisPriced.length} прод. · цена на руки` : 'данные не загружены'}</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-label">Разница (СНГ vs EU)</span>
            ${spreadHtml}
          </div>
          <div class="kpi-item" title="${escapeHtml(metalInfo.title)}">
            <span class="kpi-label">${escapeHtml(metalInfo.label)}</span>
            <span class="kpi-value">${metalInfo.formatted}</span>
            <span class="kpi-sub">${metalSubHtml}</span>
          </div>
        </div>
        <div class="kpi-disclaimer">
          ${euStats.hasVerifiedEu
            ? 'Европа: реальные закрытые проходы Tier 1 + Tier 2 EU (Sincona, Künker, MDC, Gadoury, Palombo, WAG, Numisbalt, Katz, Wójcicki, Pegasus; вес 1.0). US/JP показаны отдельно, Blacklist исключён.'
            : `Сравнивается «цена на руки»: Европа (${appState.filters.includeCommission ? 'с учётом комиссии аукциона' : 'цена молотка'}) против СНГ / Мешок (по умолчанию комиссия покупателя 0%).`}
        </div>
      `;
    } else if (tab === 'eu') {
      kpiBox.innerHTML = `
        <div class="kpi-metrics">
          <div class="kpi-item">
            <span class="kpi-label">Средняя цена (EU${euStats.hasVerifiedEu ? ' Tier 1+2' : ''})</span>
            <span class="kpi-value">${euStats.avgUsd ? formatUsd(euStats.avgUsd, appState.currency) : '—'} ${euDeltaHtml}</span>
            ${euStats.hasVerifiedEu ? `<span class="kpi-sub">${euStats.total} прод. · ${appState.filters.includeCommission ? 'с комиссией' : 'цена молотка'}</span>` : ''}
          </div>
          ${euStats.usjpCount > 0 ? `
          <div class="kpi-item">
            <span class="kpi-label"><span class="tier-badge usjp">US/JP</span> США / Япония</span>
            <span class="kpi-value">${euStats.usjpAvgUsd ? formatUsd(euStats.usjpAvgUsd, appState.currency) : '—'}</span>
            <span class="kpi-sub">${euStats.usjpCount} прод. · отдельно от EU</span>
          </div>` : ''}
          <div class="kpi-item">
            <span class="kpi-label">Коридор цен</span>
            <span class="kpi-value">${formatCorridor(euStats.lowUsd, euStats.highUsd)}</span>
          </div>
          <div class="kpi-item" title="${escapeHtml(metalInfo.title)}">
            <span class="kpi-label">${escapeHtml(metalInfo.label)}</span>
            <span class="kpi-value">${metalInfo.formatted}</span>
            <span class="kpi-sub">${metalSubHtml}</span>
          </div>
        </div>
        <div class="kpi-date">
          <span>На <strong>${escapeHtml(asOfText)}</strong></span>
          <span>${spanYears > 0 ? `за ${spanYears} ${spanYears === 1 ? 'год' : (spanYears < 5 ? 'года' : 'лет')}` : ''}</span>
        </div>
        <div class="kpi-disclaimer">
          ${euStats.hasVerifiedEu
            ? 'Европа: реальные закрытые проходы Tier 1 + Tier 2 EU (Sincona, Künker, MDC, Gadoury, Palombo, WAG, Numisbalt, Katz, Wójcicki, Pegasus; вес 1.0). US/JP (Heritage, Stack\'s Bowers, Goldberg) выделены отдельно, Blacklist исключён.'
            : (useEuMarket
              ? `Сводка по европейским аукционам${appState.filters.includeCommission ? ' (с комиссией аукциона)' : ' (без комиссии)'}.`
              : 'По данным подключённой таблицы Европы (EU).')}
        </div>
      `;
    } else {
      kpiBox.innerHTML = `
        <div class="kpi-metrics">
          <div class="kpi-item">
            <span class="kpi-label">Средняя цена (СНГ / Мешок)</span>
            <span class="kpi-value">${cisAvgUsd ? formatUsd(cisAvgUsd, appState.currency) : '—'}</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-label">Коридор цен</span>
            <span class="kpi-value">${formatCorridor(cisLowUsd, cisHighUsd)}</span>
          </div>
          <div class="kpi-item" title="${escapeHtml(metalInfo.title)}">
            <span class="kpi-label">${escapeHtml(metalInfo.label)}</span>
            <span class="kpi-value">${metalInfo.formatted}</span>
            <span class="kpi-sub">${metalSubHtml}</span>
          </div>
        </div>
        <div class="kpi-date">
          <span>Источник: <strong>${escapeHtml(appState.cisSourceInfo.sourceLabel)}</strong></span>
          <span>${cisPriced.length} проходов</span>
        </div>
      `;
    }
  }

  // График
  const canvas = document.getElementById('salesChart');
  if (canvas) {
    renderSalesChart(canvas, {
      marketMode: tab,
      euSales: euFiltered,
      cisSales: cisFiltered,
      pureGoldOz: specs.pureGoldOz,
      currency: appState.currency,
      showSales: appState.filters.showSales,
      showTrend: appState.filters.showTrend,
      showMetal: appState.filters.showMetal,
      euPriceSummary: useEuMarket ? market.priceSummary : null,
      includeCommission: appState.filters.includeCommission,
      recordSaleUsd: tab === 'cis' ? null : recordSaleUsd,
      recordSaleMeta: tab === 'cis' ? null : recordSaleMeta,
    });
  }

  // Таблица проходов
  const showMarketCol = tab === 'compare';
  const countEl = document.getElementById('salesTableCount');
  if (countEl) {
    if (tab === 'eu' && useEuMarket && euTotalCount > combinedFiltered.length && isUnfiltered) {
      countEl.textContent = `Последние проходы EU (${combinedFiltered.length} из ${euTotalCount})`;
    } else {
      countEl.textContent = `Проходы продаж (${combinedFiltered.length})`;
    }
  }

  const tbody = document.getElementById('salesTableBody');
  if (!tbody) return;
  if (combinedFiltered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${showMarketCol ? 8 : 7}" class="empty-state">По выбранным фильтрам продаж не найдено.</td></tr>`;
    return;
  }

  const sorted = sortSalesList(combinedFiltered);
  tbody.innerHTML = sorted.map((s) => {
    const isCis = s.market === 'cis';
    const marketTag = isCis ? '<span class="market-tag cis">СНГ</span>' : '<span class="market-tag eu">EU</span>';
    const grp = s.slabGroup || classifySlabGroup(s.grader);
    const graderCls = s.grader.toUpperCase().includes('NGC')
      ? 'grader-ngc'
      : (s.grader.toUpperCase().includes('PCGS')
        ? 'grader-pcgs'
        : (grp === 'ru' ? 'grader-ru' : 'grader-raw'));
    const rawFallback = grp === 'raw' && !s.grade && !s.condition ? 'Без слаба' : ([s.grade, s.condition].filter(Boolean)[0] || 'Без слаба');
    const gradeLabel = s.grader ? [s.grader, s.grade || s.condition].filter(Boolean).join(' ') : `${rawFallback} · голая`;
    const lotUrlAllowed = s.url && !/coinstrail\.com/i.test(s.url);
    const lotHtml = lotUrlAllowed
      ? `<a class="lot-link" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">№ ${escapeHtml(s.lot || 'ссылка')}</a>`
      : (s.lot ? `№ ${escapeHtml(s.lot)}` : '—');
    const hasPrice = typeof s.effectiveUsd === 'number' && s.effectiveUsd > 0;
    const priceDisplay = hasPrice
      ? `<strong>${formatMoney(convertFromUsd(s.effectiveUsd, appState.currency), appState.currency)}</strong>`
      : `<span style="color:#98a2b3;">—</span>`;
    const commHint = (appState.filters.includeCommission && s.commissionPct > 0)
      ? `<div style="font-size:10.5px;color:#667085;">комиссия ${s.commissionPct}%</div>`
      : (isCis ? `<div style="font-size:10.5px;color:#047857;">без комиссии</div>` : '');
    const tierBadgeHtml = s.tier
      ? (s.tier === 'EU Tier 1'
        ? '<span class="tier-badge t1">Tier 1 EU</span> '
        : (s.tier === 'EU Tier 2'
          ? '<span class="tier-badge t2">Tier 2 EU</span> '
          : '<span class="tier-badge usjp">US/JP</span> '))
      : '';
    const thumbTitle = [s.auction, s.lot ? `№ ${s.lot}` : '', s.date, gradeLabel].filter(Boolean).join(' · ');
    const photoList = Array.isArray(s.photos) && s.photos.length ? s.photos : (s.thumb ? [s.thumb] : []);
    const photosAttr = escapeHtml(JSON.stringify(photoList));
    const lotUrlAllowedAttr = lotUrlAllowed ? escapeHtml(s.url) : '';
    const countBadge = photoList.length > 1 ? `<span class="lot-photo-count">${photoList.length}</span>` : '';
    const thumbHtml = s.thumb
      ? `<button type="button" class="lot-thumb-btn" data-thumb="${escapeHtml(s.thumb)}" data-photos="${photosAttr}" data-title="${escapeHtml(thumbTitle)}" data-price="${escapeHtml(hasPrice ? formatMoney(convertFromUsd(s.effectiveUsd, appState.currency), appState.currency) : '')}" data-url="${lotUrlAllowedAttr}" title="Открыть фото лота (${photoList.length})"><img src="${escapeHtml(s.thumb)}" alt="Фото лота" loading="lazy" decoding="async" />${countBadge}</button>`
      : `<span class="lot-thumb-empty">—</span>`;
    return `
      <tr>
        ${showMarketCol ? `<td class="col-market">${marketTag}</td>` : ''}
        <td class="col-date">${escapeHtml(s.date)}</td>
        <td class="col-thumb">${thumbHtml}</td>
        <td class="col-auction">${tierBadgeHtml}${escapeHtml(s.auction)}</td>
        <td class="col-lot">${lotHtml}</td>
        <td class="col-grade"><span class="grade-pill ${graderCls}">${escapeHtml(gradeLabel)}</span></td>
        <td class="num col-price">${priceDisplay}${commHint}</td>
        <td class="col-note">${escapeHtml(s.note)}</td>
      </tr>
    `;
  }).join('');
}

function renderCalculatorView() {
  destroyChart();
  appState.currentView = 'calculator';
  appState.currentCategoryId = null;
  appState.currentCoinId = null;
  renderBreadcrumbs([
    { label: 'Главная', href: '#/' },
    { label: 'Калькулятор закупа (РБ)' },
  ]);
  renderSidebar();
  closeMobileSidebar();
  const mainEl = document.getElementById('appContent');
  if (mainEl) {
    renderCalculatorPage(mainEl, {
      getCategoryMarketStats,
      getRecentMarketHints,
      onRatesRefreshed: () => {
        renderTopbarMeta();
        renderCalculatorView();
      },
    });
  }
  renderGlobalStickyCalculator();
}

function route() {
  const hash = window.location.hash || '#/';
  if (hash === '#/calculator' || hash.startsWith('#/calculator?')) {
    renderCalculatorView();
    return;
  }
  const coinMatch = hash.match(/^#\/coin\/([^/?#]+)/);
  if (coinMatch) {
    renderCoinPage(coinMatch[1]);
    return;
  }
  const catMatch = hash.match(/^#\/category\/([^/?#]+)/);
  if (catMatch) {
    renderCategoryPage(catMatch[1]);
    return;
  }
  renderHomePage();
}

function openMobileSidebar() {
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('sidebarOverlay').classList.add('open');
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
}

function syncModalMarketUi() {
  const m = appState.modalMarket === 'cis' ? 'cis' : 'eu';
  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.modalMarket === m);
  });

  const info = m === 'cis' ? appState.cisSourceInfo : appState.euSourceInfo;
  const count = m === 'cis' ? appState.cisSales.length : appState.euSales.length;
  const title = m === 'cis' ? 'СНГ (Мешок · 2026)' : 'Европа (аукционы)';
  document.getElementById('modalCurrentSource').innerHTML =
    `Рынок: <strong>${title}</strong> · Источник: <strong>${escapeHtml(info.sourceLabel)}</strong> (${count} строк).`;

  document.getElementById('sheetUrlInput').value = getSavedSheetUrl(m) || (m === 'cis' ? CONFIG.cisSheetCsvUrl : CONFIG.euSheetCsvUrl) || '';

  const cfgKey = m === 'cis' ? 'cisSheetCsvUrl' : 'euSheetCsvUrl';
  document.getElementById('modalConfigHint').innerHTML =
    `Чтобы ссылка работала для <strong>всех посетителей</strong> сайта, вставьте её в <code>${cfgKey}</code> в файле <code>config.js</code>.`;

  const tpl = document.getElementById('modalTemplateLink');
  if (m === 'cis') {
    tpl.href = 'data/template-cis-meshok.csv';
    tpl.download = 'template-cis-meshok.csv';
    tpl.textContent = 'Скачать шаблон СНГ / Мешок (.csv)';
  } else {
    tpl.href = 'data/template-europe.csv';
    tpl.download = 'template-europe.csv';
    tpl.textContent = 'Скачать шаблон Европа (.csv)';
  }

  document.getElementById('modalFeedback').hidden = true;
}

function openModal(market = 'eu') {
  appState.modalMarket = market === 'cis' ? 'cis' : 'eu';
  document.getElementById('updateModal').hidden = false;
  syncModalMarketUi();
}

function closeModal() {
  document.getElementById('updateModal').hidden = true;
}

function showModalFeedback(message, type = 'success') {
  const fb = document.getElementById('modalFeedback');
  fb.textContent = message;
  fb.className = `modal-feedback ${type}`;
  fb.hidden = false;
}

function bindGlobalEvents() {
  // Глобальный переключатель рынка
  document.querySelectorAll('#marketSwitcher button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.globalMarket;
      if (m === appState.globalMarket) return;
      appState.globalMarket = m;
      appState.activeMarketTab = m === 'eu' ? 'eu' : (m === 'cis' ? 'cis' : 'compare');
      try { localStorage.setItem(MARKET_STORAGE_KEY, m); } catch {}
      renderTopbarMeta();
      if (appState.currentView === 'coin' && appState.currentCoinId) {
        renderCoinPage(appState.currentCoinId, true);
      } else if (appState.currentView === 'category' && appState.currentCategoryId) {
        renderCategoryPage(appState.currentCategoryId);
      } else {
        renderHomePage();
      }
    });
  });

  // Переключатель валют
  document.querySelectorAll('#marketSwitcher button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.globalMarket === appState.globalMarket);
  });

  document.querySelectorAll('#currencySwitcher button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const curr = btn.dataset.currency;
      if (curr === appState.currency) return;
      appState.currency = curr;
      try { localStorage.setItem(CURRENCY_STORAGE_KEY, curr); } catch {}
      renderTopbarMeta();
      if (appState.currentView === 'coin' && appState.currentCoinId) {
        renderCoinPage(appState.currentCoinId, true);
      } else if (appState.currentView === 'category' && appState.currentCategoryId) {
        renderCategoryPage(appState.currentCategoryId);
      } else {
        renderHomePage();
      }
    });
  });

  // Обновление курсов
  const refreshBtn = document.getElementById('refreshRatesBtn');
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.classList.add('spinning');
    await loadRates(true);
    refreshBtn.classList.remove('spinning');
    renderTopbarMeta();
    if (appState.currentView === 'coin' && appState.currentCoinId) {
      renderCoinPage(appState.currentCoinId, true);
    } else if (appState.currentView === 'category' && appState.currentCategoryId) {
      renderCategoryPage(appState.currentCategoryId);
    } else {
      renderHomePage();
    }
  });

  // Мобильное меню
  document.getElementById('menuToggle').addEventListener('click', openMobileSidebar);
  document.getElementById('sidebarClose').addEventListener('click', closeMobileSidebar);
  document.getElementById('sidebarOverlay').addEventListener('click', closeMobileSidebar);

  // Модалка обновления цен
  document.getElementById('openModalBtn').addEventListener('click', () => openModal((appState.globalMarket === 'cis' || appState.activeMarketTab === 'cis') ? 'cis' : 'eu'));
  document.getElementById('openModalBtnSidebar').addEventListener('click', () => {
    closeMobileSidebar();
    openModal(appState.globalMarket === 'cis' ? 'cis' : 'eu');
  });
  document.getElementById('closeModalBtn').addEventListener('click', closeModal);
  document.getElementById('closeModalBtn2').addEventListener('click', closeModal);
  document.getElementById('updateModal').addEventListener('click', (e) => {
    if (e.target.id === 'updateModal') closeModal();
  });

  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.modalMarket = btn.dataset.modalMarket;
      syncModalMarketUi();
    });
  });

  // Подключение Google Таблицы для выбранного рынка
  document.getElementById('connectSheetBtn').addEventListener('click', async () => {
    const m = appState.modalMarket;
    const url = document.getElementById('sheetUrlInput').value.trim();
    if (!url) {
      showModalFeedback('Вставьте CSV-ссылку на опубликованную Google Таблицу.', 'error');
      return;
    }
    const btn = document.getElementById('connectSheetBtn');
    try {
      btn.disabled = true;
      btn.textContent = 'Загрузка...';
      const sales = await fetchSalesFromCsvUrl(url, m);
      saveSheetUrl(m, url);
      const label = m === 'cis' ? 'Google Таблица (СНГ)' : 'Google Таблица (EU)';
      if (m === 'cis') setCisData({ sales, sourceType: 'sheets', sourceLabel: label, sourceDetail: url });
      else setEuData({ sales, sourceType: 'sheets', sourceLabel: label, sourceDetail: url });
      renderTopbarMeta();
      route();
      syncModalMarketUi();
      showModalFeedback(`Успешно загружено ${sales.length} проходов для рынка ${m === 'cis' ? 'СНГ (Мешок)' : 'Европа (аукционы)'}!`);
    } catch (err) {
      showModalFeedback(`Ошибка загрузки: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Подключить';
    }
  });

  // Локальный CSV/JSON файл для выбранного рынка
  document.getElementById('localFileInput').addEventListener('change', async (e) => {
    const m = appState.modalMarket;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      let parsed = [];
      if (file.name.toLowerCase().endsWith('.json')) {
        const raw = JSON.parse(text);
        if (Array.isArray(raw)) parsed = raw.map((r) => normalizeSaleRecord(r, m)).filter(Boolean);
      } else {
        parsed = parseCsv(text).map((r) => normalizeSaleRecord(r, m)).filter(Boolean);
      }
      if (!parsed.length) throw new Error('Не найдено корректных строк с продажами.');
      saveSheetUrl(m, '');
      saveCustomSales(m, parsed, file.name);
      if (m === 'cis') setCisData({ sales: parsed, sourceType: 'file', sourceLabel: file.name, sourceDetail: '' });
      else setEuData({ sales: parsed, sourceType: 'file', sourceLabel: file.name, sourceDetail: '' });
      renderTopbarMeta();
      route();
      syncModalMarketUi();
      showModalFeedback(`Загружено ${parsed.length} проходов из файла «${file.name}» для рынка ${m === 'cis' ? 'СНГ (Мешок)' : 'Европа (аукционы)'}.`);
    } catch (err) {
      showModalFeedback(`Ошибка чтения файла: ${err.message}`, 'error');
    } finally {
      e.target.value = '';
    }
  });

  // Сброс выбранного рынка
  document.getElementById('resetSourceBtn').addEventListener('click', async () => {
    const m = appState.modalMarket;
    clearCustomSource(m);
    if (m === 'cis') {
      const loaded = await loadCisSalesData();
      setCisData(loaded);
    } else {
      const loaded = await loadEuSalesData(appState.marketByCoin);
      setEuData(loaded);
    }
    renderTopbarMeta();
    route();
    syncModalMarketUi();
    showModalFeedback(m === 'cis' ? 'Данные СНГ (Мешок) сброшены.' : 'Восстановлены данные европейских аукционов (EU).');
  });

  window.addEventListener('hashchange', route);

  // Карточка просмотра прохода (лайтбокс с переключением всех фото монеты)
  let lbPhotos = [];
  let lbIndex = 0;

  const renderLightboxSlide = () => {
    const imgEl = document.getElementById('lotLightboxImg');
    const openEl = document.getElementById('lotLightboxOpenImg');
    const counterEl = document.getElementById('lotLightboxCounter');
    const prevEl = document.getElementById('lotLightboxPrev');
    const nextEl = document.getElementById('lotLightboxNext');
    const thumbsEl = document.getElementById('lotLightboxThumbs');
    if (!imgEl || !lbPhotos.length) return;
    const src = lbPhotos[lbIndex];
    imgEl.src = src;
    if (openEl) openEl.href = src;
    const multi = lbPhotos.length > 1;
    if (counterEl) counterEl.textContent = multi ? `${lbIndex + 1} / ${lbPhotos.length}` : '';
    if (prevEl) prevEl.hidden = !multi;
    if (nextEl) nextEl.hidden = !multi;
    if (thumbsEl) {
      thumbsEl.hidden = !multi;
      thumbsEl.innerHTML = multi
        ? lbPhotos.map((p, idx) => `<button type="button" class="lb-thumb ${idx === lbIndex ? 'active' : ''}" data-lb-idx="${idx}"><img src="${escapeHtml(p)}" alt="Кадр ${idx + 1}" loading="lazy" /></button>`).join('')
        : '';
    }
  };

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.lot-thumb-btn');
    if (btn) {
      e.preventDefault();
      let list = [];
      try {
        const parsed = JSON.parse(btn.dataset.photos || '[]');
        if (Array.isArray(parsed)) list = parsed.filter(Boolean);
      } catch { /* ignore */ }
      if (!list.length && btn.dataset.thumb) list = [btn.dataset.thumb];
      if (!list.length) return;
      lbPhotos = list;
      lbIndex = 0;

      const title = btn.dataset.title || 'Фото лота';
      const price = btn.dataset.price || '';
      const lotUrl = btn.dataset.url || '';

      let overlay = document.getElementById('lotLightbox');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'lotLightbox';
        overlay.className = 'lightbox-overlay';
        overlay.innerHTML = `
          <div class="lightbox-dialog" role="dialog" aria-modal="true">
            <div class="lightbox-header">
              <div class="lightbox-header-left">
                <span class="lightbox-title" id="lotLightboxTitle"></span>
                <span class="lightbox-counter" id="lotLightboxCounter"></span>
              </div>
              <button type="button" class="lightbox-close" aria-label="Закрыть">&times;</button>
            </div>
            <div class="lightbox-stage">
              <button type="button" class="lightbox-nav prev" id="lotLightboxPrev" aria-label="Предыдущее фото">&#8249;</button>
              <img class="lightbox-img" id="lotLightboxImg" src="" alt="Фото лота" />
              <button type="button" class="lightbox-nav next" id="lotLightboxNext" aria-label="Следующее фото">&#8250;</button>
            </div>
            <div class="lightbox-thumbs" id="lotLightboxThumbs" hidden></div>
            <div class="lightbox-footer">
              <span class="lightbox-price" id="lotLightboxPrice"></span>
              <div class="lightbox-actions">
                <a class="btn-outline lightbox-link" id="lotLightboxOpenImg" href="#" target="_blank" rel="noopener">Открыть фото ↗</a>
                <a class="btn-outline lightbox-link" id="lotLightboxLotLink" href="#" target="_blank" rel="noopener" hidden>Страница лота ↗</a>
              </div>
            </div>
          </div>
        `;
        document.body.appendChild(overlay);
      }
      document.getElementById('lotLightboxTitle').textContent = title;
      document.getElementById('lotLightboxPrice').textContent = price ? `Цена: ${price}` : '';
      const lotLinkEl = document.getElementById('lotLightboxLotLink');
      if (lotLinkEl) {
        if (lotUrl) {
          lotLinkEl.href = lotUrl;
          lotLinkEl.hidden = false;
        } else {
          lotLinkEl.hidden = true;
        }
      }
      renderLightboxSlide();
      overlay.classList.add('open');
      return;
    }

    const th = e.target.closest('.lb-thumb');
    if (th) {
      lbIndex = Number(th.dataset.lbIdx) || 0;
      renderLightboxSlide();
      return;
    }
    if (e.target.closest('#lotLightboxPrev') && lbPhotos.length > 1) {
      lbIndex = (lbIndex - 1 + lbPhotos.length) % lbPhotos.length;
      renderLightboxSlide();
      return;
    }
    if (e.target.closest('#lotLightboxNext') && lbPhotos.length > 1) {
      lbIndex = (lbIndex + 1) % lbPhotos.length;
      renderLightboxSlide();
      return;
    }
    if (e.target.id === 'lotLightbox' || e.target.closest('.lightbox-close')) {
      const overlay = document.getElementById('lotLightbox');
      if (overlay) overlay.classList.remove('open');
    }
  });

  document.addEventListener('keydown', (e) => {
    const overlay = document.getElementById('lotLightbox');
    if (!overlay || !overlay.classList.contains('open')) return;
    if (e.key === 'Escape') {
      overlay.classList.remove('open');
    } else if (e.key === 'ArrowLeft' && lbPhotos.length > 1) {
      lbIndex = (lbIndex - 1 + lbPhotos.length) % lbPhotos.length;
      renderLightboxSlide();
    } else if (e.key === 'ArrowRight' && lbPhotos.length > 1) {
      lbIndex = (lbIndex + 1) % lbPhotos.length;
      renderLightboxSlide();
    }
  });
}

async function init() {
  bindGlobalEvents();
  // Курсы грузим не блокируя показ сайта (внешние API могут быть недоступны)
  const ratesPromise = loadRates(false).catch((err) => console.warn('Курсы не загружены:', err));
  const marketData = await loadMarketData();
  appState.marketByCoin = marketData || {};
  const [euLoaded, cisLoaded] = await Promise.all([
    loadEuSalesData(appState.marketByCoin),
    loadCisSalesData(),
  ]);
  setEuData(euLoaded);
  setCisData(cisLoaded);
  renderTopbarMeta();
  route();

  // Когда курсы придут — перерисовываем цены; ограничиваем ожидание
  const done = await Promise.race([
    ratesPromise.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 30000)),
  ]);
  if (done) {
    try {
      const cisReloaded = await loadCisSalesData();
      setCisData(cisReloaded);
    } catch { /* ignore */ }
    renderTopbarMeta();
    route();
  }
}

init();
