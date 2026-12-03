/**
 * kitchenReportAdmin.gs — admin functions for editing actual cooking batch entries
 * Allows adjusting qty for cooked batches for today and yesterday
 */

function getKitchenBatchEntriesSecure(params) {
  try {
    var session = _sessionFromParams(params);
    if (!_canRecordCooking(session)) throw new Error('Access denied: insufficient permissions');

    var outlet = _resolvedSessionOutlet_(session);
    var date = String(params.date || '').trim();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('Invalid date format');
    }

    // Check date is today or yesterday only
    var asOf = new Date(date + 'T23:59:59Z');
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    var reportDay = new Date(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());

    if (reportDay.getTime() < yesterday.getTime()) {
      throw new Error('Can only edit cooking batches for today or yesterday');
    }

    // Get kitchen cooking sheet
    var sheet = getGlobalSpreadsheet().getSheetByName(SHEETS.KITCHEN_COOKING);
    if (!sheet) {
      throw new Error('Kitchen cooking sheet not found');
    }

    // Get headers - normalize to uppercase and trim
    var headerRow = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var idx = {};
    for (var h = 0; h < headerRow.length; h++) {
      var colName = String(headerRow[h] || '').trim().toUpperCase();
      idx[colName] = h;
    }

    // Required columns - StartTime contains date+time
    var startTimeCol = idx.STARTTIME;
    var productCol = idx.PRODUCTCODE;
    var qtyCol = idx.QTY;
    var outletCol = idx.OUTLET;
    var endTimeCol = idx.ENDTIME;
    var chefCol = idx.CHEF;
    var notesCol = idx.NOTES;

    if (startTimeCol === undefined || productCol === undefined || qtyCol === undefined) {
      Logger.log('Available columns: ' + Object.keys(idx).join(', '));
      throw new Error('Required columns not found. Need: StartTime, ProductCode, Qty');
    }

    // Fetch all data and filter by date and outlet
    var allData = sheet.getDataRange().getValues();
    var entries = [];

    for (var r = 1; r < allData.length; r++) {
      var startTimeVal = allData[r][startTimeCol];
      var rowDate = '';

      // Extract date from StartTime (can be Date object or string)
      if (startTimeVal) {
        if (startTimeVal instanceof Date) {
          rowDate = Utilities.formatDate(startTimeVal, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        } else {
          rowDate = String(startTimeVal).slice(0, 10);
        }
      }

      var rowOutlet = outletCol !== undefined ? String(allData[r][outletCol] || '').trim() : '';

      if (rowDate === date && (outletCol === undefined || rowOutlet === outlet)) {
        entries.push({
          rowIndex: r + 1, // 1-based for Sheets
          date: rowDate,
          startTime: startTimeVal || '',
          endTime: endTimeCol !== undefined ? allData[r][endTimeCol] || '' : '',
          productCode: String(allData[r][productCol] || '').trim(),
          productName: String(allData[r][productCol] || '').trim(),
          qty: Number(allData[r][qtyCol]) || 0,
          chef: chefCol !== undefined ? String(allData[r][chefCol] || '').trim() : '',
          notes: notesCol !== undefined ? String(allData[r][notesCol] || '').trim() : ''
        });
      }
    }

    return {
      success: true,
      entries: entries
    };
  } catch (e) {
    Logger.log('getKitchenBatchEntriesSecure error: ' + e.toString());
    return { success: false, error: e.message || e.toString() };
  }
}

function updateKitchenBatchQtySecure(params) {
  try {
    var session = _sessionFromParams(params);
    if (!_canRecordCooking(session)) throw new Error('Access denied: insufficient permissions');

    var changes = params.changes || [];
    if (!Array.isArray(changes)) {
      throw new Error('Changes must be an array');
    }

    var sheet = getGlobalSpreadsheet().getSheetByName(SHEETS.KITCHEN_COOKING);
    if (!sheet) {
      throw new Error('Kitchen cooking sheet not found');
    }

    // Get headers - normalize to uppercase and trim
    var headerRow = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var idx = {};
    for (var h = 0; h < headerRow.length; h++) {
      var colName = String(headerRow[h] || '').trim().toUpperCase();
      idx[colName] = h;
    }

    var qtyCol = -1;
    if (idx.QTY !== undefined) {
      qtyCol = idx.QTY + 1; // 1-based column
    } else if (idx.COOKED_QTY !== undefined) {
      qtyCol = idx.COOKED_QTY + 1;
    }

    if (qtyCol < 0) {
      Logger.log('Available columns: ' + Object.keys(idx).join(', '));
      throw new Error('QTY column not found in kitchen cooking sheet');
    }

    var updatedCount = 0;

    for (var c = 0; c < changes.length; c++) {
      var change = changes[c];
      var rowIndex = Number(change.rowIndex) || 0;
      var qty = Math.max(0, Number(change.qty) || 0);

      if (rowIndex < 2) continue; // Skip header

      try {
        sheet.getRange(rowIndex, qtyCol).setValue(qty);
        updatedCount++;
      } catch (e) {
        Logger.log('updateKitchenBatchQtySecure: Failed to update row ' + rowIndex + ': ' + e.toString());
      }
    }

    if (updatedCount > 0) {
      invalidateCookingStockCache_('');
      Logger.log('kitchenReportAdmin: Updated ' + updatedCount + ' batch entries');
    }

    return {
      success: true,
      updated: updatedCount
    };
  } catch (e) {
    Logger.log('updateKitchenBatchQtySecure error: ' + e.toString());
    return { success: false, error: e.message || e.toString() };
  }
}

