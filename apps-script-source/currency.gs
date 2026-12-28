/**
 * currency.gs — The outlet's main currency (Setup Worker's data).
 *
 * Chosen once in the new-outlet wizard and stored in the new spreadsheet's
 * OutletSettings tab (Key = MAIN_CURRENCY). It can NOT be changed afterwards: no
 * event writes it, because every saved amount is in this currency and changing
 * it would relabel all of them. An outlet without the tab or the key is an
 * outlet from before this setting: rupiah.
 *
 * Extra currencies (Key = EXTRA_CURRENCIES, e.g. "USD, SGD") CAN be changed by an
 * admin. A product may be priced in one of them (Products column CURRENCY). Money
 * rows carry a Currency column; blank everywhere means the main currency. There is
 * no exchange rate: amounts in different currencies are never added together.
 *
 * Events: outlet.settings.requested  → SetupWorker.getOutletSettings (read)
 *         outlet.currencies.changed → SetupWorker.saveExtraCurrencies (admin)
 */

var OUTLET_SETTINGS_HEADERS = ['Key', 'Value'];
var MAIN_CURRENCY_KEY = 'MAIN_CURRENCY';
var DEFAULT_CURRENCY = 'IDR';
var EXTRA_CURRENCIES_KEY = 'EXTRA_CURRENCIES';
var CURRENCY_HEADER = 'Currency';

/**
 * Are extra currencies available? On since every cash count, report and email keeps
 * currencies apart. An outlet that lists none (Admin ▸ Currencies) works as before.
 */
var EXTRA_CURRENCIES_READY = true;

/** OutletSettings row (Value = yes) that switches them on early at ONE outlet, for test sales only. */
var EXTRA_CURRENCIES_TEST_KEY = 'EXTRA_CURRENCIES_TEST';

/** Are extra currencies switched on at this outlet? */
function extraCurrenciesOn_() {
  if (EXTRA_CURRENCIES_READY) return true;
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get('outlet_extra_currencies_on');
    if (hit !== null) return hit === 'yes';
  } catch (e) { /* read the sheet */ }
  var on = Repo.readRows('OUTLET_SETTINGS').some(function (r) {
    return String(r['Key'] || '').trim().toUpperCase() === EXTRA_CURRENCIES_TEST_KEY &&
      String(r['Value'] || '').trim().toLowerCase() === 'yes';
  });
  try { if (cache) cache.put('outlet_extra_currencies_on', on ? 'yes' : 'no', 60); } catch (e2) { /* best effort */ }
  return on;
}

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

/** Decimals of a currency code; blank = the main currency. */
function currencyDecimals_(code) {
  return code ? CURRENCY_DECIMALS[code] : outletCurrency_().decimals;
}

/** Rounds an amount to its currency's decimals (whole rupiah, cents, …). Blank code = main currency. */
function roundMoney_(amount, code) {
  var n = Number(amount) || 0;
  var f = Math.pow(10, currencyDecimals_(code));
  return f === 1 ? Math.round(n) : Math.round(Number((n * f).toPrecision(15))) / f;
}

/**
 * A finished report without float noise (0.1 + 0.2): rounds every number in it.
 * Unchanged for currencies without decimals. Only for objects holding amounts and counts.
 */
function roundAmounts_(value, code) {
  if (currencyDecimals_(code) === 0) return value;
  if (typeof value === 'number') return roundMoney_(value, code);
  if (Array.isArray(value)) return value.map(function (v) { return roundAmounts_(v, code); });
  if (!value || typeof value !== 'object') return value;
  var out = {};
  Object.keys(value).forEach(function (k) { out[k] = roundAmounts_(value[k], code); });
  return out;
}

/**
 * Sheet data ([headers, ...rows]) split by currency: { '': [headers, ...], USD: [headers, ...] }.
 * '' (the main currency) is always present.
 */
