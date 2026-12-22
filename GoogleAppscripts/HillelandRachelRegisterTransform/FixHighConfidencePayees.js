/**
 * Normalizes high-confidence duplicate payee names across register tabs.
 *
 * SAFETY:
 *   - Set DRY_RUN = true first to preview changes in the Execution Log.
 *   - Set DRY_RUN = false when you're ready to write changes to the sheet.
 */
const CONFIG = {
  SPREADSHEET_ID: '1kAzzY0KbG5kzQl-GGOvSv15r_LhFFJyQwCKNd4ei-lo',
  DRY_RUN: true,

  // Optional: leave empty [] to scan every tab that has a "Payee" header.
  // Or list exact tab names to restrict, e.g. ['USB H&R C', 'Chase Freedom']
  TARGET_TABS: [],

  // Tabs to always skip (case-insensitive)
  EXCLUDE_TABS: ['All', 'Combined', 'Summary', 'Categories', 'Dropdowns', 'Lists'],

  // Exact header name(s) to look for (case-insensitive)
  PAYEE_HEADERS: ['payee', 'payee name', 'merchant'],

  // Maximum header row to scan (1 = first row)
  HEADER_SEARCH_ROWS: 5
};

/**
 * Map of { 'variant': 'Canonical Name' }
 * Matching is exact after .trim() (case-sensitive), so casing fixes like
 * 'AfterPay' -> 'Afterpay' are handled cleanly.
 */
const HIGH_CONFIDENCE_MAP = {
  // Casing, punctuation & spacing fixes
  'AfterPay': 'Afterpay',
  'Aldi': 'ALDI',
  'Amazon.DE': 'Amazon.de',
  'ATT.Org': 'ATT.org',
  'Auntie Annes': "Auntie Anne's",
  'Cardcash': 'CardCash',
  'City Of Evanston': 'City of Evanston',
  'Culvers': "Culver's",
  'DollarTree': 'Dollar Tree',
  'Dollartree': 'Dollar Tree',
  'Dunkin': "Dunkin'",
  'EJs Pizza': "EJ's Pizza",
  'EJs Pizzeria': "EJ's Pizzeria",
  "EJ'S Pizzeria": "EJ's Pizzeria",
  'Events.Org': 'Events.org',
  "Girl's Scouts": 'Girl Scouts',
  'Girls Scouts': 'Girl Scouts',
  "Israel Rail Modi'in": "Israel Rail - Modi'in",
  'Jakes Auto': "Jake's Auto & Tire Service",
  "Jake's Auto": "Jake's Auto & Tire Service",
  "Jake's Auto and Tire": "Jake's Auto & Tire Service",
  'Jakes Auto and Tire': "Jake's Auto & Tire Service",
  "Jake's Auto & Tire Servic": "Jake's Auto & Tire Service",
  "Jake's Auto and Tire Service": "Jake's Auto & Tire Service",
  "Jake's Auto and Tie": "Jake's Auto & Tire Service",
  'Jakes Auto and Fire': "Jake's Auto & Tire Service",
  'Jets Pizza': "Jet's Pizza",
  'Kenny The Cleaners': 'Kenny the Cleaners',
  'Kenny the  Kleaners': 'Kenny the Kleaners',
  "KOHL's": "Kohl's",
  "Little Caesar's": 'Little Caesars',
  'Marianos': "Mariano's",
  'Market Place On Oakton': 'Market Place on Oakton',
  'Village market Place': 'Village Market Place',
  'McDonalds': "McDonald's",
  "McDonals's": "McDonald's",
  "Menard's": 'Menards',
  'MLB.tv': 'MLB.TV',
  'No Shame on U': 'No Shame On U',
  "Popeye's": 'Popeyes',
  'Putt shack': 'Putt Shack',
  'Rda Books': 'RDA Books',
  'Readers Digest': "Reader's Digest",
  'Rosenblums': "Rosenblum's",
  'Snk Skokie': 'SNK Skokie',
  'Spothero': 'SpotHero',
  'Sq mwba': 'SQ *MWBA',
  "Starbuck's": 'Starbucks',
  'SVAJ.Org': 'SVAJ.org',
  'USB CC 3574': 'USB CC - 3574',
  'VOID': 'Void',
  'Wal-mart': 'Walmart',
  'Wal-Mart': 'Walmart',
  "Walgreen's": 'Walgreens',
  'WhatNot': 'Whatnot',
  'WIlliam Morris': 'William Morris',
  'Windy CIty Bulls': 'Windy City Bulls',
  'WingStop': 'Wingstop',
  'Zalmans': "Zalman's",
  'Rochelle Zelle': 'Rochelle Zell'
};

