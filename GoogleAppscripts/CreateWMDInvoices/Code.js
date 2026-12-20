/**
 * WMD of Garbage Collection - Monthly Invoice Generator
 * Clones the master template Google Doc (preserving its Landscape page setup, header banner & corner image),
 * builds the invoice tables & payment details in the body, and saves to your target Drive folder.
 */

const CONFIG = {
  SHEET_ACCOUNTS: 'Account #',
  SHEET_REGISTER: 'Register',
  SHEET_INVOICES: 'Invoices',
  TEMPLATE_DOC_ID: '15s-PglOTitYNeccJrsPF307-vs39Rmvll5OyUFQ2djs', // Master template with Landscape setup, header banner & logo
  DEFAULT_FOLDER_ID: '1ps73jz9cENflk8-JrtYYwhFUCwwmTNE1',         // Target Drive folder for generated invoices
  SKIP_ACCOUNT_NUMBERS: [0], // Account #0 (Morris household) is excluded from billing
  PAYMENT_METHODS: [
    'Cash',
    'Check - Make payable to “Hillel Morris” - Please put in the memo “WMD of Trash”',
    'Zelle - Use cell phone number 773-490-3384 - Please put in the comment “WMD of Trash”',
    'Venmo - Send to @Hillel-Morris - Please put in the memo “WMD of Trash”'
  ],
  SUPPORT_TEXT: 'Customer Support: Please contact us at (773) 862-0835 and ask for Mr. William Morris, CEO of William Morris Industries'
};

/**
 * Adds the custom "WMD Billing" menu when the spreadsheet opens.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('WMD Billing')
    .addItem('Generate Monthly Invoices', 'promptAndGenerateInvoices')
    .addToUi();
}

/**
 * Opens the sidebar UI inside the Google Sheet.
 */
function promptAndGenerateInvoices() {
  const html = HtmlService.createHtmlOutputFromFile('Sidebar')
    .setTitle('WMD Monthly Invoicing');
  SpreadsheetApp.getUi().showSidebar(html);
}

/**
 * Called by the Sidebar "Generate Invoices" button.
 */
function runFromSidebar(payload) {
  const startDate = parseIsoDate_(payload.startDate);
  const endDate = parseIsoDate_(payload.endDate);
  const billedDate = parseIsoDate_(payload.billedDate);
  const dueDate = parseIsoDate_(payload.dueDate);

  const createdDocs = generateInvoicesForPeriod_(startDate, endDate, billedDate, dueDate);

  if (createdDocs.length === 0) {
    return 'No billable service rows found in that date range.';
  }

  return `Created ${createdDocs.length} invoice(s) in your target folder:\n\n` +
    createdDocs
      .map(d => `• ${d.customerName} (Acct #${d.accountNum}, Inv #${d.invoiceNum}): $${d.total.toFixed(2)}`)
      .join('\n');
}

/**
 * Core invoice generation logic.
 */
