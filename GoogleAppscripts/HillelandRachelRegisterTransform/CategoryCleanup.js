/**
 * Google Apps Script: Apply Batch 1 + Batch 2 category normalizations
 * directly across the 12 source register tabs.
 *
 * Usage:
 *   1. Open your Google Sheet -> Extensions -> Apps Script.
 *   2. Paste this code into a new file (e.g., CategoryCleanup.gs).
 *   3. Run previewCategoryCleanup() first and inspect the Execution Log.
 *   4. Run applyCategoryCleanup() to commit the updates in place.
 */

var REGISTER_TAB_NAMES = [
  "Cash",
  "USB H&R C",
  "USB H&R S",
  "USB Reserve Line",
  "USB CC 2575",
  "United Credit Card",
  "Cap One (H CC) 2115",
  "Dick's Sporting Good Credit Card",
  "Amazon Rewards",
  "USB William Savings",
  "Target RedCard",
  "Kohls Card"
];

/**
 * Variant -> canonical path map from Batch 1 & Batch 2 merges.
 */
var CATEGORY_ALIAS_MAP = {
  // --- Sales Tax ---
  "Sales tax": "Sales Tax",
  "SalesTax": "Sales Tax",
  "Sales Tac": "Sales Tax",
  "Sales Taxx": "Sales Tax",
  "Sales Tx": "Sales Tax",

  // --- Groceries ---
  "Grocereis": "Groceries",
  "Grocercies": "Groceries",
  "Grocery": "Groceries",

  // --- Coupons ---
  "COUPON": "Coupon",
  "Coupons": "Coupon",
  "Coiupon": "Coupon",
  "Coupn": "Coupon",
  "Coupom": "Coupon",
  "Colupn:Gift Card": "Coupon:Gift Card",
  "Coupon:Rewarrds Points": "Coupon:Reward Points",

  // --- Toiletries / Gift Card / Holds / Adjustments ---
  "Toilertries": "Toiletries",
  "Toileties": "Toiletries",
  "Toiletres": "Toiletries",
  "Giftcard": "Gift Card",
  "GiftCard": "Gift Card",
  "Gift Cards": "Gift Card",
  "Temporary hold": "Temporary Hold",
  "Temporaray Hold": "Temporary Hold",
  "Temporay Hold": "Temporary Hold",
  "Blanace Adjustment": "Balance Adjustment",
  "Blance Adjustment": "Balance Adjustment",

  // --- 9027 Kedvale ---
  "9027Kedvale:Home Repair": "9027 Kedvale:Home Repair",
  "9027 Kedvale:Home REpair": "9027 Kedvale:Home Repair",
  "9027 Kedvale:Lamndscaping": "9027 Kedvale:Landscaping",
  "9027 Kedvale Ave:Landscaping": "9027 Kedvale:Landscaping",
  "9027 Kedvale:Appliance": "9027 Kedvale:Appliances",
  "9027 Kedvale:Repairs": "9027 Kedvale:Repair",

  // --- Auto typos (Batch 1) ---
  "Auto:Ford Taurus 2015:REpair": "Auto:Ford Taurus 2015:Repair",
  "Auto:Ford Taurus 2015:Repairs": "Auto:Ford Taurus 2015:Repair",
  "Fuel:Ford Taurus 2015:Fuel": "Auto:Ford Taurus 2015:Fuel",
  "Auto:Toyota Sena 2015:Fuel": "Auto:Toyota Sienna 2015:Fuel",
  "Auto:Toyotas Sienna 2015:Repair": "Auto:Toyota Sienna 2015:Repair",
  "Auto:Toyota Sienna 2015:Toll": "Auto:Toyota Sienna 2015:Tolls",
  "Auto:Toyato Seina:Fuel": "Auto:Toyota Sienna:Fuel",
  "Auto:Toyopta Sienna:Fuel": "Auto:Toyota Sienna:Fuel",
  "Auto:Toytota Sienna:Fuel": "Auto:Toyota Sienna:Fuel",
  "Auto:Toytota Sienna:Tolls": "Auto:Toyota Sienna:Tolls",
  "Auto:Praking": "Auto:Parking",
  "Auto:Tollls": "Auto:Tolls",
  "Autp:Fuel": "Auto:Fuel",

  // --- Auto typo & year-scoped rollups (Batch 2) ---
  "Autp:Toyota Sienna": "Auto:Toyota Sienna",
  "Auto:Toyota Sienna 2015:Fuel": "Auto:Toyota Sienna:Fuel",
  "Auto:Toyota Sienna 2025:Fuel": "Auto:Toyota Sienna:Fuel",
  "Auto:Ford Taurus 2015:Fuel": "Auto:Ford Taurus:Fuel",
  "Auto:Ford Taurus 2025:Fuel": "Auto:Ford Taurus:Fuel",
  "Auto:Toyota Sienna 2015:Tolls": "Auto:Toyota Sienna:Tolls",
  "Auto:Toyota Sienna 2025:Tolls": "Auto:Toyota Sienna:Tolls",
  "Auto:Ford Taurus 2015:Parking": "Auto:Ford Taurus:Parking",
  "Auto:Toyota Sienna 2015:Parking": "Auto:Toyota Sienna:Parking",
  "Auto:Toyota Sienna 2025:Parking": "Auto:Toyota Sienna:Parking",

  // --- Haircuts ---
  "Haricut:Hillel": "Haircut:Hillel",
  "Haricut:Will": "Haircut:Will",
  "Haircut:William": "Haircut:Will",

  // --- Medical typos ---
  "Medical:Hiillel": "Medical:Hillel",
  "Medical:Hilllel": "Medical:Hillel",
  "Medical:Hilel:Medicine": "Medical:Hillel:Medicine",
  "Medical:Hilllel:Medicine": "Medical:Hillel:Medicine",
  "Medcial:William:Vision": "Medical:William:Vision",

  // --- Subscriptions & Transfers ---
  "Subscription": "Subscriptions",
  "Subsription": "Subscriptions",
  "Tnfer:Kohl's Card": "Transfer:Kohl's Card",

  // --- Religious spelling fixes (Batch 2) ---
  "Religous": "Religious",
  "Religous Expense": "Religious Expense",
  "Religous Supplies": "Religious Supplies",
  "Religous Expense:Bar Mitzvah:Photography": "Religious Expense:Bar Mitzvah:Photography",
  "Religous Expense:Bar Mitzvah:WILL": "Religious Expense:Bar Mitzvah:Will",
  "Religous Expense:Bar Mitzvah:Will": "Religious Expense:Bar Mitzvah:Will"
};