function splitByCurrency_(data) {
  var col = currencyColIndex_(data[0]);
  if (col < 0) return { '': data };
  var out = { '': [data[0]] };
  data.slice(1).forEach(function (row) {
    var code = rowCurrency_(row, col);
    (out[code] || (out[code] = [data[0]])).push(row);
  });
  return out;
}

/**
 * qty × price of one line. Rounded only for currencies with decimals, so saved
 * cents match what the customer pays; rupiah lines stay exactly as before.
 */
function moneyLineTotal_(qty, price, code) {
  var total = (Number(qty) || 0) * (Number(price) || 0);
  return currencyDecimals_(code) > 0 ? roundMoney_(total, code) : total;
}

/** Codes of the extra currencies this outlet accepts; [] while the feature is off. */
function extraCurrencies_() {
  if (!extraCurrenciesOn_()) return [];
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get('outlet_extra_currencies');
    if (hit !== null) return JSON.parse(hit);
  } catch (e) { /* read the sheet */ }
  var row = Repo.readRows('OUTLET_SETTINGS').filter(function (r) {
    return String(r['Key'] || '').trim().toUpperCase() === EXTRA_CURRENCIES_KEY;
  })[0];
  var main = outletCurrency_().code;
  var codes = [];
  String((row && row['Value']) || '').split(',').forEach(function (v) {
    var code = normalizeCurrencyCode_(v);
    if (code && code !== main && codes.indexOf(code) < 0) codes.push(code);
  });
  try { if (cache) cache.put('outlet_extra_currencies', JSON.stringify(codes), 300); } catch (e2) { /* best effort */ }
  return codes;
}

/**
 * How a currency is stored: '' for the main currency (or blank), else its code.
 * Throws when the outlet does not accept it.
 */
function storedCurrency_(value, what) {
  var raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  var code = normalizeCurrencyCode_(raw);
  if (code && code === outletCurrency_().code) return '';
  if (!code || extraCurrencies_().indexOf(code) < 0) {
    throw new Error((what ? '"' + what + '" is priced in ' : '') + (code || raw) + (what ? ', which' : ':') + ' this outlet does not accept' + (what ? '.' : ' that currency.'));
  }
  return code;
}

/**
 * Active Sell products that are not in the main currency, by code ("C:…") and by
 * name ("N:…", for app versions that do not send the code): { key: currency }.
 */
function productCurrencies_(fresh) {
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = fresh ? null : cache.get('product_currencies');
    if (hit !== null) return JSON.parse(hit);
  } catch (e) { /* read the sheet */ }
  var main = outletCurrency_().code;
  var map = {};
  Repo.readRows('PRODUCTS').forEach(function (p) {
    var get = function (key) {
      var k = Object.keys(p).filter(function (h) { return h.replace(/\s+/g, '').toUpperCase() === key; })[0];
      return k ? String(p[k] == null ? '' : p[k]).trim() : '';
    };
    if (get('TYPE').toUpperCase() === 'BUY' || !isProductActive_(get('ACTIVE'))) return;
    var code = get('CURRENCY').toUpperCase();
    if (!code || code === main) return;
    if (get('PRODUCTCODE')) map['C:' + get('PRODUCTCODE').toUpperCase()] = code;
    map['N:' + get('NAME').toUpperCase()] = code;
  });
  try { if (cache) cache.put('product_currencies', JSON.stringify(map), 300); } catch (e2) { /* best effort */ }
  return map;
}

function clearProductCurrencies_() {
  try { CacheService.getScriptCache().remove('product_currencies'); } catch (e) { /* expires by itself */ }
}

/**
 * The one currency of an order, decided from the Products sheet. The client sends
 * what it displayed; a difference means its menu is out of date, so the sale is
 * refused rather than recorded in a currency the customer did not see.
 * @return {string} '' for the main currency, else the code
 */
