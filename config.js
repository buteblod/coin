// Настройки каталога золотых монет
// Чтобы обновлять цены автоматически из ваших Google Таблиц:
// 1. Опубликуйте нужный лист в интернет (Файл -> Поделиться -> Опубликовать в интернете -> формат CSV).
// 2. Вставьте полученные ссылки в euSheetCsvUrl (Европа / Coinstrail) и cisSheetCsvUrl (СНГ / Мешок).
export const CONFIG = {
  euSheetCsvUrl: '',
  cisSheetCsvUrl: '',
  defaultCurrency: 'USD',
  defaultBuyerPremiumPct: 15,
  defaultCisCommissionPct: 0,
  ratesCacheTtlMs: 30 * 60 * 1000, // 30 минут
  // Резервные курсы на случай отсутствия интернета или блокировки API
  fallbackRates: {
    XAU_USD: 3050,
    USD: 1,
    RUB: 85.0,
    EUR: 0.92,
    BYN: 3.15,
  },
  currencyMeta: {
    USD: { symbol: '$', label: 'USD', position: 'prefix', decimals: 0 },
    RUB: { symbol: '₽', label: 'RUB', position: 'suffix', decimals: 0 },
    EUR: { symbol: '€', label: 'EUR', position: 'suffix', decimals: 0 },
    BYN: { symbol: 'BYN', label: 'BYN', position: 'suffix', decimals: 0 },
  },
};