/**
 * Dry run: logs every proposed cell change without editing the sheet.
 */
function previewCategoryCleanup() {
  runCategoryCleanup_(true);
}

/**
 * Live run: writes normalized category values back to the 12 register tabs.
 */
function applyCategoryCleanup() {
  runCategoryCleanup_(false);
}

function runCategoryCleanup_(dryRun) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // Case-insensitive lookup fallback for minor casing drift.
  var lowerAliasMap = {};
  Object.keys(CATEGORY_ALIAS_MAP).forEach(function (key) {
    lowerAliasMap[key.trim().toLowerCase()] = CATEGORY_ALIAS_MAP[key];
  });

  var totalChanges = 0;

  for (var i = 0; i < REGISTER_TAB_NAMES.length; i++) {
    var sheetName = REGISTER_TAB_NAMES[i];
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      Logger.log("[SKIP] Tab not found: " + sheetName);
      continue;
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol === 0) continue;

    // Read Row 1 headers to match Category / Category1..6 columns cleanly.
    var headerValues = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var targetCols = [];
    for (var c = 0; c < headerValues.length; c++) {
      var h = String(headerValues[c] || "").trim().toLowerCase();
      if (/^category\s*\d*$/.test(h) || /^cat\s*\d+$/.test(h)) {
        targetCols.push(c + 1); // 1-indexed column
      }
    }

    if (targetCols.length === 0) {
      Logger.log("[SKIP] No category columns detected on: " + sheetName);
      continue;
    }

    var numDataRows = lastRow - 1;
    var sheetChanges = 0;

    for (var t = 0; t < targetCols.length; t++) {
      var col = targetCols[t];
      var range = sheet.getRange(2, col, numDataRows, 1);
      var values = range.getValues();
      var colDirty = false;

      for (var r = 0; r < values.length; r++) {
        var raw = values[r][0];
        if (raw === null || raw === undefined || raw === "") continue;

        var trimmed = String(raw).trim().replace(/\s+/g, " ");
        var mapped = CATEGORY_ALIAS_MAP[trimmed] || lowerAliasMap[trimmed.toLowerCase()];

        if (mapped && mapped !== raw) {
          sheetChanges++;
          totalChanges++;
          if (dryRun) {
            Logger.log(
              "[DRY RUN] " + sheetName + "!R" + (r + 2) + "C" + col +
              ': "' + raw + '" -> "' + mapped + '"'
            );
          } else {
            values[r][0] = mapped;
            colDirty = true;
          }
        }
      }

      if (!dryRun && colDirty) {
        range.setValues(values);
      }
    }

    if (sheetChanges > 0) {
      Logger.log(
        (dryRun ? "[DRY RUN] " : "") + sheetName + ": " + sheetChanges +
        " cell(s) " + (dryRun ? "would change." : "updated.")
      );
    }
  }

  Logger.log(
    (dryRun ? "DRY RUN COMPLETE" : "CLEANUP COMPLETE") +
    " — Total cells: " + totalChanges
  );
}
