/**
 * depositCheck.js — Read-only check: do the automatic deposits match the orders?
 *
 * Run checkOrderDeposits from the Apps Script editor of an outlet and read the log.
 * It lists every order whose recorded deposits differ from what its lines should
 * have deposited (e.g. after the order-edit bug of 3–27 Dec 2026). Writes nothing.
 */

/** Per-line deposits, and the edit bug, both date from this day. */
var DEPOSIT_CHECK_FROM = '2026-12-03';

/**
 * Pure. Compares orders with the deposits that name them in their note.
 * @param {Array<{row, date, number, payment, detail, total}>} orders
 * @param {Array<{row, date, amount, note}>} deposits
 * @param {function(string): boolean} autoDeposits does this method record deposits?
 * @return {{ checked: number, oldSplits: number, issues: Array<{type, order, date, payment, expected, deposited, difference, depositRows}> }}
 *   type: 'too high' | 'too low' | 'no deposit' | 'order deleted'
 */
function findDepositMismatches_(orders, deposits, autoDeposits) {
  var baseOf = function (n) { return String(n || '').trim().replace(/-\d{3}$/, ''); };
  var byOrder = {};
  orders.forEach(function (o) {
    var base = baseOf(o.number);
    if (!base) return;
    var x = byOrder[base] || (byOrder[base] = { date: o.date, payments: {}, expected: 0, total: 0, deposited: 0, rows: [], cashOnly: true });
    x.total += Number(o.total) || 0;
    x.payments[String(o.payment || '')] = true;
    if (!/^(cash|tunai)$/i.test(String(o.payment || '').trim())) x.cashOnly = false;
    orderPaymentLegs_(o.payment, o.detail, o.total).forEach(function (leg) {
      if (autoDeposits(leg.method)) x.expected += leg.amount;
    });
  });

  var orphans = {};
  deposits.forEach(function (d) {
    var first = String(d.note || '').split(',')[0].trim();
    if (!/^(ORD-)?\d{6,8}-\d{4,6}(-\d{3}){1,2}$/i.test(first)) return; // typed in by hand
    var base = baseOf(first);
    var x = byOrder[base] || orphans[base] || (orphans[base] = { date: d.date, payments: {}, expected: 0, deposited: 0, rows: [] });
    x.deposited += Number(d.amount) || 0;
    x.rows.push(d.row);
  });

  var result = { checked: Object.keys(byOrder).length, oldSplits: 0, issues: [] };
  var report = function (base, x, type) {
    result.issues.push({
      type: type, order: base, date: x.date, payment: Object.keys(x.payments).join(' + '),
      expected: x.expected, deposited: x.deposited, difference: x.deposited - x.expected, depositRows: x.rows
    });
  };
  Object.keys(byOrder).forEach(function (base) {
    var x = byOrder[base];
    if (Math.abs(x.deposited - x.expected) < 0.5) return;
    // Split orders were saved as Cash before "Split Detail": a deposit up to the total is normal.
    if (x.cashOnly && x.deposited <= x.total) { result.oldSplits++; return; }
    report(base, x, !x.rows.length ? 'no deposit' : x.deposited > x.expected ? 'too high' : 'too low');
  });
  Object.keys(orphans).forEach(function (base) { report(base, orphans[base], 'order deleted'); });
  result.issues.sort(function (a, b) { return a.date - b.date || a.order.localeCompare(b.order); });
  return result;
}

/** Run from the Apps Script editor. Read-only: logs the orders whose deposits need checking. */
function checkOrderDeposits() {
  var from = Utilities.parseDate(DEPOSIT_CHECK_FROM + ' 00:00:00', getAppTimeZone_(), 'yyyy-MM-dd HH:mm:ss');
  var read = function (collection, map) {
    var table = Repo.readTable(collection);
    var name = function (re) { return table.headers.filter(function (h) { return re.test(h); })[0]; };
    var pick = map(name);
    var out = [];
    table.rows.forEach(function (r, i) {
      var date = parseSheetDate_(r[pick.date]);
      if (!date || date < from) return;
      var item = { row: i + 2 };
      Object.keys(pick).forEach(function (k) { item[k] = pick[k] ? r[pick[k]] : ''; });
      item.date = date;
      out.push(item);
    });
    return out;
  };
  var orders = read('ORDERS', function (name) {
    return { date: name(/timestamp|date/i), number: name(/order\s*number/i), payment: name(/payment/i), total: name(/^total$/i), detail: name(/^split detail$/i) };
  });
  var deposits = read('DEPOSITS', function (name) {
    return { date: name(/timestamp|date/i), amount: name(/amount/i), note: name(/note/i) };
  });
  var config = loadPaymentMethodConfigMap_();
  var result = findDepositMismatches_(orders, deposits, function (m) { return paymentMethodHasAutoDeposit_(m, config); });

  var net = result.issues.reduce(function (s, i) { return s + i.difference; }, 0);
  var lines = ['DEPOSIT CHECK: ' + getGlobalSpreadsheet().getName() + ' since ' + DEPOSIT_CHECK_FROM,
    result.checked + ' orders checked, ' + result.issues.length + ' to look at, deposits off by ' + net + ' in total',
    result.oldSplits + ' older split orders (saved as Cash) skipped', ''];
  result.issues.forEach(function (i) {
    lines.push([getAppDateKey_(i.date), i.order, i.type.toUpperCase(), i.payment || '-', 'should be ' + i.expected,
      'deposited ' + i.deposited, 'difference ' + (i.difference > 0 ? '+' : '') + i.difference,
      'Deposits rows: ' + (i.depositRows.join(', ') || '-')].join(' | '));
  });
  // The log cuts long messages, so print in parts.
  for (var l = 0; l < lines.length; l += 40) console.log(lines.slice(l, l + 40).join('\n'));
  return result;
}
