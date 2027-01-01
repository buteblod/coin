import { convertFromUsd, formatMoney, getRatesState, getBsdmState, getCbrState } from './rates.js';

let chartInstance = null;

// Относительный исторический курс золота к текущему спот-курсу (для ориентировочной линии)
const HIST_GOLD_RATIO = {
  2002: 0.10, 2003: 0.12, 2004: 0.13, 2005: 0.14, 2006: 0.19, 2007: 0.22,
  2008: 0.28, 2009: 0.31, 2010: 0.39, 2011: 0.50, 2012: 0.54, 2013: 0.46,
  2014: 0.41, 2015: 0.38, 2016: 0.41, 2017: 0.41, 2018: 0.42, 2019: 0.46,
  2020: 0.58, 2021: 0.59, 2022: 0.59, 2023: 0.64, 2024: 0.78,
  2025: 0.90, 2026: 1.00,
};

function dateToYearFloat(dateStr) {
  const parts = String(dateStr || '').split('-').map(Number);
  const y = parts[0] || 2026;
  const m = (parts[1] || 1) - 1;
  const d = parts[2] || 1;
  return y + (m * 30.4 + d) / 365.25;
}

export function destroyChart() {
  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }
}

function buildTrendFromLots(pricedSales, currency, labelPrefix, colorHex, fillRgba) {
  const byYear = new Map();
  pricedSales.forEach((s) => {
    const y = Number(s.date.slice(0, 4));
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(s.effectiveUsd);
  });
  const sortedYears = Array.from(byYear.keys()).sort((a, b) => a - b);
  if (!sortedYears.length) return [];

  const upperPts = [];
  const lowerPts = [];
  const avgPts = [];
  sortedYears.forEach((y) => {
    const arr = byYear.get(y).slice().sort((a, b) => a - b);
    const qLow = arr[Math.floor((arr.length - 1) * 0.15)];
    const qHigh = arr[Math.floor((arr.length - 1) * 0.85)];
    const avg = arr.reduce((sum, v) => sum + v, 0) / arr.length;
    const x = y + 0.5;
    lowerPts.push({ x, y: convertFromUsd(qLow, currency) });
    upperPts.push({ x, y: convertFromUsd(qHigh, currency) });
    avgPts.push({ x, y: convertFromUsd(avg, currency) });
  });

  const out = [];
  if (sortedYears.length > 1) {
    out.push({
      label: `Коридор ${labelPrefix} (верх)`,
      type: 'line',
      data: upperPts,
      borderColor: fillRgba.replace(/[\d.]+\)$/, '0.30)'),
      borderWidth: 1,
      pointRadius: 0,
      fill: '+1',
      backgroundColor: fillRgba,
      tension: 0.3,
      order: 4,
    });
    out.push({
      label: `Коридор ${labelPrefix} (низ)`,
      type: 'line',
      data: lowerPts,
      borderColor: fillRgba.replace(/[\d.]+\)$/, '0.30)'),
      borderWidth: 1,
      pointRadius: 0,
      fill: false,
      tension: 0.3,
      order: 4,
    });
  }

  out.push({
    label: `Средняя ${labelPrefix}`,
    type: 'line',
    data: avgPts,
    borderColor: colorHex,
    borderWidth: 2.5,
    pointRadius: sortedYears.length === 1 ? 6 : 3,
    pointBackgroundColor: colorHex,
    fill: false,
    tension: 0.3,
    order: 2,
  });

  return out;
}