function generateInvoicesForPeriod_(startDate, endDate, billedDate, dueDate) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const accountSheet = ss.getSheetByName(CONFIG.SHEET_ACCOUNTS);
  const registerSheet = ss.getSheetByName(CONFIG.SHEET_REGISTER);
  const invoicesSheet = ss.getSheetByName(CONFIG.SHEET_INVOICES);

  // 1. Load Accounts
  const accountData = accountSheet.getDataRange().getValues();
  const accountsById = {};
  for (let i = 1; i < accountData.length; i++) {
    const row = accountData[i];
    const acctNum = Number(row[0]);
    if (isNaN(acctNum) || row[0] === '') continue;

    accountsById[acctNum] = {
      accountNum: acctNum,
      customerName: String(row[1]).trim(),
      address1: String(row[2]).trim(),
      city: String(row[3]).trim(),
      state: String(row[4]).trim(),
      zip: String(row[5]).trim(),
      status: String(row[6]).trim(),
      paidUntil: row[8] instanceof Date ? normalizeDate_(row[8]) : parseUserDate_(String(row[8]).trim())
    };
  }

  // 2. Scan Register for historical max Invoice # per account & target period rows
  const regRange = registerSheet.getDataRange();
  const regValues = regRange.getValues();
  const maxInvoiceByAcct = {};
  const rowsByAcct = {};

  const normStart = normalizeDate_(startDate);
  const normEnd = normalizeDate_(endDate);

  for (let r = 1; r < regValues.length; r++) {
    const row = regValues[r];
    const acctNum = Number(row[0]);
    if (isNaN(acctNum) || row[0] === '') continue;

    const existingInv = Number(row[8]);
    if (!isNaN(existingInv) && existingInv > 0) {
      maxInvoiceByAcct[acctNum] = Math.max(maxInvoiceByAcct[acctNum] || 0, existingInv);
    }

    const serviceDate = parseServiceDate_(row[2]) || parseServiceDate_(row[3]);
    if (!serviceDate) continue;

    const normService = normalizeDate_(serviceDate);
    if (normService >= normStart && normService <= normEnd) {
      if (!rowsByAcct[acctNum]) rowsByAcct[acctNum] = [];
      rowsByAcct[acctNum].push({
        rowIndex: r + 1,
        garbageOut: formatServiceCell_(row[2]),
        garbageIn: formatServiceCell_(row[3]),
        recyclingOut: formatServiceCell_(row[4]),
        recyclingIn: formatServiceCell_(row[5]),
        charge: Number(row[6]) || 0,
        billed: row[7],
        invoiceNum: existingInv > 0 ? existingInv : null
      });
    }
  }

  // 3. Target folder & template file
  const folderId = extractDriveId_(CONFIG.DEFAULT_FOLDER_ID);
  const templateId = extractDriveId_(CONFIG.TEMPLATE_DOC_ID);

  const targetFolder = folderId
    ? DriveApp.getFolderById(folderId)
    : DriveApp.getRootFolder();
  const templateFile = DriveApp.getFileById(templateId);

  const createdDocs = [];

  // 4. Clone template and populate for each eligible active client
  Object.keys(rowsByAcct)
    .map(Number)
    .sort((a, b) => a - b)
    .forEach(acctNum => {
      if (CONFIG.SKIP_ACCOUNT_NUMBERS.includes(acctNum)) return;

      const acct = accountsById[acctNum];
      if (!acct || acct.status.toLowerCase() !== 'active') return;

      // Skip if client is prepaid through the end of this billing period
      if (acct.paidUntil && acct.paidUntil >= normEnd) {
        markNonBillableRows_(registerSheet, rowsByAcct[acctNum]);
        return;
      }

      const items = rowsByAcct[acctNum];
      const totalOwed = items.reduce((sum, item) => sum + item.charge, 0);
      if (totalOwed <= 0) return;

      const assignedInvNum = items[0].invoiceNum || ((maxInvoiceByAcct[acctNum] || 0) + 1);

      // Update Register rows if any were still unbilled
      items.forEach(item => {
        if (!item.billed || !item.invoiceNum) {
          registerSheet.getRange(item.rowIndex, 8).setValue(billedDate);
          registerSheet.getRange(item.rowIndex, 9).setValue(assignedInvNum);
          registerSheet.getRange(item.rowIndex, 11).setValue(dueDate);
        }
      });

      // Log in Invoices tab if not already present
      if (invoicesSheet) {
        upsertInvoiceLog_(invoicesSheet, assignedInvNum, acct, billedDate, dueDate, items.length, totalOwed);
      }

      // Clone and populate the Google Doc invoice
      const docInfo = buildInvoiceFromTemplate_(
        templateFile,
        targetFolder,
        acct,
        assignedInvNum,
        billedDate,
        dueDate,
        items,
        totalOwed
      );

      createdDocs.push({
        accountNum: acctNum,
        customerName: acct.customerName,
        invoiceNum: assignedInvNum,
        total: totalOwed,
        url: docInfo.url
      });
    });

  return createdDocs;
}

/**
 * Clones the template (preserving Landscape orientation, header banner & logo)
 * and builds the full invoice body.
 */
