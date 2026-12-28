/**
 * setupWorker.gs — Setup Worker agent: new-outlet spreadsheet setup.
 *
 * Creates the spreadsheet for a NEW outlet (one outlet = one Google Sheet + its
 * own bound Apps Script project, see /AGENTS.md). The spreadsheet gets every tab
 * the app cannot create on its own, with the right header row, plus the starter
 * rows the admin entered in the wizard: the first admin login, payment methods
 * and accounts. Nothing is copied from the current outlet except header rows of
 * the empty transaction tabs, so the new sheet matches the live layout.
 *
 * Binding an Apps Script project and deploying the Web App stay manual: doing
 * that from here would need the Apps Script API (a Google Cloud project).
 *
 * It also owns the outlet registry (OutletRegistry tab, kept on the registry
 * outlet, TS3 by default): once an outlet is deployed, an admin registers its
 * script and deployment IDs, and the login screen and `npm run deploy` read the
 * list from there instead of from config files.
 *
 * Events (routed by the Orchestrator):
 *   outlet.setup.requested    → SetupWorker.createOutletSpreadsheet (new store via Repo)
 *   outlet.registry.requested → SetupWorker.listOutlets   (public read)
 *   outlet.registered         → SetupWorker.registerOutlet (admin, write via Repo)
 *   outlet.settings.requested → SetupWorker.getOutletSettings (any signed-in user, read)
 *   outlet.currencies.changed → SetupWorker.saveExtraCurrencies (admin, write via Repo)
 *
 * Depends on existing globals: requireAdmin_, SHEETS, SHEET_HEADER_ROWS,
 * rowFromPerson_ (people.js), writeAuditLog_ (auditLog.js),
 * buildIdempotencyCacheKey_ / getIdempotentResult_ / putIdempotentResult_
 * (utils.js), Repo, apiOk/apiFail.
 */

var OUTLET_REGISTRY_HEADERS = ['Name', 'Script ID', 'Deployment ID', 'URL', 'Active', 'Registered By', 'Registered At'];

