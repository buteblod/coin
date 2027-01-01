import { CONFIG } from '../config.js';

const CACHE_KEY = 'gold_coins_rates_v1';
const BSDM_CACHE_KEY = 'gold_coins_bsdm_v1';
const BSDM_URL = 'https://bsdm.by/prejskurant/';
const CBR_METALL_URL = 'https://www.cbr.ru/hd_base/metall/metall_base_new/';

let state = {
  rates: { ...CONFIG.fallbackRates },
  source: 'fallback',
  updatedAt: null,
  updatedAtMinsk: null,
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

let cbrState = {
  goldPerGramRub: null,
  usdRub: null,
  asOf: null,
  source: CBR_METALL_URL,
  sourceType: 'none',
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

async function loadLiveRatesFile(forceRefresh = false) {
  try {
    const url = forceRefresh ? `data/liveRates.json?_t=${Date.now()}` : 'data/liveRates.json';
    const res = await fetchWithTimeout(url, 5000);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.rates) return null;

    const nextRates = { ...CONFIG.fallbackRates };
    if (Number.isFinite(Number(data.rates.RUB))) nextRates.RUB = Number(data.rates.RUB);
    if (Number.isFinite(Number(data.rates.EUR))) nextRates.EUR = Number(data.rates.EUR);
    if (Number.isFinite(Number(data.rates.BYN))) nextRates.BYN = Number(data.rates.BYN);
    if (Number.isFinite(Number(data.rates.XAU_USD))) nextRates.XAU_USD = Number(data.rates.XAU_USD);

    state = {
      rates: nextRates,
      source: 'live-file',
      updatedAt: data.updatedAt ? Date.parse(data.updatedAt) || Date.now() : Date.now(),
      updatedAtMinsk: data.updatedAtMinsk || null,
      isLive: true,
    };
    writeCache(CACHE_KEY, state);

    if (data.bsdm && Number.isFinite(Number(data.bsdm.gold900PerGramByn))) {
      bsdmState = {
        gold900PerGramByn: Number(data.bsdm.gold900PerGramByn),
        goldPurePerGramByn: Number(data.bsdm.goldPurePerGramByn) || bsdmState.goldPurePerGramByn,
        asOf: data.bsdm.asOf || bsdmState.asOf,
        source: data.bsdm.source || BSDM_URL,
        sourceType: 'live-file',
        updatedAt: Date.now(),
      };
      writeCache(BSDM_CACHE_KEY, bsdmState);
    }

    if (data.cbr && Number.isFinite(Number(data.cbr.goldPerGramRub)) && Number(data.cbr.goldPerGramRub) > 0) {
      cbrState = {
        goldPerGramRub: Number(data.cbr.goldPerGramRub),
        usdRub: Number.isFinite(Number(data.cbr.usdRub)) ? Number(data.cbr.usdRub) : null,
        asOf: data.cbr.asOf || null,
        source: data.cbr.source || CBR_METALL_URL,
        sourceType: 'live-file',
        updatedAt: Date.now(),
      };
    }

    return state;
  } catch {
    return null;
  }
}

export async function loadRates(forceRefresh = false) {
  // 1) Главный источник: единый файл data/liveRates.json (обновляется GitHub Actions 2 раза в день: 13:00 и 18:30 Минск)
  const fileState = await loadLiveRatesFile(forceRefresh);
  if (fileState && !forceRefresh) {
    return state;
  }

  const bsdmPromise = (fileState && bsdmState.sourceType === 'live-file' && !forceRefresh)
    ? Promise.resolve(bsdmState)
    : loadBsdmRates(forceRefresh);

  const cached = readCache(CACHE_KEY);
  if (!forceRefresh && cached && cached.rates && Date.now() - cached.updatedAt < CONFIG.ratesCacheTtlMs) {
    state = cached;
    await bsdmPromise;
    return state;
  }

  const nextRates = fileState ? { ...fileState.rates } : { ...CONFIG.fallbackRates };
  let gotFx = false;
  let gotGold = false;

  // 2) Валютные курсы (USD -> RUB, EUR, BYN)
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

  // 3) Спот-цена золота XAU/USD
  try {
    const gold = await fetchJsonWithAllOriginsFallback('https://api.gold-api.com/price/XAU');
    if (gold && Number.isFinite(Number(gold.price)) && Number(gold.price) > 1000) {
      nextRates.XAU_USD = Number(gold.price);
      gotGold = true;
    }
  } catch {
    // попробуем резервный источник ниже
  }

  // 4) Резервный источник для недостающих данных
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
      // остаёмся на файле/кэше/фолбэке
    }
  }

  if (gotFx || gotGold) {
    state = {
      rates: nextRates,
      source: fileState ? 'live-file' : (gotFx && gotGold ? 'live' : 'partial'),
      updatedAt: Date.now(),
      updatedAtMinsk: fileState ? fileState.updatedAtMinsk : null,
      isLive: true,
    };
    writeCache(CACHE_KEY, state);
  } else if (fileState) {
    state = fileState;
  } else if (cached && cached.rates) {
    state = { ...cached, source: 'cache' };
  } else {
    state = {
      rates: { ...CONFIG.fallbackRates },
      source: 'fallback',
      updatedAt: Date.now(),
      updatedAtMinsk: null,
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

export function getCbrState() {
  return cbrState;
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
      isCbr: false,
      label: 'Скупка по металлу',
      subText: `Скупка bsdm.by · ${rateStr} BYN/г (900 проба)`,
      title: `Прейскурант скупки bsdm.by: 900 проба ${rateStr} BYN/г, в чистоте ${pureStr} BYN/г (на ${bsdmState.asOf || '—'})`,
      sourceUrl: BSDM_URL,
    };
  }
  if (currency === 'RUB' && cbrState.goldPerGramRub && cbrState.goldPerGramRub > 0) {
    const ratePure = cbrState.goldPerGramRub;
    const pureGr = Number(specs.pureGoldGr) || (Number(specs.pureGoldOz) * 31.1034768);
    const amount = pureGr * ratePure;
    const rateStr = ratePure.toFixed(2).replace('.', ',');
    const pureGrStr = pureGr.toFixed(2).replace('.', ',');
    return {
      amount,
      amountUsd: convertToUsd(amount, 'RUB'),
      formatted: formatMoney(amount, 'RUB'),
      isBsdm: false,
      isCbr: true,
      label: 'По металлу (ЦБ РФ)',
      subText: `Учётная цена ЦБ РФ · ${rateStr} ₽/г (чистое золото)`,
      title: `Учётная цена золота ЦБ РФ: ${rateStr} ₽/г × ${pureGrStr} г чистого золота (на ${cbrState.asOf || '—'})`,
      sourceUrl: cbrState.source || CBR_METALL_URL,
    };
  }
  const usd = getMetalPriceUsd(specs.pureGoldOz);
  return {
    amount: convertFromUsd(usd, currency),
    amountUsd: usd,
    formatted: formatUsd(usd, currency),
    isBsdm: false,
    isCbr: false,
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
  if (currency === 'RUB' && cbrState.goldPerGramRub && cbrState.goldPerGramRub > 0) {
    const rateStr = cbrState.goldPerGramRub.toFixed(2).replace('.', ',');
    return {
      label: 'ЦБ РФ Au:',
      value: `${rateStr} ₽`,
      unit: '/г',
      title: `Учётная цена золота ЦБ РФ за 1 г в чистоте (на ${cbrState.asOf || '—'})`,
    };
  }
  return {
    label: 'Au:',
    value: formatGoldSpot(currency),
    unit: '/oz',
    title: 'Автоматический спот-курс золота (XAU)',
  };
}
