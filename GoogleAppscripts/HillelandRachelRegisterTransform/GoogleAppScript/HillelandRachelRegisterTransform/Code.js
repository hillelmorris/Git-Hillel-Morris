/**
 * Fast CSV Exporter: Uses getValues() instead of getDisplayValues() to avoid
 * server-side rendering timeouts, strips commas, ignores empty columns,
 * saves directly to the target Drive folder, and runs headlessly for triggers.
 */
function combineTabsToAll() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var timeZone = ss.getSpreadsheetTimeZone();
  var targetFolderId = "1X-ITbFvehZGbjZric2qkWxG6X6JZRLVR";

  var sourceTabNames = [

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

  var csvRows = [];
  var headerFound = false;
  var validColIndices = [];

  // Helper: Formats Dates/Numbers/Strings cleanly in JS, strips commas, and escapes CSV characters
  function formatAndEscapeCell(value) {
    if (value === null || value === undefined || value === "") {
      return "";
    }

    var text;
    if (value instanceof Date) {
      // Format Date objects cleanly (change "MM/dd/yyyy" if you prefer "yyyy-MM-dd")
      text = Utilities.formatDate(value, timeZone, "MM/dd/yyyy");
    } else if (typeof value === "number") {
      // Round floating-point math artifacts (e.g., 19.990000000000002 -> 19.99)
      text = String(Math.round(value * 100) / 100);
    } else {
      text = String(value);
    }

    // Strip all commas
    text = text.replace(/,/g, "");

    // Wrap in double quotes if it contains quotes or newlines
    if (/["\r\n]/.test(text)) {
      text = '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  for (var i = 0; i < sourceTabNames.length; i++) {
    var sheetName = sourceTabNames[i];
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) continue;

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow === 0 || lastCol === 0) continue;

    // 1. Read ONLY Row 1 first to determine the exact width of actual headers
    var headerValues = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var maxHeaderCol = 0;
    for (var h = headerValues.length - 1; h >= 0; h--) {
      if (String(headerValues[h]).trim() !== "") {
        maxHeaderCol = h + 1;
        break;
      }
    }
    if (maxHeaderCol === 0) continue;

    // 2. Build the master header row from the first valid tab
    if (!headerFound) {
      var cleanHeader = ["Account"];
      for (var c = 0; c < maxHeaderCol; c++) {
        var headerText = String(headerValues[c]).trim();
        if (headerText !== "" && headerText.toLowerCase() !== "balance") {
          validColIndices.push(c);
          cleanHeader.push(headerText);
        }
      }
      csvRows.push(cleanHeader.map(formatAndEscapeCell).join(","));
      headerFound = true;
    }

    if (lastRow < 2) continue;

    // 3. Use getValues() (raw memory read, ~100x faster than getDisplayValues)
    var data = sheet.getRange(2, 1, lastRow - 1, maxHeaderCol).getValues();

    for (var r = 0; r < data.length; r++) {
      var row = data[r];
      var filteredRow = [sheetName];
      var hasData = false;

      for (var v = 0; v < validColIndices.length; v++) {
        var colIdx = validColIndices[v];
        var cellVal = (colIdx < row.length) ? row[colIdx] : "";

        if (cellVal !== "" && cellVal !== null && cellVal !== undefined) {
          hasData = true;
        }
        filteredRow.push(cellVal);
      }

      if (hasData) {
        csvRows.push(filteredRow.map(formatAndEscapeCell).join(","));
      }
    }
  }

  // Delete the legacy "All" tab if present
  var allSheet = ss.getSheetByName("All");
  if (allSheet) {
    if (ss.getSheets().length <= 1) {
      Logger.log("Cannot delete the All tab because it is the only sheet.");
      return;
    }
    ss.deleteSheet(allSheet);
  }

  if (csvRows.length === 0) {
    Logger.log("No data found in the specified source tabs.");
    return;
  }

  // Save directly to the target Google Drive folder
  var csvContent = "\uFEFF" + csvRows.join("\r\n");
  var fileName = "Combined_Accounts_" +
    Utilities.formatDate(new Date(), timeZone, "yyyy-MM-dd_HHmmss") +
    ".csv";

  var folder = DriveApp.getFolderById(targetFolderId);
  folder.createFile(fileName, csvContent, MimeType.CSV);

  Logger.log("Export complete. Saved to Registers folder: " + fileName);
}