function resolveOrderCurrency_(items) {
  var main = outletCurrency_().code;
  var shown = items.map(function (item) {
    var code = String(item.currency == null ? '' : item.currency).trim().toUpperCase();
    return code === main ? '' : code;
  });
  if (extraCurrencies_().length) { // One-currency outlets never check Products here.
    var outdated = function (map) {
      return items.filter(function (item, i) {
        if (item.isCustom) return false; // Typed by the cashier, not in Products.
        var key = item.catalogCode ? 'C:' + item.catalogCode : 'N:' + (item.name || '');
        return (map[key.trim().toUpperCase()] || '') !== shown[i];
      })[0];
    };
    if (outdated(productCurrencies_(false))) {
      var bad = outdated(productCurrencies_(true));
      if (bad) throw new Error('The currency of "' + bad.name + '" is not up to date on this device. Reload the menu, then add it to the order again.');
    }
  }
  var codes = items.map(function (item, i) { return storedCurrency_(shown[i], item.name); });
  if (codes.some(function (c) { return c !== codes[0]; })) {
    throw new Error('An order can only have one currency. Pay for each currency separately.');
  }
  return codes[0] || '';
}

/**
 * Adds the Currency column to rows about to be appended. Rows in the main currency
 * are left as they are, so outlets with one currency never get the column.
 * @param {string|string[]} codes one stored currency, or one per row
 */
function withCurrency_(collection, rows, codes) {
  var at = function (i) { return (Array.isArray(codes) ? codes[i] : codes) || ''; };
  if (!rows.some(function (r, i) { return at(i); })) return rows;
  var col = Repo.ensureColumn(collection, CURRENCY_HEADER);
  var width = Math.max.apply(null, rows.map(function (r) { return r.length; }).concat(col + 1));
  return rows.map(function (r, i) {
    var row = r.slice();
    while (row.length < width) row.push('');
    row[col] = at(i);
    return row;
  });
}

/** One row per exchange of notes: the outlet gave Paid Amount and got Received Amount. Written by ShiftWorker. */
var CASH_EXCHANGE_HEADERS = ['Timestamp', 'Paid Currency', 'Paid Amount', 'Received Currency', 'Received Amount', 'Note', 'Username', 'Outlet', 'Request ID'];

/** This outlet's cash exchanges, oldest first; currencies as stored ('' = main). [] while extra currencies are off. */
function cashExchanges_(outlet) {
  if (!extraCurrenciesOn_()) return [];
  return Repo.readRows('CASH_EXCHANGES').map(function (r) {
    return {
      at: r['Timestamp'] instanceof Date ? r['Timestamp'] : new Date(r['Timestamp']),
      paidCurrency: rowCurrency_([r['Paid Currency']], 0),
      paidAmount: Number(r['Paid Amount']) || 0,
      receivedCurrency: rowCurrency_([r['Received Currency']], 0),
      receivedAmount: Number(r['Received Amount']) || 0,
      note: String(r['Note'] || ''),
      user: String(r['Username'] || ''),
      outlet: String(r['Outlet'] || '')
    };
  }).filter(function (x) { return !isNaN(x.at.getTime()) && (!outlet || x.outlet === outlet); });
}

/** The same as cash movements: [{ at, currency, amount }], amount below 0 when the cash left the drawer. */
function cashExchangeMoves_(outlet) {
  var moves = [];
  cashExchanges_(outlet).forEach(function (x) {
    moves.push({ at: x.at, currency: x.paidCurrency, amount: -x.paidAmount });
    moves.push({ at: x.at, currency: x.receivedCurrency, amount: x.receivedAmount });
  });
  return moves;
}

/** Index of the Currency column in a header row, or -1. */
function currencyColIndex_(headers) {
  for (var i = 0; i < (headers || []).length; i++) {
    if (String(headers[i] == null ? '' : headers[i]).trim().toLowerCase() === 'currency') return i;
  }
  return -1;
}

/** A row's stored currency ('' = main), given currencyColIndex_. */
function rowCurrency_(row, col) {
  var code = col >= 0 ? normalizeCurrencyCode_(row[col]) : '';
  return code === outletCurrency_().code ? '' : code;
}
