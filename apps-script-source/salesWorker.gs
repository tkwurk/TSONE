/**
 * salesWorker.gs — Sales / Checkout worker agent.
 *
 * Additive namespace that DELEGATES to the existing, unchanged order logic. It
 * does not replace saveOrderSecure/saveOrder, which remain the real
 * google.script.run entry points.
 *
 * Also: Sales Summary ▸ Lines — change a TODAY's Cash order to another payment
 * method (order.payment.changed → SalesWorker.changeOrderPayment).
 *
 * Depends on existing globals: saveOrderSecure (orders.js), apiOk/apiFail,
 * requirePermission_, loadPaymentMethodConfigMap_ / paymentMethodHasAutoDeposit_ /
 * canonicalPaymentMethodName_ / isCashLikePaymentMethodName_ /
 * isCheckoutOnlyPaymentMethodName_ (accounts.js), depositAccountForMethod_
 * (orders.js), getAppDateKey_ / parseSheetDate_ / outletRowMatchesUser_ (utils.js), Repo.
 */

// Copilot: Implement a Sales Worker agent for checkout and transactions.
// Validate the cart, persist the order, and handle auto-deposit. Delegate to the
// existing saveOrderSecure/saveOrder logic unchanged. On success, return the
// order number(s) and lines so the Orchestrator can trigger the Inventory Worker.
var SalesWorker = {

  /**
   * Persists a checkout. `payload` is the same params object the client already
   * sends to saveOrderSecure (order data + _authContext).
   * @return {Object} apiOk/apiFail envelope from the existing order logic.
   */
  handleCheckout: function (payload, ctx) {
    if (typeof saveOrderSecure !== 'function') {
      return apiFail('saveOrderSecure not available', 'SALES_DELEGATE_MISSING');
    }
    return saveOrderSecure(payload);
  },

  // Copilot: Change a Cash order from today to another payment method (Sales
  // Summary ▸ Lines). Whole order: every line with the same base order number
  // switches. Same permission as viewing Sales Summary, own outlet, today only
  // (app timezone), Cash orders only. Mirrors checkout: auto-deposit methods get
  // one Deposits row per line; the order's Discount expense moves to the new
  // method. Rows are re-checked under a short lock. Audited.
  changeOrderPayment: function (payload, ctx) {
    var session = requirePermission_(payload, 'salesSummary');
    var outlet = String(session.outlet || '').trim();
    var rowIndex = Number(payload.rowIndex);
    var orderNumber = String(payload.orderNumber == null ? '' : payload.orderNumber).trim();
    var wanted = String(payload.method == null ? '' : payload.method).trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'ORDER_PAYMENT_INVALID');
    if (!(rowIndex >= 2) || Math.floor(rowIndex) !== rowIndex || !orderNumber) return apiFail('Invalid order line.', 'ORDER_PAYMENT_INVALID');

    var cfg = loadPaymentMethodConfigMap_();
    var key = wanted.toLowerCase();
    if (!key || !cfg[key] || isCashLikePaymentMethodName_(key) || isCheckoutOnlyPaymentMethodName_(key) || key === 'free') {
      return apiFail('"' + wanted + '" is not an active payment method you can switch to.', 'ORDER_PAYMENT_INVALID');
    }
    var method = canonicalPaymentMethodName_(wanted, cfg);
    var base = orderNumber.replace(/-\d{3}$/, '');
    var today = getAppDateKey_(new Date());

    var result;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return apiFail('The sheet is busy. Please try again.', 'ORDER_PAYMENT_BUSY');
    try {
      var headers = Repo.readHeaders('ORDERS');
      var col = function (re) { for (var i = 0; i < headers.length; i++) if (re.test(headers[i])) return i; return -1; };
      var tsIdx = col(/^(timestamp|date)$/i);
      var numIdx = col(/order\s*number/i);
      var payIdx = col(/payment/i);
      var outletIdx = col(/^outlet$/i);
      var totalIdx = col(/^total$/i);
      if (tsIdx < 0 || numIdx < 0 || payIdx < 0) return apiFail('Orders sheet is missing Timestamp, Order Number or Payment.', 'ORDER_PAYMENT_FAILED');

      // An order's lines are appended together, so they sit next to the clicked row.
      var totalRows = Repo.readRowsFromEnd('ORDERS', 0, 1).totalRows;
      var first = Math.max(2, rowIndex - 60);
      var last = Math.min(totalRows + 1, rowIndex + 60);
      if (rowIndex > last) return apiFail('This order line has changed. Refresh and try again.', 'ORDER_PAYMENT_STALE');
      var lastCol = this._col_(headers.length - 1);
      var block = Repo.readRange('ORDERS', 'A' + first + ':' + lastCol + last);
      var cell = function (row, i) { return i >= 0 && row && i < row.length && row[i] != null ? String(row[i]).trim() : ''; };
      var clicked = block[rowIndex - first];
      if (!clicked || cell(clicked, numIdx) !== orderNumber) {
        return apiFail('This order line has changed. Refresh and try again.', 'ORDER_PAYMENT_STALE');
      }
      var lines = [];
      block.forEach(function (row, i) {
        var num = cell(row, numIdx);
        if (num !== base && num.indexOf(base + '-') !== 0) return;
        if (outletIdx >= 0 && !outletRowMatchesUser_(cell(row, outletIdx), outlet)) return;
        lines.push({ row: first + i, values: row, number: num });
      });
      if (outletIdx >= 0 && !outletRowMatchesUser_(cell(clicked, outletIdx), outlet)) {
        return apiFail('This order belongs to another outlet.', 'ORDER_PAYMENT_FORBIDDEN');
      }
      for (var l = 0; l < lines.length; l++) {
        var when = parseSheetDate_(lines[l].values[tsIdx]);
        if (!when || getAppDateKey_(when) !== today) {
          return apiFail('Only today\'s orders can be changed.', 'ORDER_PAYMENT_NOT_TODAY');
        }
        if (!isCashLikePaymentMethodName_(cell(lines[l].values, payIdx))) {
          return apiFail('Only Cash orders can be changed. This order is paid by ' + cell(lines[l].values, payIdx) + '.', 'ORDER_PAYMENT_NOT_CASH');
        }
      }

      var payCol = this._col_(payIdx);
      lines.forEach(function (ln) { Repo.updateRange('ORDERS', payCol + ln.row, [[method]]); });

      // Auto-deposit methods: one Deposits row per line, as checkout does.
      var deposits = 0;
      if (paymentMethodHasAutoDeposit_(method, cfg)) {
        var note = lines.map(function (ln) { return ln.number; }).join(', ');
        var account = depositAccountForMethod_(method, '', cfg);
        var rows = [];
        var currencies = [];
        var currencyCol = currencyColIndex_(headers);
        lines.forEach(function (ln) {
          var amount = Number(ln.values[totalIdx]) || 0;
          if (amount <= 0) return;
          rows.push([parseSheetDate_(ln.values[tsIdx]), amount, account, note, session.username || '', outlet, method]);
          currencies.push(rowCurrency_(ln.values, currencyCol));
          deposits += amount;
        });
        if (rows.length) Repo.appendRows('DEPOSITS', withCurrency_('DEPOSITS', rows, currencies));
      }

      // The order's Discount expense (note = order number) follows the payment method.
      var discountMoved = this._moveDiscount_(base, method);

      result = {
        orderNumber: base, method: method, lines: lines.length,
        currency: rowCurrency_(clicked, currencyColIndex_(headers)),
        total: lines.reduce(function (s, ln) { return s + (Number(ln.values[totalIdx]) || 0); }, 0),
        deposited: deposits, discountMoved: discountMoved
      };
    } finally {
      lock.releaseLock();
    }

    try { if (typeof invalidatePnLCache_ === 'function') invalidatePnLCache_(outlet); } catch (e) { /* best effort */ }
    if (typeof CashWarehouse !== 'undefined') CashWarehouse.markForRebuild(['ORDERS', 'DEPOSITS', 'EXPENSES']);
    try {
      writeAuditLog_(session.username, 'CHANGE_ORDER_PAYMENT', base, JSON.stringify({ from: 'Cash', to: method, lines: result.lines, total: result.total }), outlet);
    } catch (e) { /* audit is best effort */ }
    return apiOk(result, 'ORDER_PAYMENT_CHANGED');
  },

  /** Recent Discount expense whose note names the order, paid Cash → new method. */
  _moveDiscount_: function (base, method) {
    var recent = Repo.readRowsFromEnd('EXPENSES', 0, 500);
    var h = recent.headers;
    var find = function (re) { for (var i = 0; i < h.length; i++) if (re.test(h[i])) return h[i]; return null; };
    var accountH = find(/^account$/i), payH = find(/payment/i), noteH = find(/note/i);
    if (!accountH || !payH || !noteH) return false;
    var payIdx = h.indexOf(payH);
    var moved = false;
    recent.rows.forEach(function (r, i) {
      if (String(r[accountH] || '').trim().toLowerCase() !== 'discount') return;
      if (String(r[noteH] || '').indexOf(base) === -1) return;
      if (!isCashLikePaymentMethodName_(String(r[payH] || '').trim())) return;
      Repo.updateRange('EXPENSES', SalesWorker._col_(payIdx) + (recent.startRow + i), [[method]]);
      moved = true;
    });
    return moved;
  },

  _col_: function (index) {
    var letters = '';
    for (var n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
    return letters;
  }
};
