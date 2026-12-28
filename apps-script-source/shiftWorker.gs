/**
 * shiftWorker.gs — Shift Worker agent: end-of-shift handover reports.
 *
 * Owns the ShiftReports collection. A shift report records, for one outlet and
 * business day: the cash counted at handover vs. the expected cash in hand, who
 * received it, and the kitchen "remaining" counts confirmed (or corrected) per
 * item. Expected values are always computed here on the server; the client only
 * sends what the staff counted.
 *
 * Events (routed by the Orchestrator):
 *   shift.report.requested  → ShiftWorker.getShiftReport   (read)
 *   shift.report.submitted  → ShiftWorker.submitShiftReport (write via Repo)
 *   cash.exchanged          → ShiftWorker.exchangeCash     (write via Repo)
 *   cash.exchange.history.requested → ShiftWorker.listCashExchanges (read)
 *
 * Expected cash = cash in the drawer for the current business day only
 * (ReportingWorker.cashInDrawer, from the Daily Cash warehouse). The main cash
 * columns are the outlet's main currency; other currencies are counted separately
 * and kept in the "Other Cash" column (JSON), added only where they are used.
 *
 * Depends on existing globals: requirePermission_, ReportingWorker
 * (reportingWorker.gs), getCookingProductsFromSheet / _buildCookingStockSummary
 * (kitchenCooking.js), getBusinessDateKey (businessDay.js),
 * buildIdempotencyCacheKey_ / getIdempotentResult_ (utils.js), Repo, apiOk/apiFail.
 */

var SHIFT_REPORT_HEADERS = [
  'Report ID', 'Submitted At', 'Business Date', 'Outlet', 'Submitted By', 'Handed To',
  'Expected Cash', 'Counted Cash', 'Cash Variance',
  'Kitchen Items', 'Kitchen Mismatches', 'Kitchen Details', 'Notes', 'Request ID'
];

/** [{ currency, expectedCash, countedCash, cashVariance }], one per other currency counted. */
var SHIFT_OTHER_CASH_HEADER = 'Other Cash';

