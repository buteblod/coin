import { CONFIG } from '../config.js';

const CACHE_KEY = 'gold_coins_rates_v1';
const BSDM_CACHE_KEY = 'gold_coins_bsdm_v1';
const BSDM_URL = 'https://bsdm.by/prejskurant/';

let state = {
  rates: { ...CONFIG.fallbackRates },
  source: 'fallback',
  updatedAt: null,
  isLive: false,
};

let bsdmState = {
  gold900PerGramByn: 316.98,
  goldPurePerGramByn: 352.20,
  asOf: '2026-12-31',
  source: BSDM_URL,
  sourceType: 'snapshot',
  updatedAt: null,
};

function readCache(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.updatedAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // ignore storage errors
  }
}

async function fetchWithTimeout(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 5000) {
  const res = await fetchWithTimeout(url, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

async function fetchJsonWithAllOriginsFallback(url, timeoutMs = 5000) {
  try {
    return await fetchJsonWithTimeout(url, timeoutMs);
  } catch {
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`;
    return await fetchJsonWithTimeout(proxyUrl, 6000);
  }
}

function parseBsdmNumber(str) {
  if (!str) return null;
  const cleaned = String(str).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').replace(/\s+/g, '').replace(',', '.');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseBsdmHtml(html) {
  let gold900PerGramByn = null;
  let goldPurePerGramByn = null;
  const tables = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) || [];
  for (const t of tables) {
    if (!gold900PerGramByn && /Золото\s+в\s+изделиях\s+и\s+ломе/i.test(t) && /900/.test(t)) {
      const rows = t.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (let i = 0; i < rows.length - 1; i++) {
        if (/Золото\s+в\s+изделиях\s+и\s+ломе/i.test(rows[i])) {
          const headerCells = (rows[i].match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').trim());
          const priceCells = (rows[i + 1].match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').trim());
          const idx900 = headerCells.findIndex((c) => /\b900\b/.test(c));
          const offset = headerCells.length - priceCells.length;
          const pIdx = idx900 - offset;
          if (idx900 >= 0 && pIdx >= 0 && pIdx < priceCells.length) {
            gold900PerGramByn = parseBsdmNumber(priceCells[pIdx]);
          }
        }
      }
    }
    if (!goldPurePerGramByn && /Цена\s+за\s+1\s+грамм\s+металла\s+в\s+чистоте/i.test(t)) {
      const rows = t.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (const r of rows) {
        if (/Цена\s+за\s+1\s+грамм\s+металла\s+в\s+чистоте/i.test(r)) {
          const cells = (r.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').trim());
          if (cells.length >= 2) goldPurePerGramByn = parseBsdmNumber(cells[1]);
        }
      }
    }
  }
  return { gold900PerGramByn, goldPurePerGramByn };
}

export async function loadBsdmRates(forceRefresh = false) {
  const cached = readCache(BSDM_CACHE_KEY);
  if (!forceRefresh && cached && cached.gold900PerGramByn && Date.now() - cached.updatedAt < CONFIG.ratesCacheTtlMs) {
    bsdmState = cached;
    return bsdmState;
  }

  const isGithubPages = typeof window !== 'undefined'
    && window.location
    && window.location.hostname.endsWith('.github.io');

  // 1) Cloudflare Pages Function (/api/bsdm) — работает при деплое на Cloudflare Pages
  if (!isGithubPages) {
    try {
      const res = await fetchWithTimeout('/api/bsdm', 3000);
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        const data = await res.json();
        if (Number.isFinite(data.gold900PerGramByn) && data.gold900PerGramByn > 0) {
          bsdmState = {
            gold900PerGramByn: data.gold900PerGramByn,
            goldPurePerGramByn: data.goldPurePerGramByn || bsdmState.goldPurePerGramByn,
            asOf: data.asOf || new Date().toISOString().slice(0, 10),
            source: BSDM_URL,
            sourceType: 'live-api',
            updatedAt: Date.now(),
          };
          writeCache(BSDM_CACHE_KEY, bsdmState);
          return bsdmState;
        }
      }
    } catch {
      // локальный сервер / статический хостинг без /api/bsdm
    }
  }

  // 2) Публичный CORS-прокси allorigins.win (/raw, затем /get)
  try {
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(BSDM_URL)}`;
    const res = await fetchWithTimeout(proxyUrl, 6000);
    if (res.ok) {
      const html = await res.text();
      const parsed = parseBsdmHtml(html);
      if (parsed.gold900PerGramByn) {
        bsdmState = {
          gold900PerGramByn: parsed.gold900PerGramByn,
          goldPurePerGramByn: parsed.goldPurePerGramByn || Math.round((parsed.gold900PerGramByn / 0.9) * 100) / 100,
          asOf: new Date().toISOString().slice(0, 10),
          source: BSDM_URL,
          sourceType: 'live-proxy',
          updatedAt: Date.now(),
        };
        writeCache(BSDM_CACHE_KEY, bsdmState);
        return bsdmState;
      }
    }
  } catch {
    // пробуем формат /get ниже
  }

  try {
    const proxyGetUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(BSDM_URL)}`;
    const data = await fetchJsonWithTimeout(proxyGetUrl, 6000);
    const html = data && typeof data.contents === 'string' ? data.contents : '';
    if (html) {
      const parsed = parseBsdmHtml(html);
      if (parsed.gold900PerGramByn) {
        bsdmState = {
          gold900PerGramByn: parsed.gold900PerGramByn,
          goldPurePerGramByn: parsed.goldPurePerGramByn || Math.round((parsed.gold900PerGramByn / 0.9) * 100) / 100,
          asOf: new Date().toISOString().slice(0, 10),
          source: BSDM_URL,
          sourceType: 'live-proxy',
          updatedAt: Date.now(),
        };
        writeCache(BSDM_CACHE_KEY, bsdmState);
        return bsdmState;
      }
    }
  } catch {
    // фолбэк на локальный снимок
  }

  // 3) Локальный снимок data/bsdmRates.json
  try {
    const snap = await fetchJsonWithTimeout('data/bsdmRates.json', 3000);
    if (snap && Number.isFinite(snap.gold900PerGramByn)) {
      bsdmState = {
        gold900PerGramByn: snap.gold900PerGramByn,
        goldPurePerGramByn: snap.goldPurePerGramByn || 352.20,
        asOf: snap.asOf || '2026-12-31',
        source: snap.source || BSDM_URL,
        sourceType: 'snapshot',
        updatedAt: Date.now(),
      };
      writeCache(BSDM_CACHE_KEY, bsdmState);
      return bsdmState;
    }
  } catch {
    // остаёмся на встроенных значениях
  }

  return bsdmState;
}

export async function loadRates(forceRefresh = false) {
  const bsdmPromise = loadBsdmRates(forceRefresh);

  const cached = readCache(CACHE_KEY);
  if (!forceRefresh && cached && cached.rates && Date.now() - cached.updatedAt < CONFIG.ratesCacheTtlMs) {
    state = cached;
    await bsdmPromise;
    return state;
  }

  const nextRates = { ...CONFIG.fallbackRates };
  let gotFx = false;
  let gotGold = false;

  // 1) Валютные курсы (USD -> RUB, EUR, BYN)
  try {
    const fx = await fetchJsonWithAllOriginsFallback('https://open.er-api.com/v6/latest/USD');
    if (fx && fx.rates) {
      if (Number.isFinite(fx.rates.RUB)) nextRates.RUB = fx.rates.RUB;
      if (Number.isFinite(fx.rates.EUR)) nextRates.EUR = fx.rates.EUR;
      if (Number.isFinite(fx.rates.BYN)) nextRates.BYN = fx.rates.BYN;
      gotFx = true;
    }
  } catch {
    // попробуем резервный источник ниже
  }

  // 2) Спот-цена золота XAU/USD
  try {
    const gold = await fetchJsonWithAllOriginsFallback('https://api.gold-api.com/price/XAU');
    if (gold && Number.isFinite(Number(gold.price)) && Number(gold.price) > 1000) {
      nextRates.XAU_USD = Number(gold.price);
      gotGold = true;
    }
  } catch {
    // попробуем резервный источник ниже
  }

  // 3) Резервный источник для недостающих данных
  if (!gotFx || !gotGold) {
    try {
      const backup = await fetchJsonWithAllOriginsFallback(
        'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json'
      );
      if (backup && backup.usd) {
        if (!gotFx) {
          if (Number.isFinite(backup.usd.rub)) nextRates.RUB = backup.usd.rub;
          if (Number.isFinite(backup.usd.eur)) nextRates.EUR = backup.usd.eur;
          if (Number.isFinite(backup.usd.byn)) nextRates.BYN = backup.usd.byn;
          gotFx = true;
        }
        if (!gotGold && Number.isFinite(backup.usd.xau) && backup.usd.xau > 0) {
          nextRates.XAU_USD = 1 / backup.usd.xau;
          gotGold = true;
        }
      }
    } catch {
      // остаёмся на кэше или фолбэке
    }
  }

  if (gotFx || gotGold) {
    state = {
      rates: nextRates,
      source: gotFx && gotGold ? 'live' : 'partial',
      updatedAt: Date.now(),
      isLive: true,
    };
    writeCache(CACHE_KEY, state);
  } else if (cached && cached.rates) {
    state = { ...cached, source: 'cache' };
  } else {
    state = {
      rates: { ...CONFIG.fallbackRates },
      source: 'fallback',
      updatedAt: Date.now(),
      isLive: false,
    };
  }

  await bsdmPromise;
  return state;
}

export function getRatesState() {
  return state;
}

export function getBsdmState() {
  return bsdmState;
}

export function convertFromUsd(amountUsd, currency = 'USD') {
  const rate = currency === 'USD' ? 1 : (state.rates[currency] || CONFIG.fallbackRates[currency] || 1);
  return amountUsd * rate;
}

export function convertToUsd(amount, currency = 'USD') {
  if (!currency || currency === 'USD') return amount;
  const rate = state.rates[currency] || CONFIG.fallbackRates[currency] || 1;
  return amount / rate;
}

export function getMetalPriceUsd(pureGoldOz) {
  const xau = state.rates.XAU_USD || CONFIG.fallbackRates.XAU_USD;
  return pureGoldOz * xau;
}

export function getMetalPrice(pureGoldOz, currency = 'USD') {
  return convertFromUsd(getMetalPriceUsd(pureGoldOz), currency);
}

export function formatMoney(amount, currency = 'USD', opts = {}) {
  const meta = CONFIG.currencyMeta[currency] || CONFIG.currencyMeta.USD;
  const rounded = Number.isFinite(amount)
    ? Math.round(amount).toLocaleString('ru-RU').replace(/\u00a0/g, ' ')
    : '—';
  if (opts.noSymbol) return rounded;
  if (meta.position === 'prefix') return `${meta.symbol} ${rounded}`;
  return `${rounded} ${meta.symbol}`;
}

export function formatUsd(amountUsd, currency = 'USD', opts = {}) {
  return formatMoney(convertFromUsd(amountUsd, currency), currency, opts);
}

export function formatGoldSpot(currency = 'USD') {
  const spotUsd = state.rates.XAU_USD || CONFIG.fallbackRates.XAU_USD;
  return formatUsd(spotUsd, currency);
}

export function getMetalValueForDisplay(specs, currency = 'USD') {
  if (currency === 'BYN') {
    const rate900 = bsdmState.gold900PerGramByn || 316.98;
    const ratePure = bsdmState.goldPurePerGramByn || 352.20;
    const weightGr = Number(specs.weightGr) || (Number(specs.pureGoldGr) / 0.9);
    const amount = weightGr * rate900;
    const rateStr = rate900.toFixed(2).replace('.', ',');
    const pureStr = ratePure.toFixed(2).replace('.', ',');
    return {
      amount,
      amountUsd: convertToUsd(amount, 'BYN'),
      formatted: formatMoney(amount, 'BYN'),
      isBsdm: true,
      label: 'Скупка по металлу',
      subText: `Скупка bsdm.by · ${rateStr} BYN/г (900 проба)`,
      title: `Прейскурант скупки bsdm.by: 900 проба ${rateStr} BYN/г, в чистоте ${pureStr} BYN/г`,
      sourceUrl: BSDM_URL,
    };
  }
  const usd = getMetalPriceUsd(specs.pureGoldOz);
  return {
    amount: convertFromUsd(usd, currency),
    amountUsd: usd,
    formatted: formatUsd(usd, currency),
    isBsdm: false,
    label: 'Цена по металлу',
    subText: `${specs.pureGoldOz} oz · спот ${formatGoldSpot(currency)}/oz`,
    title: 'Расчёт по мировому спот-курсу золота (XAU)',
    sourceUrl: '',
  };
}

export function formatGoldTicker(currency = 'USD') {
  if (currency === 'BYN') {
    const rateStr = (bsdmState.gold900PerGramByn || 316.98).toFixed(2).replace('.', ',');
    const pureStr = (bsdmState.goldPurePerGramByn || 352.20).toFixed(2).replace('.', ',');
    return {
      label: 'Скупка 900:',
      value: `${rateStr} BYN`,
      unit: '/г',
      title: `Прейскурант скупки bsdm.by (900 проба; чистое золото: ${pureStr} BYN/г)`,
    };
  }
  return {
    label: 'Au:',
    value: formatGoldSpot(currency),
    unit: '/oz',
    title: 'Автоматический спот-курс золота (XAU)',
  };
}
