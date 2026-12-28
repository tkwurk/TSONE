/**
 * splitPayments.js — How split and free orders count towards cash.
 *
 * A split order's lines are saved with payment "Split", and each line carries its
 * own share of every payment in the Orders column "Split Detail", for example
 * "Cash=40000; QRIS=60000". Reports read the line itself and never have to match
 * Deposits rows. Pure helpers: no sheet access here.
 */

var SPLIT_PAYMENT_LABEL = 'Split';
var SPLIT_DETAIL_HEADER = 'Split Detail';

/** Drops float noise (0.3 - 0.1 = 0.19999…) without rounding real amounts. */
function cleanAmount_(n) {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Shares the order's payments out over its lines, in order, so every line is
 * fully covered and the shares add up to the payments exactly.
 * @param {Array<{method: string, amount: number}>} splits
 * @param {number[]} lineTotals
 * @return {string[]} one "Method=amount; …" text per line ('' for a zero line)
 */
function splitDetailPerLine_(splits, lineTotals) {
  var legs = (splits || []).map(function (s) {
    var name = String(s.method || '').replace(/[=;]/g, ' ').trim();
    return { method: /^(cash|tunai)$/i.test(name) ? 'Cash' : name, left: Number(s.amount) || 0 };
  });
  var next = 0;
  return lineTotals.map(function (total) {
    var need = Number(total) || 0;
    var parts = [];
    while (need > 0 && next < legs.length) {
      var take = Math.min(need, legs[next].left);
      if (take > 0) parts.push(legs[next].method + '=' + take);
      need = cleanAmount_(need - take);
      legs[next].left = cleanAmount_(legs[next].left - take);
      if (legs[next].left <= 0) next++;
    }
    return parts.join('; ');
  });
}

/**
 * What one order line was paid with. Cash is the line total minus its non-cash
 * shares, so a later quantity/price edit changes the cash share (the recorded
 * online deposit stays as it was). Lines without split detail are one payment.
 * @return {Array<{method: string, amount: number}>}
 */
function orderPaymentLegs_(payment, detail, total) {
  var pay = String(payment == null ? '' : payment).trim();
  var amount = Number(total) || 0;
  var text = String(detail == null ? '' : detail).trim();
  if (pay.toLowerCase() !== SPLIT_PAYMENT_LABEL.toLowerCase() || !text) return [{ method: pay, amount: amount }];
  var legs = [];
  var nonCash = 0;
  text.split(';').forEach(function (part) {
    var at = part.lastIndexOf('=');
    var method = at > 0 ? part.slice(0, at).trim() : '';
    var value = Number(part.slice(at + 1)) || 0;
    if (!method || value <= 0 || /^(cash|tunai)$/i.test(method)) return;
    legs.push({ method: method, amount: value });
    nonCash = cleanAmount_(nonCash + value);
  });
  if (amount > nonCash) legs.unshift({ method: 'Cash', amount: cleanAmount_(amount - nonCash) });
  return legs;
}

/** Index of the "Split Detail" column in a header row, or -1. */
function splitDetailColIndex_(headers) {
  for (var i = 0; i < (headers || []).length; i++) {
    if (String(headers[i] == null ? '' : headers[i]).trim().toLowerCase() === SPLIT_DETAIL_HEADER.toLowerCase()) return i;
  }
  return -1;
}

/** Free orders are recorded at full price but bring in no money: their total in a by-method map. */
function freeSalesTotal_(salesByMethod) {
  return Object.keys(salesByMethod || {}).reduce(function (sum, method) {
    return /\b(free|gratis)\b/i.test(method) ? sum + (Number(salesByMethod[method]) || 0) : sum;
  }, 0);
}