var ShiftWorker = {

  PERMISSION: 'shiftReport',

  // Copilot: Record notes exchanged for another currency (Deposits ▸ Exchange cash):
  // the amount given and the amount received, exactly as counted. No rate is kept or
  // applied. Cash in hand of both currencies follows from this one row. Re-delivered
  // requests are saved once. Audited.
  exchangeCash: function (payload, ctx) {
    var session = requirePermission_(payload, 'deposits');
    var outlet = String(session.outlet || '').trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'EXCHANGE_NO_OUTLET');
    if (!extraCurrencies_().length) return apiFail('This outlet has only one currency.', 'EXCHANGE_INVALID');
    var requestId = String(payload.clientRequestId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(requestId)) return apiFail('A valid request ID is required.', 'EXCHANGE_INVALID');

    var paidCurrency, receivedCurrency;
    try {
      paidCurrency = storedCurrency_(payload.paidCurrency);
      receivedCurrency = storedCurrency_(payload.receivedCurrency);
    } catch (e) {
      return apiFail(e.message, 'EXCHANGE_INVALID');
    }
    if (paidCurrency === receivedCurrency) return apiFail('Choose two different currencies.', 'EXCHANGE_INVALID');
    var paid = roundMoney_(payload.paidAmount, paidCurrency);
    var received = roundMoney_(payload.receivedAmount, receivedCurrency);
    if (!(paid > 0 && isFinite(paid)) || !(received > 0 && isFinite(received))) {
      return apiFail('Enter the amount given and the amount received.', 'EXCHANGE_INVALID');
    }

    var main = outletCurrency_().code;
    var result = { paidCurrency: paidCurrency, paidAmount: paid, receivedCurrency: receivedCurrency, receivedAmount: received };
    var idemKey = buildIdempotencyCacheKey_('exchange_', requestId);
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      if (getIdempotentResult_(idemKey)) return apiOk(result, 'CASH_EXCHANGE_DUPLICATE');
      Repo.ensureTable('CASH_EXCHANGES', CASH_EXCHANGE_HEADERS);
      Repo.appendObjects('CASH_EXCHANGES', {
        'Timestamp': new Date(),
        'Paid Currency': paidCurrency || main,
        'Paid Amount': paid,
        'Received Currency': receivedCurrency || main,
        'Received Amount': received,
        'Note': String(payload.note || '').slice(0, 300),
        'Username': session.username || '',
        'Outlet': outlet,
        'Request ID': requestId
      });
      putIdempotentResult_(idemKey, result, 600);
    } finally {
      lock.releaseLock();
    }
    writeAuditLog_(session.username, 'CASH_EXCHANGE', requestId,
      (paidCurrency || main) + ' ' + paid + ' -> ' + (receivedCurrency || main) + ' ' + received, outlet);
    return apiOk(result, 'CASH_EXCHANGE_SAVED');
  },

  // Copilot: List this outlet's cash exchanges, newest first.
  listCashExchanges: function (payload, ctx) {
    var session = requirePermission_(payload, 'deposits');
    var outlet = String(session.outlet || '').trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'EXCHANGE_NO_OUTLET');
    var rows = cashExchanges_(outlet).map(function (x) {
      var row = Object.assign({}, x, { at: x.at.toISOString() });
      delete row.outlet;
      return row;
    }).reverse();
    return apiOk({ rows: rows }, 'CASH_EXCHANGES_OK');
  },

  // Copilot: Load everything the shift handover form needs for the caller's outlet:
  // expected cash in hand, today's kitchen remaining counts, the staff who can
  // receive the handover, and the reports already submitted today.
  getShiftReport: function (payload, ctx) {
    var session = requirePermission_(payload, this.PERMISSION);
    var outlet = String(session.outlet || '').trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'SHIFT_NO_OUTLET');
    var now = new Date();
    var businessDate = getBusinessDateKey(now);
    var cash = this._expectedCash_(outlet, now);

    return apiOk({
      outlet: outlet,
      businessDate: businessDate,
      asOf: now.toISOString(),
      expectedCash: cash.expected,
      expectedCashBreakdown: cash,
      otherCash: ReportingWorker.otherCashInDrawer(outlet, now, cash),
      kitchen: this._kitchenItems_(outlet, now),
      staff: this._staff_(outlet, session.username),
      todayReports: this._reportsFor_(outlet, businessDate)
    }, 'SHIFT_REPORT_OK');
  },

  // Copilot: Save one shift handover report through Repo. Recomputes expected cash
  // and kitchen remaining on the server, compares them with what staff counted,
  // and stores the variance. Re-delivered requests return the first result.
  submitShiftReport: function (payload, ctx) {
    var session = requirePermission_(payload, this.PERMISSION);
    var outlet = String(session.outlet || '').trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'SHIFT_NO_OUTLET');

    var requestId = String(payload.clientRequestId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(requestId)) return apiFail('A valid request ID is required.', 'SHIFT_BAD_REQUEST');
    var idemKey = buildIdempotencyCacheKey_('shift_', requestId);
    var previous = getIdempotentResult_(idemKey);
    if (previous) return apiOk(previous, 'SHIFT_REPORT_DUPLICATE');

    var counted = Number(payload.countedCash);
    if (payload.countedCash === '' || payload.countedCash == null || !isFinite(counted) || counted < 0) {
      return apiFail('Enter the cash you counted (0 or more).', 'SHIFT_BAD_CASH');
    }
    if (payload.cashConfirmed !== true) return apiFail('Confirm the cash handover.', 'SHIFT_CASH_NOT_CONFIRMED');

    var staff = this._staff_(outlet, session.username);
    var receiverId = String(payload.receiverId || '').trim();
    var receiver = staff.filter(function (p) { return p.id === receiverId; })[0];
    if (!receiver) return apiFail('Choose who receives the handover.', 'SHIFT_BAD_RECEIVER');

    var now = new Date();
    var businessDate = getBusinessDateKey(now);
    var cash = this._expectedCash_(outlet, now);
    var expected = cash.expected;
    var other = this._otherCash_(payload.otherCash, ReportingWorker.otherCashInDrawer(outlet, now, cash));
    if (other.error) return apiFail(other.error, 'SHIFT_BAD_CASH');

    // Every kitchen item must be either confirmed as correct or given a real count.
    var sent = {};
    (Array.isArray(payload.kitchen) ? payload.kitchen : []).forEach(function (k) {
      var code = String((k && k.productCode) || '').trim();
      if (code) sent[code] = k;
    });
    var details = [];
    var mismatches = 0;
    var missing = [];
    this._kitchenItems_(outlet, now).forEach(function (item) {
      var k = sent[item.productCode];
      var actual;
      if (k && k.confirmed === true) {
        actual = item.remaining;
      } else if (k && k.actual !== '' && k.actual != null && isFinite(Number(k.actual)) && Number(k.actual) >= 0) {
        actual = Number(k.actual);
      } else {
        missing.push(item.name);
        return;
      }
      var diff = Math.round((actual - item.remaining) * 1000) / 1000;
      if (diff !== 0) mismatches++;
      details.push({ productCode: item.productCode, name: item.name, system: item.remaining, actual: actual, diff: diff });
    });
    if (missing.length) {
      return apiFail('Confirm or count every kitchen item: ' + missing.join(', '), 'SHIFT_KITCHEN_INCOMPLETE');
    }

    var notes = String(payload.notes || '').slice(0, 500);
    var reportId = 'SHIFT-' + now.getTime();
    var variance = roundMoney_(counted - expected);

    Repo.ensureTable('SHIFT_REPORTS', SHIFT_REPORT_HEADERS);
    var record = {
      'Report ID': reportId,
      'Submitted At': now,
      'Business Date': businessDate,
      'Outlet': outlet,
      'Submitted By': session.username,
      'Handed To': receiver.name,
      'Expected Cash': expected,
      'Counted Cash': counted,
      'Cash Variance': variance,
      'Kitchen Items': details.length,
      'Kitchen Mismatches': mismatches,
      'Kitchen Details': JSON.stringify(details),
      'Notes': notes,
      'Request ID': requestId
    };
    if (other.rows.length) {
      Repo.ensureColumn('SHIFT_REPORTS', SHIFT_OTHER_CASH_HEADER);
      record[SHIFT_OTHER_CASH_HEADER] = JSON.stringify(other.rows);
    }
    Repo.appendObjects('SHIFT_REPORTS', record);

    var summary = {
      reportId: reportId,
      submittedAt: now.toISOString(),
      businessDate: businessDate,
      outlet: outlet,
      submittedBy: session.username,
      handedTo: receiver.name,
      expectedCash: expected,
      countedCash: counted,
      cashVariance: variance,
      otherCash: other.rows,
      kitchenItems: details.length,
      kitchenDetails: details,
      kitchenMismatches: details.filter(function (d) { return d.diff !== 0; }),
      notes: notes
    };
    try { CacheService.getScriptCache().put(idemKey, JSON.stringify(summary), 600); } catch (e) { /* best effort */ }
    return apiOk(summary, 'SHIFT_REPORT_SAVED');
  },

  /** Today's cash in the drawer for the outlet, with the figures it is made of. */
  _expectedCash_: function (outlet, now) {
    return ReportingWorker.cashInDrawer(outlet, now);
  },

  /**
   * Checks the counts of the other currencies: required when that cash moved today,
   * optional otherwise (blank = not counted). Expected amounts are the server's.
   * @return {{ rows: Array } | { error: string }}
   */
  _otherCash_: function (sent, expectedList) {
    var counts = {};
    (Array.isArray(sent) ? sent : []).forEach(function (c) {
      if (c && c.countedCash !== '' && c.countedCash != null) counts[String(c.currency || '').trim().toUpperCase()] = Number(c.countedCash);
    });
    var rows = [];
    for (var i = 0; i < expectedList.length; i++) {
      var code = expectedList[i].currency;
      var given = Object.prototype.hasOwnProperty.call(counts, code);
      if (!given && !expectedList[i].active) continue;
      if (!given || !isFinite(counts[code]) || counts[code] < 0) {
        return { error: 'Enter the ' + code + ' cash you counted (0 or more). Reload the app if there is no field for it.' };
      }
      rows.push({
        currency: code,
        expectedCash: expectedList[i].expected,
        countedCash: roundMoney_(counts[code], code),
        cashVariance: roundMoney_(counts[code] - expectedList[i].expected, code)
      });
      delete counts[code];
    }
    var unknown = Object.keys(counts)[0];
    return unknown !== undefined ? { error: 'This outlet does not accept ' + (unknown || 'that currency') + '.' } : { rows: rows };
  },

  /** Today's kitchen remaining per cooking product (same as Kitchen → Today). */
  _kitchenItems_: function (outlet, now) {
    var products = getCookingProductsFromSheet(outlet) || [];
    if (!products.length) return [];
    var items = _buildCookingStockSummary(outlet, now, { products: products }) || [];
    return items.map(function (i) {
      return {
        productCode: String(i.productCode || i.name || '').trim(),
        name: String(i.name || i.productCode || ''),
        leftoverFromYesterday: Number(i.leftoverFromYesterday) || 0,
        cookedToday: Number(i.cookedToday) || 0,
        soldToday: Number(i.soldToday) || 0,
        remaining: Number(i.remaining) || 0
      };
    }).filter(function (i) { return i.productCode; });
  },

  /** Active people of this outlet who can receive a handover (never the sender). */
  _staff_: function (outlet, username) {
    var key = canonicalOutletKey_(outlet);
    var self = String(username || '').trim().toLowerCase();
    var list = [];
    Repo.readRows('PEOPLE').forEach(function (row) {
      var id = String(ShiftWorker._field_(row, 'person_id') || '').trim();
      var name = String(ShiftWorker._field_(row, 'display_name') || id).trim();
      if (!id) return;
      if (String(ShiftWorker._field_(row, 'active') || 'Y').toUpperCase() === 'N') return;
      var personOutlet = String(ShiftWorker._field_(row, 'outlet') || '').trim();
      if (personOutlet && canonicalOutletKey_(personOutlet) !== key) return;
      if (id.toLowerCase() === self || name.toLowerCase() === self) return;
      list.push({ id: id, name: name });
    });
    list.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return list;
  },

  // Copilot: List saved shift reports for the caller's outlet between two business
  // dates (inclusive), newest first, with full details for the detail view.
  getShiftHistory: function (payload, ctx) {
    var session = requirePermission_(payload, this.PERMISSION);
    var outlet = String(session.outlet || '').trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'SHIFT_NO_OUTLET');
    var re = /^\d{4}-\d{2}-\d{2}$/;
    var start = String((payload && payload.startDate) || '');
    var end = String((payload && payload.endDate) || '');
    if (!re.test(start) || !re.test(end)) return apiFail('Choose a valid date range.', 'SHIFT_BAD_RANGE');
    if (start > end) { var tmp = start; start = end; end = tmp; }

    var key = canonicalOutletKey_(outlet);
    var tz = Session.getScriptTimeZone();
    var rows = Repo.readRows('SHIFT_REPORTS').filter(function (r) {
      var bd = ShiftWorker._dateKey_(r['Business Date'], tz);
      return bd >= start && bd <= end && canonicalOutletKey_(String(r['Outlet'] || '')) === key;
    }).map(function (r) {
      return ShiftWorker._report_(r, tz);
    }).reverse();
    return apiOk({ outlet: outlet, startDate: start, endDate: end, rows: rows }, 'SHIFT_HISTORY_OK');
  },

  /** Reports already submitted for this outlet and business day (newest first). */
  _reportsFor_: function (outlet, businessDate) {
    var key = canonicalOutletKey_(outlet);
    var tail = Repo.readRowsFromEnd('SHIFT_REPORTS', 0, 100);
    var tz = Session.getScriptTimeZone();
    return tail.rows.filter(function (r) {
      return ShiftWorker._dateKey_(r['Business Date'], tz) === businessDate &&
        canonicalOutletKey_(String(r['Outlet'] || '')) === key;
    }).map(function (r) {
      var full = ShiftWorker._report_(r, tz);
      full.kitchenMismatches = full.kitchenMismatches.length;
      delete full.kitchenDetails;
      return full;
    }).reverse();
  },

  /** Sheets turns "yyyy-MM-dd" into a Date cell; read it back in the script zone. */
  _dateKey_: function (value, tz) {
    return value instanceof Date ? Utilities.formatDate(value, tz, 'yyyy-MM-dd') : String(value || '').slice(0, 10);
  },

  /** One ShiftReports row as the client sees it, including parsed kitchen details. */
  _report_: function (r, tz) {
    var at = r['Submitted At'];
    var details = [];
    try { details = JSON.parse(String(r['Kitchen Details'] || '[]')) || []; } catch (e) { details = []; }
    var otherCash = [];
    try { otherCash = JSON.parse(String(r[SHIFT_OTHER_CASH_HEADER] || '[]')) || []; } catch (e2) { otherCash = []; }
    return {
      reportId: String(r['Report ID'] || ''),
      submittedAt: at instanceof Date ? at.toISOString() : String(at || ''),
      businessDate: this._dateKey_(r['Business Date'], tz),
      outlet: String(r['Outlet'] || ''),
      submittedBy: String(r['Submitted By'] || ''),
      handedTo: String(r['Handed To'] || ''),
      expectedCash: Number(r['Expected Cash']) || 0,
      countedCash: Number(r['Counted Cash']) || 0,
      cashVariance: Number(r['Cash Variance']) || 0,
      otherCash: otherCash,
      kitchenItems: Number(r['Kitchen Items']) || details.length,
      kitchenDetails: details,
      kitchenMismatches: details.filter(function (d) { return Number(d.diff) !== 0; }),
      notes: String(r['Notes'] || '')
    };
  },

  _field_: function (row, name) {
    if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
    var want = name.toLowerCase();
    for (var k in row) {
      if (Object.prototype.hasOwnProperty.call(row, k) && String(k).trim().toLowerCase() === want) return row[k];
    }
    return '';
  }
};