/**
 * Adds a custom menu when the spreadsheet opens.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Register Cleanup')
    .addItem('Dry Run (Preview Payee Merges)', 'previewPayeeMerges')
    .addItem('Apply Payee Merges', 'applyPayeeMerges')
    .addToUi();
}

function previewPayeeMerges() {
  runPayeeCleanup_(true);
}

function applyPayeeMerges() {
  runPayeeCleanup_(false);
}

/**
 * Entry point if running directly from the Apps Script editor.
 * Uses CONFIG.DRY_RUN.
 */
function fixHighConfidencePayees() {
  runPayeeCleanup_(CONFIG.DRY_RUN);
}

function runPayeeCleanup_(dryRun) {
  const ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheets = ss.getSheets();
  const targetSet = new Set(CONFIG.TARGET_TABS.map(s => s.trim().toLowerCase()));
  const excludeSet = new Set(CONFIG.EXCLUDE_TABS.map(s => s.trim().toLowerCase()));
  const headerSet = new Set(CONFIG.PAYEE_HEADERS.map(h => h.trim().toLowerCase()));

  let totalChanges = 0;
  const perTabSummary = [];

  for (const sheet of sheets) {
    const tabName = sheet.getName();
    const tabKey = tabName.trim().toLowerCase();

    if (targetSet.size > 0 && !targetSet.has(tabKey)) continue;
    if (excludeSet.has(tabKey)) continue;

    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) continue;

    // Locate the Payee column in the first HEADER_SEARCH_ROWS rows
    const headerRowsCount = Math.min(CONFIG.HEADER_SEARCH_ROWS, lastRow);
    const headerValues = sheet.getRange(1, 1, headerRowsCount, lastCol).getDisplayValues();
    let headerRowIdx = -1;
    let payeeColIdx = -1;

    outer:
    for (let r = 0; r < headerValues.length; r++) {
      for (let c = 0; c < headerValues[r].length; c++) {
        const cell = headerValues[r][c].trim().toLowerCase();
        if (headerSet.has(cell)) {
          headerRowIdx = r;
          payeeColIdx = c;
          break outer;
        }
      }
    }

    if (payeeColIdx === -1) continue;

    const dataStartRow = headerRowIdx + 2; // 1-based row after header
    const numDataRows = lastRow - headerRowIdx - 1;
    if (numDataRows <= 0) continue;

    const range = sheet.getRange(dataStartRow, payeeColIdx + 1, numDataRows, 1);
    const values = range.getValues();
    let tabChanges = 0;

    for (let i = 0; i < values.length; i++) {
      const raw = values[i][0];
      if (typeof raw !== 'string') continue;

      const trimmed = raw.trim();
      const mapped = Object.prototype.hasOwnProperty.call(HIGH_CONFIDENCE_MAP, trimmed)
        ? HIGH_CONFIDENCE_MAP[trimmed]
        : trimmed;

      // Update if either mapped to a canonical name OR had leading/trailing whitespace
      if (mapped !== raw) {
        const sheetRow = dataStartRow + i;
        Logger.log(
          `${dryRun ? '[DRY RUN] ' : '[UPDATED] '}${tabName} (Row ${sheetRow}): "${raw}" -> "${mapped}"`
        );
        values[i][0] = mapped;
        tabChanges++;
      }
    }

    if (tabChanges > 0) {
      if (!dryRun) {
        range.setValues(values);
      }
      totalChanges += tabChanges;
      perTabSummary.push(`${tabName}: ${tabChanges}`);
    }
  }

  const modeLabel = dryRun ? 'DRY RUN COMPLETE (no cells changed)' : 'CLEANUP COMPLETE';
  const summaryMsg = totalChanges > 0
    ? `${modeLabel}\nTotal changes: ${totalChanges}\n\n${perTabSummary.join('\n')}`
    : `${modeLabel}\nNo matching payee variants found.`;

  Logger.log(summaryMsg);
  try {
    SpreadsheetApp.getUi().alert(summaryMsg);
  } catch (e) {
    // Running from editor/trigger where UI isn't available; log output is already written.
  }
}