function buildInvoiceFromTemplate_(templateFile, targetFolder, acct, invoiceNum, billedDate, dueDate, items, totalOwed) {
  const invStr = padZero_(invoiceNum, 5);
  const acctStr = padZero_(acct.accountNum, 5);
  const docTitle = `${acct.customerName} - Invoice ${invoiceNum} - Dated ${formatShortDate_(billedDate)}`;

  const copyFile = templateFile.makeCopy(docTitle, targetFolder);
  const doc = DocumentApp.openById(copyFile.getId());
  const body = doc.getBody();

  const tables = body.getTables();
  let infoTable = null;
  let serviceTable = null;

  for (let t = 0; t < tables.length; t++) {
    const numCols = tables[t].getRow(0).getNumCells();
    if (numCols === 2 && !infoTable) infoTable = tables[t];
    else if (numCols === 5 && !serviceTable) serviceTable = tables[t];
  }

  // --- 1. CLIENT ADDRESS & INVOICE SUMMARY TABLE (Transparent border, aligned left, unbolded, Arial 12) ---
  const clientBlock = [
    acct.customerName,
    acct.address1,
    `${acct.city} ${acct.state}, ${acct.zip}`
  ].join('\n');

  const metaBlock = [
    `Total Amount Owed: $${totalOwed.toFixed(2)}`,
    `Due Date: ${formatLongDateWithOrdinal_(dueDate)}`,
    `Invoice Number: ${invStr}`,
    `Account Number: ${acctStr}`
  ].join('\n');

  if (!infoTable) {
    infoTable = body.appendTable([[clientBlock, metaBlock]]);
  } else {
    infoTable.getCell(0, 0).setText(clientBlock);
    infoTable.getCell(0, 1).setText(metaBlock);
  }

  // Make the outer/inner borders transparent
  infoTable.setBorderWidth(0);

  const leftCell = infoTable.getCell(0, 0);
  leftCell.setPaddingTop(6).setPaddingBottom(10).setPaddingLeft(0).setPaddingRight(12);
  const leftPara = leftCell.getChild(0).asParagraph();
  leftPara.setAlignment(DocumentApp.HorizontalAlignment.LEFT);
  leftPara.editAsText().setBold(false).setFontFamily('Arial').setFontSize(12);

  const rightCell = infoTable.getCell(0, 1);
  rightCell.setPaddingTop(6).setPaddingBottom(10).setPaddingLeft(120).setPaddingRight(0);
  const rightPara = rightCell.getChild(0).asParagraph();
  rightPara.setAlignment(DocumentApp.HorizontalAlignment.LEFT);
  rightPara.editAsText().setBold(false).setFontFamily('Arial').setFontSize(12);

  // --- 2. WEEKLY SERVICE LINE ITEMS TABLE ---
  const tableRows = [
    [
      'Brought Garbage to the Curb',
      'Brought Garbage back from Curb',
      'Brought Recycling to Curb',
      'Brought Recycling back from Curb',
      'Amount'
    ]
  ];

  items.forEach(item => {
    tableRows.push([
      item.garbageOut || 'N/A',
      item.garbageIn || 'N/A',
      item.recyclingOut || 'N/A',
      item.recyclingIn || 'N/A',
      `$${item.charge.toFixed(2)}`
    ]);
  });

  tableRows.push([' ', ' ', ' ', 'Total', `$${totalOwed.toFixed(2)}`]);

  if (serviceTable) {
    while (serviceTable.getNumRows() > 0) {
      serviceTable.removeRow(serviceTable.getNumRows() - 1);
    }
    tableRows.forEach(rVals => {
      const row = serviceTable.appendTableRow();
      rVals.forEach(val => row.appendTableCell(val));
    });
  } else {
    serviceTable = body.appendTable(tableRows);
    serviceTable.setBorderColor('#999999');
    serviceTable.setBorderWidth(1);
  }

  // Style header row
  const headerRow = serviceTable.getRow(0);
  for (let c = 0; c < 5; c++) {
    const cell = headerRow.getCell(c);
    cell.setBackgroundColor('#F3F4F6');
    cell.setPaddingTop(6).setPaddingBottom(6).setPaddingLeft(6).setPaddingRight(6);
    const p = cell.getChild(0).asParagraph();
    p.setAlignment(DocumentApp.HorizontalAlignment.CENTER);
    p.editAsText().setBold(true).setFontSize(10);
  }

  // Style data rows
  for (let r = 1; r < tableRows.length - 1; r++) {
    const row = serviceTable.getRow(r);
    for (let c = 0; c < 5; c++) {
      const cell = row.getCell(c);
      cell.setPaddingTop(5).setPaddingBottom(5).setPaddingLeft(6).setPaddingRight(6);
      const p = cell.getChild(0).asParagraph();
      p.setAlignment(DocumentApp.HorizontalAlignment.CENTER);
      p.editAsText().setFontSize(10);
    }
  }

  // Style Total row
  const totalRow = serviceTable.getRow(tableRows.length - 1);
  for (let c = 0; c < 5; c++) {
    const cell = totalRow.getCell(c);
    cell.setBackgroundColor('#F9FAFB');
    cell.setPaddingTop(6).setPaddingBottom(6).setPaddingLeft(6).setPaddingRight(6);
    const p = cell.getChild(0).asParagraph();
    p.setAlignment(DocumentApp.HorizontalAlignment.CENTER);
    p.editAsText().setBold(true).setFontSize(10);
  }

  // --- 3. PAYMENT METHODS & CUSTOMER SUPPORT FOOTER ---
  if (!body.getText().includes('Payments may be made by:')) {
    const payHeader = body.appendParagraph('Payments may be made by:');
    payHeader.setSpacingBefore(12);
    payHeader.editAsText().setBold(true).setFontSize(11);

    CONFIG.PAYMENT_METHODS.forEach(method => {
      const li = body.appendListItem(method);
      li.setGlyphType(DocumentApp.GlyphType.BULLET);
      li.editAsText().setFontSize(10.5);
    });

    const supportPara = body.appendParagraph(CONFIG.SUPPORT_TEXT);
    supportPara.setSpacingBefore(12);
    supportPara.editAsText().setBold(true).setFontSize(10.5);
  }

  doc.saveAndClose();
  return { id: doc.getId(), url: doc.getUrl(), title: docTitle };
}