var SetupWorker = {

  ACCOUNT_TYPES: ['Expense', 'Deposit', 'Investment'],
  MODULES: ['selling', 'deposit', 'purchasing', 'localpurchasing', 'investment'],

  /** Header rows used when the current outlet has no such tab to copy from. */
  TEMPLATE_HEADERS: {
    PRODUCTS: ['PRODUCTCODE', 'NAME', 'CATEGORY', 'NAVCATEGORY', 'TYPE', 'PRICE', 'BUYPRICE', 'SUPPLIER',
      'BUYUNIT', 'SELLUNIT', 'UNITSFORSELLING', 'QUANTITYVARIABLE', 'MODE', 'OUTLET', 'PARENTPRODUCTCODE',
      'IMAGEFILEID', 'COOKING_PRODUCT', 'FRESH_HOURS', 'RECOOK_THRESHOLD', 'ACTIVE'],
    PURCHASES: ['Timestamp', 'Supplier', 'Product Name', 'Product Code', 'Qty', 'Price', 'Category', 'Buy Unit',
      'Buy Unit Size', 'Total', 'Account', 'Outlet', 'Username', 'Purchase ID', 'Payment', 'Expiry Date', 'Mode',
      'RQuantity', 'PStatus', 'Received At'],
    ACCOUNTS: ['Account Name', 'Type'],
    PAYMENT_METHOD: ['PN', 'Payment Name', 'Destination Account', 'Status', 'Outlet', 'Module', 'Open Drawer', 'Auto Deposit']
  },

  // Copilot: Create a new outlet's spreadsheet from the admin's wizard answers.
  // Validates the answers, builds every required tab (header rows copied from
  // this outlet where they exist, otherwise from templates), seeds the admin
  // login, payment methods and accounts, and creates it through Repo as a new
  // store. A retried request with the same clientRequestId returns the first result.
  createOutletSpreadsheet: function (payload, ctx) {
    var session = requireAdmin_(payload);
    var requestId = String(payload.clientRequestId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(requestId)) return apiFail('A valid request ID is required.', 'SETUP_BAD_REQUEST');
    var idemKey = buildIdempotencyCacheKey_('outletsetup_', requestId);
    var previous = getIdempotentResult_(idemKey);
    if (previous) return previous;

    var input = this._validate_(payload);
    if (input.error) return apiFail(input.error, 'SETUP_INVALID');

    var store = Repo.createStore(input.title, this._tables_(input), { timeZone: input.timeZone });
    var result = apiOk({
      outlet: input.outlet,
      spreadsheetId: store.id,
      spreadsheetUrl: store.url,
      tabs: store.tables,
      adminUsername: input.admin.personId,
      currency: input.currency,
      timeZone: input.timeZone
    }, 'OUTLET_SETUP_OK');
    putIdempotentResult_(idemKey, result, 21600);
    try {
      writeAuditLog_(session.username, 'CREATE_OUTLET_SPREADSHEET', input.outlet, JSON.stringify({ spreadsheetId: store.id, title: input.title, currency: input.currency, timeZone: input.timeZone }));
    } catch (e) { /* audit is best effort */ }
    return result;
  },

  // Copilot: Read-only settings of this outlet for the client: its main currency
  // (with decimals) and the time zone the server works in. Both are set when the
  // outlet is created and never change, so there is no event that writes them.
  // `final` = both are defined and in use, so the client may remember them.
  getOutletSettings: function (payload, ctx) {
    requireAuth_(payload);
    var currency = outletCurrency_();
    var clock = Session.getScriptTimeZone();
    return apiOk({
      currency: { code: currency.code, decimals: currency.decimals },
      timeZone: clock,
      extraCurrencies: extraCurrencies_(),
      extraCurrenciesReady: extraCurrenciesOn_(),
      final: currency.defined && definedTimeZone_() === clock
    }, 'OUTLET_SETTINGS_OK');
  },

  // Copilot: Save which extra currencies this outlet accepts (Admin ▸ Currencies).
  // Admin only. Never touches the main currency. A currency still used by an active
  // product cannot be removed. One settings row, written under a short lock. Audited.
  saveExtraCurrencies: function (payload, ctx) {
    var session = requireAdmin_(payload);
    if (!extraCurrenciesOn_()) return apiFail('Extra currencies are not available yet.', 'CURRENCIES_OFF');
    var main = outletCurrency_().code;
    var codes = [];
    var list = Array.isArray(payload.currencies) ? payload.currencies : [];
    for (var i = 0; i < list.length; i++) {
      var code = normalizeCurrencyCode_(list[i]);
      if (!code) return apiFail('Unknown currency "' + list[i] + '".', 'CURRENCIES_INVALID');
      if (code !== main && codes.indexOf(code) < 0) codes.push(code);
    }

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return apiFail('Busy, please try again.', 'CURRENCIES_BUSY');
    try {
      var used = Repo.readRows('PRODUCTS').filter(function (p) {
        var code = normalizeCurrencyCode_(InventoryWorker._fieldCI_(p, 'CURRENCY'));
        return code && code !== main && codes.indexOf(code) < 0 && isProductActive_(InventoryWorker._fieldCI_(p, 'ACTIVE'));
      })[0];
      if (used) {
        return apiFail('"' + InventoryWorker._fieldCI_(used, 'NAME') + '" is still priced in ' +
          normalizeCurrencyCode_(InventoryWorker._fieldCI_(used, 'CURRENCY')) + '. Change or deactivate it first.', 'CURRENCIES_IN_USE');
      }
      Repo.ensureTable('OUTLET_SETTINGS', OUTLET_SETTINGS_HEADERS);
      var table = Repo.readTable('OUTLET_SETTINGS');
      var at = -1;
      table.rows.forEach(function (r, i) {
        if (String(r['Key'] || '').trim().toUpperCase() === EXTRA_CURRENCIES_KEY) at = i;
      });
      if (at >= 0) {
        Repo.updateRange('OUTLET_SETTINGS', String.fromCharCode(65 + table.headers.indexOf('Value')) + (at + 2), [[codes.join(', ')]]);
      } else {
        Repo.appendObjects('OUTLET_SETTINGS', { 'Key': EXTRA_CURRENCIES_KEY, 'Value': codes.join(', ') });
      }
      try { CacheService.getScriptCache().remove('outlet_extra_currencies'); } catch (e) { /* expires by itself */ }
    } finally {
      lock.releaseLock();
    }
    try {
      writeAuditLog_(session.username, 'CHANGE_EXTRA_CURRENCIES', codes.join(', ') || 'none', '', session.outlet);
    } catch (e2) { /* audit is best effort */ }
    return apiOk({ extraCurrencies: codes }, 'CURRENCIES_SAVED');
  },

  // Copilot: Public outlet list for the login screen and the deploy script: every
  // active outlet registered here, with its /exec URL and script ID. No login
  // needed (the list is shown before sign-in); it holds no secrets.
  listOutlets: function (payload, ctx) {
    var rows = Repo.readRows('OUTLET_REGISTRY');
    var outlets = rows
      .filter(function (r) { return String(r['Name'] || '').trim() && String(r['Active'] || 'Y').toUpperCase() !== 'N'; })
      .map(function (r) {
        return {
          name: String(r['Name']).trim(),
          url: String(r['URL'] || '').trim(),
          scriptId: String(r['Script ID'] || '').trim(),
          deploymentId: String(r['Deployment ID'] || '').trim()
        };
      });
    return apiOk({ outlets: outlets }, 'OUTLET_REGISTRY_OK');
  },

  // Copilot: Register (or update) an outlet that has been deployed, so it shows on
  // the login screen and receives `npm run deploy /all` without editing config
  // files. Admin only; one row per outlet name, written through Repo under a
  // short lock.
  registerOutlet: function (payload, ctx) {
    var session = requireAdmin_(payload);
    var str = function (v) { return (v == null ? '' : String(v)).trim(); };
    var name = str(payload.name).toUpperCase();
    var scriptId = str(payload.scriptId);
    var deploymentId = str(payload.deploymentId);
    var active = payload.active === false ? 'N' : 'Y';
    if (!/^[A-Z0-9_-]{2,20}$/.test(name)) return apiFail('Outlet code must be 2–20 letters, numbers, - or _.', 'REGISTRY_INVALID');
    if (!/^[A-Za-z0-9_-]{30,120}$/.test(scriptId)) return apiFail('That does not look like a script ID (Apps Script ▸ Project settings ▸ IDs).', 'REGISTRY_INVALID');
    if (!/^AKfy[A-Za-z0-9_-]{30,200}$/.test(deploymentId)) return apiFail('That does not look like a deployment ID (it starts with AKfy).', 'REGISTRY_INVALID');

    var row = {
      'Name': name,
      'Script ID': scriptId,
      'Deployment ID': deploymentId,
      'URL': 'https://script.google.com/macros/s/' + deploymentId + '/exec',
      'Active': active,
      'Registered By': session.username || '',
      'Registered At': new Date().toISOString()
    };
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return apiFail('Busy, please try again.', 'REGISTRY_BUSY');
    try {
      Repo.ensureTable('OUTLET_REGISTRY', OUTLET_REGISTRY_HEADERS);
      var rows = Repo.readRows('OUTLET_REGISTRY');
      var updated = false;
      rows = rows.map(function (r) {
        if (String(r['Name'] || '').trim().toUpperCase() !== name) return r;
        updated = true;
        return row;
      });
      if (updated) Repo.replaceRows('OUTLET_REGISTRY', rows);
      else Repo.appendObjects('OUTLET_REGISTRY', row);
    } finally {
      lock.releaseLock();
    }
    try {
      writeAuditLog_(session.username, 'REGISTER_OUTLET', name, JSON.stringify({ scriptId: scriptId, deploymentId: deploymentId, active: active }));
    } catch (e) { /* audit is best effort */ }
    return apiOk({ name: name, url: row['URL'], scriptId: scriptId, deploymentId: deploymentId, active: active === 'Y', updated: updated }, 'OUTLET_REGISTERED');
  },

  /** @return {Object} normalized input, or { error } */
  _validate_: function (p) {
    var str = function (v) { return (v == null ? '' : String(v)).trim(); };
    var outlet = str(p.outlet).toUpperCase();
    if (!/^[A-Z0-9_-]{2,20}$/.test(outlet)) return { error: 'Outlet code must be 2–20 letters, numbers, - or _.' };
    var title = str(p.title) || ('TS ' + outlet);
    if (title.length > 100) return { error: 'Spreadsheet name is too long (max 100 characters).' };

    var currency = normalizeCurrencyCode_(p.currency);
    if (!currency) return { error: 'Choose the main currency. It cannot be changed later.' };

    var timeZone = normalizeTimeZone_(p.timeZone);
    if (!timeZone) return { error: 'Choose the time zone. It cannot be changed later.' };

    var a = p.admin || {};
    var admin = { personId: str(a.personId), displayName: str(a.displayName), pin: str(a.pin), email: str(a.email) };
    if (!/^[A-Za-z0-9._-]{2,40}$/.test(admin.personId)) return { error: 'Admin username must be 2–40 letters, numbers, ".", "-" or "_".' };
    if (!/^\d{4,8}$/.test(admin.pin)) return { error: 'Admin PIN must be 4–8 digits.' };
    if (admin.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email)) return { error: 'Admin email is not valid.' };

    var self = this;
    var seen = {};
    var methods = [];
    var list = Array.isArray(p.paymentMethods) ? p.paymentMethods : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i] || {};
      var name = str(m.name);
      if (!name) return { error: 'Every payment method needs a name.' };
      if (seen[name.toLowerCase()]) return { error: 'Payment method "' + name + '" is listed twice.' };
      seen[name.toLowerCase()] = true;
      var modules = (Array.isArray(m.modules) ? m.modules : []).map(function (x) { return str(x).toLowerCase(); });
      if (!modules.length) return { error: 'Payment method "' + name + '" must be used in at least one place.' };
      for (var j = 0; j < modules.length; j++) {
        if (self.MODULES.indexOf(modules[j]) === -1) return { error: 'Unknown module "' + modules[j] + '".' };
      }
      methods.push({
        name: name,
        modules: modules,
        openDrawer: !!m.openDrawer,
        autoDeposit: !!m.autoDeposit,
        destinationAccount: str(m.destinationAccount)
      });
    }
    if (!methods.some(function (x) { return x.modules.indexOf('selling') !== -1; })) {
      return { error: 'Add at least one payment method for selling.' };
    }

    var accounts = [];
    var seenAcc = {};
    var accList = Array.isArray(p.accounts) ? p.accounts : [];
    for (var k = 0; k < accList.length; k++) {
      var acc = accList[k] || {};
      var accName = str(acc.name);
      var type = str(acc.type);
      if (!accName) return { error: 'Every account needs a name.' };
      if (self.ACCOUNT_TYPES.indexOf(type) === -1) return { error: 'Unknown account type "' + type + '".' };
      var key = type + '|' + accName.toLowerCase();
      if (seenAcc[key]) return { error: type + ' account "' + accName + '" is listed twice.' };
      seenAcc[key] = true;
      accounts.push({ name: accName, type: type });
    }
    if (!accounts.some(function (x) { return x.type === 'Deposit'; })) return { error: 'Add at least one deposit account.' };

    return { outlet: outlet, title: title, currency: currency, timeZone: timeZone, admin: admin, methods: methods, accounts: accounts, attendance: !!p.attendance };
  },

  /** Header row of this outlet's tab, or the template when the tab is missing/empty. */
  _headers_: function (collection, template) {
    var live = [];
    try { live = Repo.readHeaders(collection).filter(function (h) { return h !== ''; }); } catch (e) { live = []; }
    return live.length ? live : template.slice();
  },

  _tables_: function (input) {
    var T = this.TEMPLATE_HEADERS;
    var outlet = input.outlet;
    var toObj = function (headers, row) {
      var o = {};
      headers.forEach(function (h, i) { o[h] = row[i]; });
      return o;
    };

    var peopleHeaders = SHEET_HEADER_ROWS.PEOPLE.slice();
    var adminRow = rowFromPerson_({
      person_id: input.admin.personId,
      display_name: input.admin.displayName || input.admin.personId,
      pin_code: input.admin.pin,
      outlet: outlet,
      role: 'admin',
      email: input.admin.email,
      active: 'Y',
      can_login: 'Y'
    });

    var pmHeaders = T.PAYMENT_METHOD;
    var pmRows = input.methods.map(function (m, i) {
      return toObj(pmHeaders, [
        'PM' + (i + 1), m.name, m.destinationAccount, 'Active', outlet, m.modules.join(','),
        m.openDrawer ? 'Y' : 'N', m.autoDeposit ? 'Y' : 'N'
      ]);
    });

    var accHeaders = T.ACCOUNTS;
    var accRows = input.accounts.map(function (a) { return toObj(accHeaders, [a.name, a.type]); });

    var tables = [
      { collection: 'PRODUCTS', headers: this._headers_('PRODUCTS', T.PRODUCTS), rows: [] },
      { collection: 'ORDERS', headers: this._headers_('ORDERS', SHEET_HEADER_ROWS.ORDERS), rows: [] },
      { collection: 'PEOPLE', headers: peopleHeaders, rows: [toObj(peopleHeaders, adminRow)] },
      { collection: 'DEPOSITS', headers: this._headers_('DEPOSITS', SHEET_HEADER_ROWS.DEPOSITS), rows: [] },
      { collection: 'EXPENSES', headers: this._headers_('EXPENSES', SHEET_HEADER_ROWS.EXPENSES), rows: [] },
      { collection: 'ACCOUNTS', headers: accHeaders, rows: accRows },
      { collection: 'PAYMENT_METHOD', headers: pmHeaders, rows: pmRows },
      { collection: 'PURCHASES', headers: this._headers_('PURCHASES', T.PURCHASES), rows: [] },
      { collection: 'OUTLET_SETTINGS', headers: OUTLET_SETTINGS_HEADERS.slice(), rows: [
        toObj(OUTLET_SETTINGS_HEADERS, [MAIN_CURRENCY_KEY, input.currency]),
        toObj(OUTLET_SETTINGS_HEADERS, [TIME_ZONE_KEY, input.timeZone])
      ] }
    ];
    if (input.attendance) {
      tables.push({ collection: 'ATTENDANCE', headers: SHEET_HEADER_ROWS.ATTENDANCE.slice(), rows: [] });
    }
    return tables;
  }
};
