/**
 * inventoryWorker.gs — Inventory / Stock worker agent.
 *
 * Additive namespace that DELEGATES to the existing stock-ledger and purchase
 * logic. Nothing is rewritten; existing entry points are untouched.
 *
 * Also owns the outlet's supplier list (Suppliers tab): Admin ▸ Suppliers adds
 * and edits suppliers with contact details; active ones feed the product form.
 *   supplier.list.requested → InventoryWorker.listSuppliers (admin)
 *   supplier.saved          → InventoryWorker.saveSupplier  (admin, write via Repo)
 *
 * Purchase history ▸ change a purchase line's account (e.g. Expense → Investment):
 *   purchase.account.changed → InventoryWorker.changePurchaseAccount
 *
 * Depends on existing globals: getStockTotalsForOutlet_ (stockHistory.js),
 * recordPurchaseSecure (purchases.js), isProductActive_ (products.js), Repo
 * (repo.gs), apiOk/apiFail.
 */

// Copilot: Implement an Inventory Worker agent for stock updates and restocking.
// After a checkout, apply consumption to the stock ledger; for purchases, apply
// restock. Delegate to the stock-history advance functions and
// recordPurchaseSecure unchanged. Return the applied result so the Orchestrator
// can trigger the Reporting Worker.
var InventoryWorker = {

  /**
   * Refreshes/advances the stock ledger for the context outlet after a sale.
   * Delegates to the existing stock-history maintenance.
   * @return {Object} apiOk with a stock-totals snapshot summary.
   */
  updateStock: function (payload, ctx) {
    var outlet = (ctx && ctx.outlet) || (payload && payload.outlet) || '';
    if (!outlet) return apiFail('No outlet in context', 'INVENTORY_NO_OUTLET');
    if (typeof getStockTotalsForOutlet_ !== 'function') {
      return apiFail('getStockTotalsForOutlet_ not available', 'INVENTORY_DELEGATE_MISSING');
    }
    var totals = getStockTotalsForOutlet_(outlet, {}) || {};
    var codes = totals && typeof totals === 'object' ? Object.keys(totals).length : 0;
    return apiOk({ outlet: outlet, itemCount: codes }, 'STOCK_UPDATED');
  },

  /**
   * Builds the Stock report from the Repo-backed ledger for the authenticated outlet.
   */
  getStockReport: function (payload, ctx) {
    var session = requirePermission_(payload, 'stockReport');
    var outlet = String(session.outlet || '').trim();
    var requestedOutlet = String((payload && payload.outlet) || '').trim();
    if (!outlet) return apiFail('No outlet is assigned to this account.', 'STOCK_NO_OUTLET');
    if (requestedOutlet && canonicalOutletKey_(requestedOutlet) !== canonicalOutletKey_(outlet)) {
      return apiFail('Requested outlet is not authorized.', 'STOCK_OUTLET_FORBIDDEN');
    }

    var totals = getStockTotalsForOutlet_(outlet, { requireCompleteHistory: true }) || {};
    if (totals.historyIncomplete) {
      return apiFail(
        'Stock history is not current yet. The scheduled stock-history job must complete before this report is available.',
        'STOCK_HISTORY_NOT_READY'
      );
    }

    var nameByCode = {};
    Repo.readRows('PRODUCTS').forEach(function (row) {
      var code = InventoryWorker._fieldCI_(row, 'Product Code') || InventoryWorker._fieldCI_(row, 'Code');
      if (!code) return;
      var key = normalizeProductCodeKey_(code);
      nameByCode[key] = {
        name: InventoryWorker._fieldCI_(row, 'Name', 'Product Name') || key,
        unit: InventoryWorker._fieldCI_(row, 'Buy Unit', 'BuyUnit', 'Unit') || '',
        category: InventoryWorker._fieldCI_(row, 'Category') || ''
      };
    });

    var purchased = totals.purchased || {};
    var consumed = totals.consumed || {};
    var sold = totals.sold || {};
    var codes = {};
    [purchased, consumed, sold].forEach(function (map) {
      Object.keys(map).forEach(function (code) { codes[code] = true; });
    });
    var items = Object.keys(codes).map(function (code) {
      var meta = nameByCode[normalizeProductCodeKey_(code)] || {};
      var p = Number(purchased[code]) || 0;
      var c = Number(consumed[code]) || 0;
      var s = Number(sold[code]) || 0;
      return {
        productCode: code,
        name: meta.name || code,
        unit: meta.unit || '',
        category: meta.category || '',
        purchased: p,
        consumed: c,
        sold: s,
        remaining: Math.round((p - c - s) * 1000) / 1000
      };
    });
    items.sort(function (a, b) { return a.remaining - b.remaining; });

    return apiOk({
      outlet: outlet,
      items: items,
      stockSource: totals.stockSource || '',
      historyAsOfDate: totals.historyAsOfDate || '',
      todayDate: totals.todayDate || '',
      historyIncomplete: false
    }, 'STOCK_OK');
  },

  // Copilot: Build the daily closing form from today's orders for the authenticated outlet.
  getDailyClosing: function (payload, ctx) {
    var session = requirePermission_(payload, 'inventoryConsumption');
    if (!String(session.outlet || '').trim()) throw new Error('Outlet is required for daily closing.');
    var result = getDailyClosingBundle(session.deviceId, session.username, { session: session, repoOnly: true });
    if (!result.success) return apiFail(result.error || 'Daily closing is unavailable.', 'DAILY_CLOSING_FAILED');
    return apiOk(result, 'DAILY_CLOSING_OK');
  },

  // Copilot: Record validated consumption for the authenticated outlet through Repo.
  recordConsumption: function (payload, ctx) {
    var session = requirePermission_(payload, 'inventoryConsumption');
    var outlet = String(session.outlet || '').trim();
    if (!outlet) throw new Error('Outlet is required for recording consumption.');
    if (!Array.isArray(payload.items) || !payload.items.length) throw new Error('At least one consumption item is required.');
    var requestId = String(payload.clientRequestId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(requestId)) throw new Error('A valid consumption request ID is required.');
    var products = {};
    getBuyTypeProducts().forEach(function (product) {
      products[normalizeProductCodeKey_(product.productCode)] = product.productCode;
    });
    var seen = {};
    var entries = payload.items.map(function (item) {
      var key = normalizeProductCodeKey_(item && item.productCode);
      var quantity = item && item.quantity;
      if (!key || !products[key] || seen[key]) throw new Error('Invalid or duplicate consumption product: ' + key);
      if (typeof quantity !== 'number' || !isFinite(quantity) || quantity <= 0) {
        throw new Error('Consumption quantity must be a positive number.');
      }
      seen[key] = true;
      return { code: products[key], quantity: quantity };
    });
    var cacheKey = buildIdempotencyCacheKey_('inv_consume_' + session.username + '_' + session.deviceId + '_', requestId);
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var cache = CacheService.getScriptCache();
      var cached = cache.get(cacheKey);
      if (cached) return apiOk(JSON.parse(cached), 'CONSUMPTION_RECORDED');
      var headers = ['Timestamp', 'Product Code', 'Quantity Consumed', 'Outlet', 'Username'];
      Repo.ensureTable('INVENTORY_CONSUMPTION', headers);
      var now = formatTimestampForSheet(new Date());
      Repo.appendObjects('INVENTORY_CONSUMPTION', entries.map(function (entry) {
        return {
          'Timestamp': now, 'Product Code': entry.code, 'Quantity Consumed': entry.quantity,
          'Outlet': outlet, 'Username': session.username
        };
      }));
      var response = { message: 'Inventory consumption recorded successfully', count: entries.length };
      cache.put(cacheKey, JSON.stringify(response), 600);
      return apiOk(response, 'CONSUMPTION_RECORDED');
    } finally {
      lock.releaseLock();
    }
  },

  // Copilot: Expose stock-history trigger status to authorized administrators.
  getStockHistoryJobStatus: function (payload, ctx) {
    requirePermission_(payload, 'adminOrders');
    if (typeof getNightlyStockHistoryTriggerInfo !== 'function') {
      return apiFail('Stock history trigger status is unavailable.', 'STOCK_HISTORY_STATUS_UNAVAILABLE');
    }
    return apiOk(getNightlyStockHistoryTriggerInfo(), 'STOCK_HISTORY_JOB_STATUS');
  },

  // Copilot: Schedule the stock-history batch job in the Apps Script timezone.
  scheduleStockHistoryJob: function (payload, ctx) {
    requirePermission_(payload, 'adminOrders');
    var rawHour = payload && payload.hour;
    var hour = Number(rawHour);
    if (rawHour === undefined || rawHour === null || String(rawHour).trim() === '' ||
        !isFinite(hour) || Math.floor(hour) !== hour || hour < 0 || hour > 23) {
      return apiFail('Schedule hour must be an integer from 0 to 23.', 'STOCK_HISTORY_INVALID_HOUR');
    }
    if (typeof scheduleNightlyStockHistoryTrigger !== 'function') {
      return apiFail('Stock history trigger scheduling is unavailable.', 'STOCK_HISTORY_SCHEDULE_UNAVAILABLE');
    }
    return apiOk(scheduleNightlyStockHistoryTrigger(hour), 'STOCK_HISTORY_JOB_SCHEDULED');
  },

  // Copilot: Run the stock-history batch now through yesterday (does not change the daily trigger).
  runStockHistoryJob: function (payload, ctx) {
    requirePermission_(payload, 'adminOrders');
    if (typeof runNightlyStockHistoryJob !== 'function') {
      return apiFail('Stock history run is unavailable.', 'STOCK_HISTORY_RUN_UNAVAILABLE');
    }
    var force = !!(payload && payload.force);
    var outlet = payload && payload.outlet ? String(payload.outlet).trim() : '';
    var businessDate = payload && payload.businessDate ? String(payload.businessDate).trim() : '';
    if (businessDate && !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      return apiFail('businessDate must be YYYY-MM-DD.', 'STOCK_HISTORY_INVALID_DATE');
    }
    try {
      var result = runNightlyStockHistoryJob(businessDate || undefined, {
        force: force,
        outlet: outlet || undefined
      });
      return apiOk(result, 'STOCK_HISTORY_JOB_RAN');
    } catch (err) {
      return apiFail('Stock history run failed: ' + err, 'STOCK_HISTORY_RUN_FAILED');
    }
  },

  /**
   * Records a restock (purchase). `payload` is the params object the client
   * already sends to recordPurchaseSecure (purchase data + _authContext).
   * @return {Object} apiOk/apiFail envelope from the existing purchase logic.
   */
  restock: function (payload, ctx) {
    if (typeof recordPurchaseSecure !== 'function') {
      return apiFail('recordPurchaseSecure not available', 'RESTOCK_DELEGATE_MISSING');
    }
    return recordPurchaseSecure(payload);
  },

  /**
   * Lists active products for the context outlet — reads through the Data Access
   * Layer (Repo), NOT SpreadsheetApp, so this path is adapter-agnostic and
   * database-swappable (see /AGENTS.md, DATA_ACCESS_LAYER.md). Reuses the
   * existing `isProductActive_` rule and mirrors getProducts' outlet matching.
   * @param {Object} ctx { outlet, username, deviceId, requestId }
   * @param {Object} [opts] { outlet, type } overrides (outlet defaults to ctx.outlet)
   * @return {Object} apiOk with { outlet, count, products[] }.
   */
  listProducts: function (ctx, opts) {
    var c = ctx || {};
    var o = opts || {};
    var rows;
    try {
      rows = Repo.readRows('PRODUCTS');
    } catch (e) {
      return apiFail('Failed to read products: ' + e, 'PRODUCTS_READ_FAILED');
    }

    var outlet = (o.outlet != null ? o.outlet : c.outlet) || '';
    var typeFilter = (o.type || '').toString().trim();

    var list = rows.filter(function (p) {
      return (typeof isProductActive_ === 'function')
        ? isProductActive_(InventoryWorker._fieldCI_(p, 'ACTIVE'))
        : true;
    });

    if (outlet) {
      list = list.filter(function (p) { return InventoryWorker._outletMatches_(p, outlet); });
    }

    if (typeFilter) {
      var want = typeFilter.toLowerCase();
      list = list.filter(function (p) {
        var t = (InventoryWorker._fieldCI_(p, 'TYPE') || 'Sell').toString().trim().toLowerCase();
        return t === want;
      });
    }

    return apiOk({ outlet: outlet || null, count: list.length, products: list }, 'PRODUCTS_LISTED');
  },

  // Copilot: List the outlet's suppliers (Suppliers tab) with their contact
  // details, for Admin ▸ Suppliers. Admin only.
  listSuppliers: function (payload, ctx) {
    requireAdmin_(payload);
    var t = this._supplierTable_(false);
    var f = t.fields;
    var suppliers = t.rows.map(function (r) {
      var get = function (k) { return f[k] ? String(r[f[k]] == null ? '' : r[f[k]]).trim() : ''; };
      return {
        name: get('name'), contactPerson: get('contactPerson'), phone: get('phone'), email: get('email'),
        address: get('address'), notes: get('notes'), active: get('active').toUpperCase() !== 'N',
        updatedBy: get('updatedBy'), updatedAt: get('updatedAt')
      };
    }).filter(function (s) { return s.name; });
    suppliers.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    return apiOk({ suppliers: suppliers }, 'SUPPLIERS_OK');
  },

  // Copilot: Add a supplier, or update one (matched by name), with contact
  // details. Admin only. Names are unique (case-insensitive) and cannot be
  // renamed, because products refer to suppliers by name. Written through Repo
  // under a short lock.
  saveSupplier: function (payload, ctx) {
    var session = requireAdmin_(payload);
    var s = payload.supplier || {};
    var str = function (v, max) { return (v == null ? '' : String(v)).trim().slice(0, max || 300); };
    var name = str(s.name, 80);
    var input = {
      name: name, contactPerson: str(s.contactPerson, 80), phone: str(s.phone, 40), email: str(s.email, 120),
      address: str(s.address), notes: str(s.notes), active: s.active === false ? 'N' : 'Y'
    };
    if (!name) return apiFail('Supplier name is required.', 'SUPPLIER_INVALID');
    if (input.phone && !/^[0-9+()\-.\s]{3,40}$/.test(input.phone)) return apiFail('Phone may only contain numbers, spaces and + ( ) - .', 'SUPPLIER_INVALID');
    if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return apiFail('Email is not valid.', 'SUPPLIER_INVALID');
    var isNew = payload.isNew === true;

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return apiFail('Busy, please try again.', 'SUPPLIER_BUSY');
    try {
      var t = this._supplierTable_(true);
      var f = t.fields;
      var key = name.toLowerCase();
      var idx = -1;
      for (var i = 0; i < t.rows.length; i++) {
        if (String(t.rows[i][f.name] || '').trim().toLowerCase() === key) { idx = i; break; }
      }
      if (isNew && idx >= 0) return apiFail('A supplier named "' + name + '" already exists.', 'SUPPLIER_EXISTS');
      if (!isNew && idx < 0) return apiFail('Supplier "' + name + '" was not found.', 'SUPPLIER_NOT_FOUND');

      var row = idx >= 0 ? t.rows[idx] : {};
      if (idx >= 0) input.name = String(row[f.name]).trim(); // keep the stored spelling: products refer to it
      Object.keys(input).forEach(function (k) { row[f[k]] = input[k]; });
      row[f.updatedBy] = session.username || '';
      row[f.updatedAt] = new Date().toISOString();
      if (idx >= 0) Repo.replaceRows('SUPPLIERS', t.rows);
      else Repo.appendObjects('SUPPLIERS', row);
    } finally {
      lock.releaseLock();
    }
    return apiOk({ name: input.name, created: idx < 0 }, 'SUPPLIER_SAVED');
  },

  /**
   * The Suppliers table and which header holds each field. Matches existing
   * headers loosely (an older sheet may say "Supplier" or "Phone Number"); when
   * `addMissing`, creates the tab or appends missing columns to its header row.
   */
  _supplierTable_: function (addMissing) {
    var specs = [
      ['name', 'Supplier Name', /^(supplier\s*name|supplier|name)$/i],
      ['contactPerson', 'Contact Person', /^contact(\s*person|\s*name)?$/i],
      ['phone', 'Phone', /^(phone|phone\s*number|tel|telephone|mobile|wa|whatsapp)$/i],
      ['email', 'Email', /^e-?mail$/i],
      ['address', 'Address', /^address$/i],
      ['notes', 'Notes', /^notes?$/i],
      ['active', 'Active', /^active$/i],
      ['updatedBy', 'Updated By', /^updated\s*by$/i],
      ['updatedAt', 'Updated At', /^updated\s*at$/i]
    ];
    var table = Repo.readTable('SUPPLIERS');
    var headers = table.headers.slice();
    var fields = {};
    var missing = [];
    specs.forEach(function (sp) {
      var found = headers.filter(function (h) { return sp[2].test(h); })[0];
      if (found) fields[sp[0]] = found;
      else { fields[sp[0]] = sp[1]; missing.push(sp[1]); }
    });
    if (addMissing && missing.length) {
      if (!headers.filter(function (h) { return h; }).length) {
        Repo.ensureTable('SUPPLIERS', specs.map(function (sp) { return sp[1]; }));
      } else {
        var all = headers.concat(missing);
        var n = all.length, col = '';
        while (n > 0) { var m = (n - 1) % 26; col = String.fromCharCode(65 + m) + col; n = Math.floor((n - 1) / 26); }
        Repo.updateRange('SUPPLIERS', 'A1:' + col + '1', [all]);
      }
    }
    return { rows: table.rows, fields: fields };
  },

  // Copilot: Move one purchase line (a Purchases row of the caller's outlet) to
  // another Expense or Investment account. Same permission as recording
  // purchases (purchasing / purchasingLocal). Keeps "Is Investment" in step
  // with the account type, so P&L, Investments and Daily Cash follow the move.
  // The row is re-checked (outlet, purchase ID, product) under a short lock so a
  // shifted sheet can never change the wrong line. Audited.
  changePurchaseAccount: function (payload, ctx) {
    var session = requirePermission_(payload, payload.local === true ? 'purchasingLocal' : 'purchasing');
    var outlet = String(session.outlet || '').trim();
    var rowIndex = Number(payload.rowIndex);
    var purchaseId = String(payload.purchaseId == null ? '' : payload.purchaseId).trim();
    var product = String(payload.product == null ? '' : payload.product).trim();
    var account = String(payload.account == null ? '' : payload.account).trim();
    if (!outlet) return apiFail('Outlet is required.', 'PURCHASE_ACCOUNT_INVALID');
    if (!(rowIndex >= 2) || Math.floor(rowIndex) !== rowIndex) return apiFail('Invalid purchase line.', 'PURCHASE_ACCOUNT_INVALID');
    if (!account || account.length > 80) return apiFail('Choose an account.', 'PURCHASE_ACCOUNT_INVALID');

    var target = null;
    this._purchaseAccounts_().forEach(function (a) {
      if (a.name.toLowerCase() === account.toLowerCase()) target = a;
    });
    if (!target) return apiFail('Account "' + account + '" is not an Expense or Investment account.', 'PURCHASE_ACCOUNT_INVALID');
    var toInvestment = target.type.toLowerCase() === 'investment';

    var result;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return apiFail('The sheet is busy. Please try again.', 'PURCHASE_ACCOUNT_BUSY');
    try {
      var headers = Repo.readHeaders('PURCHASES');
      if (!headers.length) return apiFail('Purchases sheet not found.', 'PURCHASE_ACCOUNT_FAILED');
      var col = function (re) { for (var i = 0; i < headers.length; i++) if (re.test(headers[i])) return i; return -1; };
      var accIdx = col(/^(account|expense\s*account)$/i);
      var outletIdx = col(/^outlet$/i);
      var idIdx = col(/^(purchase\s*id|purchaseid|id)$/i);
      var prodIdx = col(/^(product\s*name|productname|product|item|name)$/i);
      var invIdx = col(/is\s*investment/i);
      if (accIdx < 0 || outletIdx < 0) return apiFail('Purchases sheet has no Account or Outlet column.', 'PURCHASE_ACCOUNT_FAILED');
      if (invIdx < 0) {
        invIdx = headers.length;
        Repo.updateRange('PURCHASES', this._col_(invIdx) + '1', [['Is Investment']]);
      }
      var row = (Repo.readRange('PURCHASES', 'A' + rowIndex + ':' + this._col_(headers.length - 1) + rowIndex)[0]) || [];
      var cell = function (i) { return i >= 0 && i < row.length && row[i] != null ? String(row[i]).trim() : ''; };
      if (cell(outletIdx).toLowerCase() !== outlet.toLowerCase() ||
          cell(idIdx) !== purchaseId || (prodIdx >= 0 && cell(prodIdx) !== product)) {
        return apiFail('This purchase line has changed. Refresh the history and try again.', 'PURCHASE_ACCOUNT_STALE');
      }
      var previous = cell(accIdx);
      var wasInvestment = typeof isInvestmentPurchaseRow_ === 'function' ? isInvestmentPurchaseRow_(row, invIdx) : cell(invIdx).toUpperCase() === 'Y';
      if (previous === target.name && wasInvestment === toInvestment) {
        return apiOk({ rowIndex: rowIndex, account: target.name, accountType: target.type, previousAccount: previous, changed: false }, 'PURCHASE_ACCOUNT_UNCHANGED');
      }
      Repo.updateRange('PURCHASES', this._col_(accIdx) + rowIndex, [[target.name]]);
      if (wasInvestment !== toInvestment) Repo.updateRange('PURCHASES', this._col_(invIdx) + rowIndex, [[toInvestment ? 'Y' : '']]);
      result = { rowIndex: rowIndex, account: target.name, accountType: target.type, previousAccount: previous,
        changed: true, investmentChanged: wasInvestment !== toInvestment };
    } finally {
      lock.releaseLock();
    }

    // Derived reports: P&L cache, and the Daily Cash warehouse (cash purchases skip investment rows).
    try { if (typeof invalidatePnLCache_ === 'function') invalidatePnLCache_(outlet); } catch (e) { /* best effort */ }
    if (result.investmentChanged && typeof CashWarehouse !== 'undefined') CashWarehouse.markForRebuild(['PURCHASES']);
    try {
      writeAuditLog_(session.username, 'CHANGE_PURCHASE_ACCOUNT', purchaseId || ('row ' + rowIndex),
        JSON.stringify({ rowIndex: rowIndex, product: product, from: result.previousAccount, to: target.name }), outlet);
    } catch (e) { /* audit is best effort */ }
    return apiOk(result, 'PURCHASE_ACCOUNT_CHANGED');
  },

  /** Accounts a purchase can be booked to: Expense and Investment types, by name. */
  _purchaseAccounts_: function () {
    var table = Repo.readTable('ACCOUNTS');
    var nameH = null, typeH = null;
    if (typeof buildColumnMap === 'function') {
      var cols = buildColumnMap(table.headers, 'ACCOUNTS');
      if (cols.NAME >= 0) nameH = table.headers[cols.NAME];
      if (cols.TYPE >= 0) typeH = table.headers[cols.TYPE];
    }
    table.headers.forEach(function (h) {
      if (!nameH && /^(name|account|account\s*name)$/i.test(h)) nameH = h;
      if (!typeH && /^(type|account\s*type)$/i.test(h)) typeH = h;
    });
    if (!nameH || !typeH) return [];
    var seen = {};
    return table.rows.map(function (r) {
      return { name: String(r[nameH] == null ? '' : r[nameH]).trim(), type: String(r[typeH] == null ? '' : r[typeH]).trim() };
    }).filter(function (a) {
      var t = a.type.toLowerCase();
      if (!a.name || (t !== 'expense' && t !== 'investment') || seen[a.name.toLowerCase()]) return false;
      seen[a.name.toLowerCase()] = true;
      return true;
    });
  },

  _col_: function (index) {
    var letters = '';
    for (var n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
    return letters;
  },

  /** Case-insensitive lookup of a header-keyed field value with aliases. */
  _fieldCI_: function (obj) {
    var keys = Object.keys(obj || {});
    for (var n = 1; n < arguments.length; n++) {
      var up = String(arguments[n] || '').trim().toUpperCase();
      for (var i = 0; up && i < keys.length; i++) {
        if (keys[i].toString().trim().toUpperCase() !== up) continue;
        var value = obj[keys[i]];
        if (value !== '' && value !== null && value !== undefined) return value;
      }
    }
    return undefined;
  },

  /** Mirrors getProducts: empty OUTLET or 'ALL' includes; else comma-list membership. */
  _outletMatches_: function (p, userOutlet) {
    var productOutlet = (InventoryWorker._fieldCI_(p, 'OUTLET') || '').toString().trim();
    if (!productOutlet) return true;
    if (productOutlet.toLowerCase().indexOf('all') !== -1) return true;
    var listed = productOutlet.split(',').map(function (x) { return x.trim().toLowerCase(); });
    return listed.indexOf(userOutlet.toString().trim().toLowerCase()) !== -1;
  }
};

