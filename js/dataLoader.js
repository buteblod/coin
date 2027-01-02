import { CONFIG } from '../config.js';
import { convertToUsd } from './rates.js';

const STORAGE_KEYS = {
  eu: {
    url: 'gold_coins_eu_sheet_url_v1',
    data: 'gold_coins_eu_custom_sales_v1',
    meta: 'gold_coins_eu_custom_meta_v1',
  },
  cis: {
    url: 'gold_coins_cis_sheet_url_v1',
    data: 'gold_coins_cis_custom_sales_v1',
    meta: 'gold_coins_cis_custom_meta_v1',
  },
};

function getKeys(market) {
  return STORAGE_KEYS[market === 'cis' ? 'cis' : 'eu'];
}

// Надёжный парсер CSV (поддерживает кавычки, запятые и точку с запятой)
export function parseCsv(text) {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const delimiter = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\n') {
        row.push(field.trim());
        if (row.some((cell) => cell !== '')) rows.push(row);
        row = [];
        field = '';
      } else if (ch !== '\r') {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());

  return rows.slice(1).map((cols) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] !== undefined ? cols[idx] : '';
    });
    return obj;
  });
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return NaN;
  if (typeof value === 'number') return value;
  const normalized = String(value).replace(/\s+/g, '').replace(',', '.');
  return Number(normalized);
}

const COIN_ID_ALIASES = {
  'nikolai-15r-1897-ag-2b': 'nikolai-15r-1897-ag-2',
  'nikolai-15r-1897-ag-3b': 'nikolai-15r-1897-ag-3',
  'nikolai-7.5r-1897-ag': 'nikolai-7_5r-1897-ag',
  'chervonets-1980-mmd-pf': 'chervonets-1980-mmd',
  'nikolai-5r-1897-r3': 'nikolai-5r-1897-none',
};

export function classifySlabGroup(grader) {
  const g = String(grader || '').trim().toUpperCase();
  if (!g || g === 'RAW' || g === 'БЕЗ СЛАБА' || g === 'NONE') return 'raw';
  if (g.includes('NGC') || g.includes('PCGS') || g.includes('CGC')) return 'intl';
  if (
    g.includes('ННР') || g.includes('NNR') || g.includes('DNC') || g.includes('NGS') || g.includes('CPRC')
    || g.includes('КЦС') || g.includes('NRG') || g.includes('RNGA') || g.includes('GIN') || g.includes('ANG')
    || g.includes('ЦИКЦ')
  ) return 'ru';
  return 'raw';
}

export function normalizeSaleRecord(raw, market = 'eu') {
  const m = market === 'cis' ? 'cis' : 'eu';
  const rawCoinId = String(raw.coinId || raw.coin_id || '').trim();
  const coinId = COIN_ID_ALIASES[rawCoinId] || rawCoinId;
  const date = String(raw.date || '').trim();
  if (!coinId || !date || date === '—' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const defaultCurr = m === 'cis' ? 'RUB' : 'USD';
  const origCurrency = String(raw.origCurrency || raw.currency || defaultCurr).trim().toUpperCase();
  const origPrice = toNumber(raw.origPrice);
  let priceUsd = toNumber(raw.priceUsd);

  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    if (Number.isFinite(origPrice) && origPrice > 0) {
      priceUsd = Math.round(convertToUsd(origPrice, origCurrency));
    } else {
      return null;
    }
  }

  const defaultComm = m === 'cis' ? CONFIG.defaultCisCommissionPct : CONFIG.defaultBuyerPremiumPct;
  const commissionRaw = toNumber(raw.commissionPct);
  const commissionPct = Number.isFinite(commissionRaw) ? commissionRaw : defaultComm;
  const auctionDefault = m === 'cis' ? 'Мешок' : 'Не указан';
  const auction = String(raw.auction || auctionDefault).trim();

  const grader = String(raw.grader || '').trim();
  const tier = String(raw.tier || '').trim();
  const region = String(raw.region || '').trim();
  const thumb = String(raw.thumb || '').trim();
  const photos = Array.isArray(raw.photos)
    ? raw.photos.map((p) => String(p || '').trim()).filter(Boolean)
    : [];
  return {
    market: m,
    coinId,
    date,
    priceUsd,
    origPrice: Number.isFinite(origPrice) && origPrice > 0 ? origPrice : priceUsd,
    origCurrency: ['USD', 'RUB', 'EUR', 'BYN', 'CHF', 'PLN', 'GBP', 'JPY'].includes(origCurrency) ? origCurrency : defaultCurr,
    commissionPct,
    condition: String(raw.condition || '').trim(),
    grade: String(raw.grade || '').trim(),
    grader,
    slabGroup: classifySlabGroup(grader),
    auctionHouse: String(raw.auctionHouse || auction).trim(),
    auction,
    lot: String(raw.lot || '').trim(),
    url: String(raw.url || '').trim(),
    note: String(raw.note || '').trim(),
    ...(tier ? { tier } : {}),
    ...(region ? { region } : {}),
    ...(thumb ? { thumb } : {}),
    ...(photos.length ? { photos } : {}),
  };
}

