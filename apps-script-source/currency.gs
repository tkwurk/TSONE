/**
 * currency.gs — The outlet's main currency (Setup Worker's data).
 *
 * Chosen once in the new-outlet wizard and stored in the new spreadsheet's
 * OutletSettings tab (Key = MAIN_CURRENCY). It can NOT be changed afterwards: no
 * event writes it, because every saved amount is in this currency and changing
 * it would relabel all of them. An outlet without the tab or the key is an
 * outlet from before this setting: rupiah.
 *
 * Event: outlet.settings.requested → SetupWorker.getOutletSettings (read).
 */

var OUTLET_SETTINGS_HEADERS = ['Key', 'Value'];
var MAIN_CURRENCY_KEY = 'MAIN_CURRENCY';
var DEFAULT_CURRENCY = 'IDR';

/** Supported currencies → decimals used for amounts. Keep the codes in step with src/lib/currency.ts. */
var CURRENCY_DECIMALS = {
  IDR: 0, USD: 2, SGD: 2, MYR: 2, THB: 2, PHP: 2, VND: 0, AUD: 2, EUR: 2, GBP: 2,
  JPY: 0, KRW: 0, CNY: 2, HKD: 2, TWD: 2, INR: 2, PKR: 0, SAR: 2, AED: 2
};

var outletCurrencyMemo_ = null;

/** Known currency code in upper case, or '' when it is not supported. */
function normalizeCurrencyCode_(value) {
  var code = String(value == null ? '' : value).trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(CURRENCY_DECIMALS, code) ? code : '';
}

/**
 * This outlet's main currency. A value that is present but unknown (a hand edit
 * in the Sheet) is an error: guessing would record amounts in the wrong currency.
 * `defined` is false while the outlet has no setting and falls back to rupiah; that
 * answer is never cached, so a currency added before the first sale applies at once.
 * @return {{ code: string, decimals: number, defined: boolean }}
 */
function outletCurrency_() {
  if (outletCurrencyMemo_) return outletCurrencyMemo_;
  var cache = null;
  var code = '';
  var defined = true;
  try {
    cache = CacheService.getScriptCache();
    code = normalizeCurrencyCode_(cache.get('outlet_main_currency'));
  } catch (e) { cache = null; }
  if (!code) {
    var row = Repo.readRows('OUTLET_SETTINGS').filter(function (r) {
      return String(r['Key'] || '').trim().toUpperCase() === MAIN_CURRENCY_KEY;
    })[0];
    var stored = row ? String(row['Value'] == null ? '' : row['Value']).trim() : '';
    defined = !!stored;
    code = stored ? normalizeCurrencyCode_(stored) : DEFAULT_CURRENCY;
    if (!code) throw new Error('OutletSettings has an unknown main currency "' + stored + '".');
    try { if (cache && defined) cache.put('outlet_main_currency', code, 21600); } catch (e2) { /* cache is best effort */ }
  }
  outletCurrencyMemo_ = { code: code, decimals: CURRENCY_DECIMALS[code], defined: defined };
  return outletCurrencyMemo_;
}

/** Rounds an amount to the main currency's decimals (whole rupiah, cents, …). */
function roundMoney_(amount) {
  var n = Number(amount) || 0;
  var f = Math.pow(10, outletCurrency_().decimals);
  return f === 1 ? Math.round(n) : Math.round(Number((n * f).toPrecision(15))) / f;
}

/**
 * qty × price of one line. Rounded only for currencies with decimals, so saved
 * cents match what the customer pays; rupiah lines stay exactly as before.
 */
function moneyLineTotal_(qty, price) {
  var total = (Number(qty) || 0) * (Number(price) || 0);
  return outletCurrency_().decimals > 0 ? roundMoney_(total) : total;
}