/**
 * Marks prepaid/non-billable rows as N/A if Billed is currently blank.
 */
function markNonBillableRows_(registerSheet, items) {
  items.forEach(item => {
    if (!item.billed) {
      registerSheet.getRange(item.rowIndex, 8).setValue('N/A');
      registerSheet.getRange(item.rowIndex, 9).setValue('N/A');
    }
  });
}

/**
 * Adds a row to the Invoices tab if this Invoice # + Account # isn't already recorded.
 */
function upsertInvoiceLog_(invoicesSheet, invoiceNum, acct, billedDate, dueDate, weeksCount, totalOwed) {
  const data = invoicesSheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (Number(data[i][0]) === invoiceNum && Number(data[i][1]) === acct.accountNum) {
      return;
    }
  }
  invoicesSheet.appendRow([
    invoiceNum,
    acct.accountNum,
    acct.customerName,
    billedDate,
    dueDate,
    weeksCount,
    totalOwed,
    'Unpaid',
    ''
  ]);
}

/* ==================== ID, DATE & FORMATTING HELPERS ==================== */

function extractDriveId_(idOrUrl) {
  if (!idOrUrl) return '';
  const str = String(idOrUrl).trim();
  const match = str.match(/[-\w]{25,}/);
  return match ? match[0] : str;
}

function parseIsoDate_(isoStr) {
  const [y, m, d] = isoStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function normalizeDate_(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function parseUserDate_(str) {
  if (!str) return null;
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : normalizeDate_(parsed);
}

function parseServiceDate_(val) {
  if (!val) return null;
  if (val instanceof Date) return normalizeDate_(val);
  const str = String(val).trim();
  if (!str || str === 'N/A' || str.toLowerCase().includes('someone else')) return null;
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : normalizeDate_(parsed);
}

function formatServiceCell_(val) {
  if (!val) return 'N/A';
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'EEEE, MMMM d, yyyy');
  }
  const str = String(val).trim();
  return str || 'N/A';
}

function formatShortDate_(d) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'M/d/yyyy');
}

function formatLongDateWithOrdinal_(d) {
  const dayName = Utilities.formatDate(d, Session.getScriptTimeZone(), 'EEEE');
  const monthName = Utilities.formatDate(d, Session.getScriptTimeZone(), 'MMMM');
  const dayNum = d.getDate();
  const year = d.getFullYear();
  return `${dayName}, ${monthName} ${dayNum}${getOrdinalSuffix_(dayNum)}, ${year}`;
}

function getOrdinalSuffix_(n) {
  if (n >= 11 && n <= 13) return 'th';
  switch (n % 10) {
    case 1: return 'st';
    case 2: return 'nd';
    case 3: return 'rd';
    default: return 'th';
  }
}

function padZero_(num, size) {
  let s = String(num);
  while (s.length < size) s = '0' + s;
  return s;
}