export function getSavedSheetUrl(market = 'eu') {
  try {
    return localStorage.getItem(getKeys(market).url) || '';
  } catch {
    return '';
  }
}

export function saveSheetUrl(market, url) {
  try {
    const key = getKeys(market).url;
    if (url) localStorage.setItem(key, url.trim());
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function saveCustomSales(market, salesArray, label) {
  try {
    const keys = getKeys(market);
    localStorage.setItem(keys.data, JSON.stringify(salesArray));
    localStorage.setItem(keys.meta, JSON.stringify({
      label: label || 'Загруженный файл',
      updatedAt: Date.now(),
      count: salesArray.length,
    }));
  } catch {
    // ignore quota errors
  }
}

export function clearCustomSource(market) {
  try {
    const keys = getKeys(market);
    localStorage.removeItem(keys.url);
    localStorage.removeItem(keys.data);
    localStorage.removeItem(keys.meta);
  } catch {
    // ignore
  }
}

export async function fetchSalesFromCsvUrl(url, market = 'eu') {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Не удалось загрузить CSV (HTTP ${res.status})`);
  const text = await res.text();
  const parsed = parseCsv(text).map((row) => normalizeSaleRecord(row, market)).filter(Boolean);
  if (parsed.length === 0) {
    throw new Error('В таблице не найдено корректных строк (проверьте заголовки coinId, date, origPrice / priceUsd).');
  }
  return parsed;
}

export async function loadMarketData() {
  try {
    const res = await fetch('data/coinstrailMarket.json');
    if (!res.ok) return {};
    return await res.json();
  } catch (err) {
    console.warn('Не удалось загрузить coinstrailMarket.json:', err);
    return {};
  }
}

export async function loadEuSalesData(marketData = null) {
  // 1) Пользовательская ссылка EU Google Sheets из localStorage
  const savedUrl = getSavedSheetUrl('eu');
  if (savedUrl) {
    try {
      const sales = await fetchSalesFromCsvUrl(savedUrl, 'eu');
      return {
        sales,
        sourceType: 'sheets',
        sourceLabel: 'Google Таблица (EU)',
        sourceDetail: savedUrl,
      };
    } catch (err) {
      console.warn('Не удалось загрузить EU Google Таблицу:', err);
    }
  }

  // 2) Локально загруженный EU файл
  try {
    const keys = getKeys('eu');
    const rawCustom = localStorage.getItem(keys.data);
    if (rawCustom) {
      const parsed = JSON.parse(rawCustom);
      const meta = JSON.parse(localStorage.getItem(keys.meta) || '{}');
      if (Array.isArray(parsed) && parsed.length > 0) {
        return {
          sales: parsed.map((r) => ({ ...r, market: 'eu' })),
          sourceType: 'file',
          sourceLabel: meta.label || 'Локальный файл (EU)',
          sourceDetail: '',
        };
      }
    }
  } catch {
    // ignore
  }

  // 3) Ссылка из config.js
  if (CONFIG.euSheetCsvUrl) {
    try {
      const sales = await fetchSalesFromCsvUrl(CONFIG.euSheetCsvUrl, 'eu');
      return {
        sales,
        sourceType: 'sheets',
        sourceLabel: 'Google Таблица (EU, config.js)',
        sourceDetail: CONFIG.euSheetCsvUrl,
      };
    } catch (err) {
      console.warn('Не удалось загрузить EU Google Таблицу из config.js:', err);
    }
  }

  // 4) Реальные закрытые лоты (CoinArchives: Tier 1/2 EU + US/JP) для целевых монет
  //    и публичные данные coinstrailMarket.json для остальных монет (10р, 5р).
  let realAuctionLots = [];
  const verifiedCoinIds = new Set();
  try {
    const res = await fetch('data/euAuctionSales.json');
    if (res.ok) {
      const rawList = await res.json();
      if (Array.isArray(rawList) && rawList.length > 0) {
        realAuctionLots = rawList.map((r) => normalizeSaleRecord(r, 'eu')).filter(Boolean);
        realAuctionLots.forEach((l) => verifiedCoinIds.add(l.coinId));
      }
    }
  } catch (err) {
    console.warn('Не удалось загрузить euAuctionSales.json:', err);
  }

  const market = marketData || (await loadMarketData());
  const ctLots = [];
  Object.values(market || {}).forEach((entry) => {
    if (!entry || !Array.isArray(entry.lots)) return;
    entry.lots.forEach((l) => {
      if (verifiedCoinIds.has(l.coinId)) return;
      ctLots.push({
        market: 'eu',
        coinId: l.coinId,
        date: l.date || '',
        priceUsd: (typeof l.priceUsd === 'number' && l.priceUsd > 0) ? l.priceUsd : null,
        origPrice: (typeof l.origPrice === 'number' && l.origPrice > 0) ? l.origPrice : null,
        origCurrency: l.origCurrency || 'USD',
        commissionPct: Number.isFinite(Number(l.commissionPct)) ? Number(l.commissionPct) : CONFIG.defaultBuyerPremiumPct,
        condition: String(l.condition || '').trim(),
        grade: String(l.grade || '').trim(),
        grader: String(l.grader || '').trim(),
        auctionHouse: String(l.auctionHouse || l.auction || '').trim(),
        auction: String(l.auction || l.auctionHouse || 'Не указан').trim(),
        lot: String(l.lot || '').trim(),
        url: String(l.url || '').trim(),
        note: String(l.note || '').trim(),
      });
    });
  });

  return {
    sales: realAuctionLots.concat(ctLots),
    sourceType: 'coinstrail',
    sourceLabel: 'Европа (аукционы)',
    sourceDetail: realAuctionLots.length
      ? 'data/euAuctionSales.json + data/coinstrailMarket.json'
      : 'data/coinstrailMarket.json',
  };
}

export async function loadCisSalesData() {
  // 1) Пользовательская ссылка CIS Google Sheets из localStorage
  const savedUrl = getSavedSheetUrl('cis');
  if (savedUrl) {
    try {
      const sales = await fetchSalesFromCsvUrl(savedUrl, 'cis');
      return {
        sales,
        sourceType: 'sheets',
        sourceLabel: 'Google Таблица (СНГ)',
        sourceDetail: savedUrl,
      };
    } catch (err) {
      console.warn('Не удалось загрузить СНГ Google Таблицу:', err);
    }
  }

  // 2) Локально загруженный CIS файл
  try {
    const keys = getKeys('cis');
    const rawCustom = localStorage.getItem(keys.data);
    if (rawCustom) {
      const parsed = JSON.parse(rawCustom);
      const meta = JSON.parse(localStorage.getItem(keys.meta) || '{}');
      if (Array.isArray(parsed) && parsed.length > 0) {
        return {
          sales: parsed.map((r) => ({ ...r, market: 'cis' })),
          sourceType: 'file',
          sourceLabel: meta.label || 'Локальный файл (СНГ)',
          sourceDetail: '',
        };
      }
    }
  } catch {
    // ignore
  }

  // 3) Ссылка из config.js
  if (CONFIG.cisSheetCsvUrl) {
    try {
      const sales = await fetchSalesFromCsvUrl(CONFIG.cisSheetCsvUrl, 'cis');
      return {
        sales,
        sourceType: 'sheets',
        sourceLabel: 'Google Таблица (СНГ, config.js)',
        sourceDetail: CONFIG.cisSheetCsvUrl,
      };
    } catch (err) {
      console.warn('Не удалось загрузить СНГ Google Таблицу из config.js:', err);
    }
  }

  // 4) Файл data/meshokSales.json (по умолчанию пустой массив [])
  try {
    const res = await fetch('data/meshokSales.json');
    if (res.ok) {
      const rawList = await res.json();
      if (Array.isArray(rawList) && rawList.length > 0) {
        const sales = rawList.map((r) => normalizeSaleRecord(r, 'cis')).filter(Boolean);
        if (sales.length > 0) {
          return {
            sales,
            sourceType: 'builtin',
            sourceLabel: 'Мешок (2026)',
            sourceDetail: 'data/meshokSales.json',
          };
        }
      }
    }
  } catch {
    // ignore
  }

  return {
    sales: [],
    sourceType: 'empty',
    sourceLabel: 'Не загружено',
    sourceDetail: '',
  };
}
