/**
 * outletClock.gs — The outlet's time zone (Setup Worker's data).
 *
 * Chosen once in the new-outlet wizard and stored in OutletSettings (Key =
 * TIME_ZONE). Like the main currency it can NOT be changed afterwards: no event
 * writes it, because it decides which business day every saved row belongs to.
 *
 * Date code all over the backend uses the SCRIPT's time zone (appsscript.json) or
 * the spreadsheet's, so both must be the outlet's zone: the wizard creates the
 * spreadsheet in it, and scripts/deploy-apps-script.mjs writes it into each
 * outlet's manifest. `health` reports all three so a mismatch is noticed.
 */

var TIME_ZONE_KEY = 'TIME_ZONE';

/** A valid IANA zone name ("Asia/Karachi"), or ''. */
function normalizeTimeZone_(value) {
  var zone = String(value == null ? '' : value).trim();
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)+$/.test(zone)) return '';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch (e) {
    return '';
  }
}

/** The zone defined for this outlet, or '' for an outlet from before this setting. */
function definedTimeZone_() {
  var row = Repo.readRows('OUTLET_SETTINGS').filter(function (r) {
    return String(r['Key'] || '').trim().toUpperCase() === TIME_ZONE_KEY;
  })[0];
  var stored = row ? String(row['Value'] == null ? '' : row['Value']).trim() : '';
  if (!stored) return '';
  var zone = normalizeTimeZone_(stored);
  if (!zone) throw new Error('OutletSettings has an unknown time zone "' + stored + '".');
  return zone;
}

/** For `health`: the defined zone and the clocks really in use. Never throws. */
function outletClockStatus_() {
  var status = { scriptTimeZone: Session.getScriptTimeZone() };
  try {
    status.timeZone = definedTimeZone_();
    status.sheetTimeZone = getGlobalSpreadsheet().getSpreadsheetTimeZone();
  } catch (e) {
    status.timeZoneError = String((e && e.message) || e);
  }
  return status;
}