export function renderSalesChart(canvas, {
  marketMode = 'compare', // 'compare' | 'eu' | 'cis'
  euSales = [],
  cisSales = [],
  pureGoldOz,
  currency,
  showSales = true,
  showTrend = true,
  showMetal = true,
  euPriceSummary = null,
  includeCommission = true,
  recordSaleUsd = null,
  recordSaleMeta = null,
}) {
  destroyChart();
  if (!canvas || typeof window.Chart === 'undefined') return;

  const ctx = canvas.getContext('2d');
  const rates = getRatesState().rates;
  const spotUsd = rates.XAU_USD || 3050;

  const useEu = marketMode === 'eu' || marketMode === 'compare';
  const useCis = marketMode === 'cis' || marketMode === 'compare';

  const euPriced = useEu ? euSales.filter((s) => typeof s.effectiveUsd === 'number' && s.effectiveUsd > 0) : [];
  const cisPriced = useCis ? cisSales.filter((s) => typeof s.effectiveUsd === 'number' && s.effectiveUsd > 0) : [];

  // Определяем диапазон лет
  let allYears = [];
  euPriced.concat(cisPriced).forEach((s) => {
    const y = Number(String(s.date || '').slice(0, 4));
    if (y > 1990) allYears.push(y);
  });

  let minYear = 2024;
  let maxYear = 2026;
  if (useEu && euPriceSummary && euPriceSummary.yearsPeriod && euPriced.length === 0) {
    maxYear = Number(String(euPriceSummary.asOf || '2026').slice(0, 4)) || 2026;
    const span = Math.max(2, Math.min(25, Number(euPriceSummary.yearsPeriod)));
    minYear = maxYear - span + 1;
    if (allYears.length) {
      minYear = Math.min(minYear, ...allYears);
      maxYear = Math.max(maxYear, ...allYears);
    }
  } else if (allYears.length) {
    minYear = Math.min(...allYears);
    maxYear = Math.max(...allYears);
    if (minYear === maxYear) minYear = maxYear - 1;
  }

  const datasets = [];

  // === ЕВРОПА (Coinstrail) ===
  if (useEu) {
    if (showTrend) {
      if (euPriced.length > 0) {
        datasets.push(...buildTrendFromLots(euPriced, currency, '(EU)', '#2563eb', 'rgba(37, 99, 235, 0.11)'));
      } else if (euPriceSummary) {
        const bucket = includeCommission ? euPriceSummary.withFees : euPriceSummary.withoutFees;
        if (bucket && Number.isFinite(bucket.trend) && bucket.trend > 0) {
          const endTrend = bucket.trend;
          const pct = Number.isFinite(bucket.trendChangePercent) ? bucket.trendChangePercent : 0;
          const startTrend = pct > -95 ? endTrend / (1 + pct / 100) : endTrend * 0.5;
          const corrLowRatio = (bucket.corridor && bucket.corridor.lower > 0) ? (bucket.corridor.lower / endTrend) : 0.65;
          const corrHighRatio = (bucket.corridor && bucket.corridor.upper > 0) ? (bucket.corridor.upper / endTrend) : 1.5;

          const rStart = HIST_GOLD_RATIO[minYear] || 0.25;
          const rEnd = HIST_GOLD_RATIO[maxYear] || 1.0;

          const upperPts = [];
          const lowerPts = [];
          const avgPts = [];
          const steps = Math.max(2, maxYear - minYear + 1);

          for (let i = 0; i < steps; i++) {
            const y = minYear + i;
            const t = steps > 1 ? i / (steps - 1) : 1;
            const r = HIST_GOLD_RATIO[y] || (rStart + (rEnd - rStart) * t);
            const norm = rEnd > rStart ? (r - rStart) / (rEnd - rStart) : t;
            const val = Math.max(0, startTrend + (endTrend - startTrend) * Math.max(0, Math.min(1, norm)));
            const x = y + (i === steps - 1 ? 0.9 : 0.5);
            avgPts.push({ x, y: convertFromUsd(val, currency) });
            lowerPts.push({ x, y: convertFromUsd(val * corrLowRatio, currency) });
            upperPts.push({ x, y: convertFromUsd(val * corrHighRatio, currency) });
          }

          datasets.push({
            label: 'Коридор EU (верх)',
            type: 'line',
            data: upperPts,
            borderColor: 'rgba(37, 99, 235, 0.24)',
            borderWidth: 1,
            pointRadius: 0,
            fill: '+1',
            backgroundColor: 'rgba(37, 99, 235, 0.11)',
            tension: 0.35,
            order: 4,
          });
          datasets.push({
            label: 'Коридор EU (низ)',
            type: 'line',
            data: lowerPts,
            borderColor: 'rgba(37, 99, 235, 0.24)',
            borderWidth: 1,
            pointRadius: 0,
            fill: false,
            tension: 0.35,
            order: 4,
          });
          datasets.push({
            label: 'Средняя EU (Coinstrail)',
            type: 'line',
            data: avgPts,
            borderColor: '#2563eb',
            borderWidth: 2.5,
            pointRadius: avgPts.map((_, idx) => (idx === avgPts.length - 1 || idx === 0 ? 4.5 : 1.5)),
            pointBackgroundColor: '#2563eb',
            fill: false,
            tension: 0.35,
            order: 2,
          });
        }
      }
    }

    if (showSales) {
      if (euPriced.length > 0) {
        datasets.push({
          label: 'Продажи EU',
          type: 'scatter',
          data: euPriced.map((s) => ({
            x: dateToYearFloat(s.date),
            y: convertFromUsd(s.effectiveUsd, currency),
            sale: s,
          })),
          backgroundColor: 'rgba(35, 40, 82, 0.78)',
          borderColor: '#ffffff',
          borderWidth: 1,
          pointRadius: 4,
          pointHoverRadius: 6,
          order: 1,
        });
      }

      if (recordSaleUsd && recordSaleMeta && recordSaleMeta.date) {
        const recY = Number(recordSaleMeta.date.slice(0, 4));
        if (recY >= minYear && recY <= maxYear + 1) {
          datasets.push({
            label: 'Рекорд EU',
            type: 'scatter',
            data: [{
              x: dateToYearFloat(recordSaleMeta.date),
              y: convertFromUsd(recordSaleUsd, currency),
              record: recordSaleMeta,
            }],
            backgroundColor: '#1d4ed8',
            borderColor: '#ffffff',
            borderWidth: 2,
            pointRadius: 6.5,
            pointHoverRadius: 8,
            order: 0,
          });
        }
      }
    }
  }

  // === СНГ (Мешок) ===
  if (useCis && cisPriced.length > 0) {
    if (showTrend) {
      datasets.push(...buildTrendFromLots(cisPriced, currency, '(СНГ)', '#10b981', 'rgba(16, 185, 129, 0.14)'));
    }
    if (showSales) {
      datasets.push({
        label: 'Продажи СНГ (Мешок)',
        type: 'scatter',
        data: cisPriced.map((s) => ({
          x: dateToYearFloat(s.date),
          y: convertFromUsd(s.effectiveUsd, currency),
          sale: s,
        })),
        backgroundColor: '#059669',
        borderColor: '#ffffff',
        borderWidth: 1.5,
        pointRadius: 5,
        pointHoverRadius: 7,
        order: 0,
      });
    }
  }

  // === Цена по металлу ===
  if (showMetal) {
    const isBynBsdm = currency === 'BYN';
    const bsdm = getBsdmState();
    const cbr = getCbrState();
    const isRubCbr = currency === 'RUB' && cbr && cbr.goldPerGramRub > 0;
    const pureGoldGr = pureGoldOz * 31.1034768;
    const weightGr = pureGoldGr / 0.9;
    const metalNowDisplay = isBynBsdm
      ? weightGr * (bsdm.gold900PerGramByn || 316.98)
      : (isRubCbr
        ? pureGoldGr * cbr.goldPerGramRub
        : convertFromUsd(pureGoldOz * spotUsd, currency));
    const metalPts = [];
    for (let y = minYear; y <= maxYear; y++) {
      const ratio = HIST_GOLD_RATIO[y] || (y >= 2026 ? 1.0 : 0.45);
      metalPts.push({ x: y + (y === maxYear ? 0.9 : 0.5), y: metalNowDisplay * ratio });
    }
    if (metalPts.length === 1) {
      metalPts.unshift({ x: minYear, y: metalPts[0].y });
    }
    datasets.push({
      label: isBynBsdm
        ? 'Скупка металла (bsdm.by)'
        : (isRubCbr ? 'Цена по металлу (ЦБ РФ)' : 'Цена по металлу'),
      type: 'line',
      data: metalPts,
      borderColor: '#d97706',
      borderWidth: 2,
      borderDash: [5, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.25,
      order: 3,
    });
  }

  chartInstance = new window.Chart(ctx, {
    type: 'scatter',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'nearest',
        intersect: false,
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1f2438',
          titleFont: { size: 12, weight: '600' },
          bodyFont: { size: 12 },
          padding: 10,
          callbacks: {
            title(items) {
              if (!items.length) return '';
              const raw = items[0].raw;
              if (raw && raw.record) return `Рекорд EU: ${raw.record.date} · ${raw.record.auctionHouse}`;
              if (raw && raw.sale) {
                const tag = raw.sale.market === 'cis' ? 'СНГ' : 'EU';
                return `[${tag}] ${raw.sale.date} · ${raw.sale.auction}`;
              }
              return `${Math.floor(raw.x)} г.`;
            },
            label(item) {
              const raw = item.raw;
              const formatted = formatMoney(raw.y, currency);
              if (raw && raw.record) {
                return `${formatted} (лот ${raw.record.lotNumber || '—'})`;
              }
              if (raw && raw.sale) {
                const gradeTxt = [raw.sale.grader, raw.sale.grade || raw.sale.condition].filter(Boolean).join(' ');
                return `${formatted}${gradeTxt ? ' · ' + gradeTxt : ''}`;
              }
              return `${item.dataset.label}: ${formatted}`;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: minYear,
          max: maxYear + 1,
          grid: { color: '#eef0f6' },
          ticks: {
            stepSize: maxYear - minYear > 8 ? 2 : 1,
            color: '#667085',
            callback: (val) => (Number.isInteger(val) ? String(val) : ''),
          },
        },
        y: {
          beginAtZero: false,
          grid: { color: '#eef0f6' },
          ticks: {
            color: '#667085',
            callback: (val) => formatMoney(val, currency),
          },
        },
      },
    },
  });
}