/**
 * inventoryListProductsTest — run from the Apps Script editor
 * (Run ▸ inventoryListProductsTest) to verify a worker reads live data through
 * Repo. Read-only. Logs the active-product count and returns a status string.
 */
function inventoryListProductsTest() {
  var res = InventoryWorker.listProducts({ outlet: '' }, {});
  var msg = res && res.success
    ? ('InventoryWorker.listProducts OK via Repo — products: ' + res.data.count)
    : ('InventoryWorker.listProducts FAILED: ' + (res && res.error));
  Logger.log(msg);
  return msg;
}

/** Names of active suppliers in the Suppliers tab (for product dropdowns). Never throws. */
function activeSupplierNames_() {
  try {
    var t = InventoryWorker._supplierTable_(false);
    var f = t.fields;
    return t.rows
      .filter(function (r) { return String(r[f.active] || 'Y').trim().toUpperCase() !== 'N'; })
      .map(function (r) { return String(r[f.name] || '').trim(); })
      .filter(function (n) { return n; });
  } catch (e) {
    Logger.log('activeSupplierNames_: ' + e);
    return [];
  }
}

/** Expense + Investment accounts ({ name, type }) a purchase can be booked to. Never throws. */
function purchaseAccountOptions_() {
  try {
    return InventoryWorker._purchaseAccounts_();
  } catch (e) {
    Logger.log('purchaseAccountOptions_: ' + e);
    return [];
  }
}
