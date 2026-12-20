/**
 * Individual Volunteer Hours Summary Emailer
 * Reads 'Form Responses 1', aggregates total hours and task entries per volunteer,
 * and sends an individualized breakdown email (or a single test email if TARGET_EMAIL is set).
 */
function sendHoursSummaryEmails() {
  // STEP 1: Configure recipient filter
  // Set TARGET_EMAIL to a specific address to send a single test email,
  // or set to null / "" to email every volunteer in the sheet.
  // var TARGET_EMAIL = "hillel.morris@gmail.com"; 
  var TARGET_EMAIL = null; 

  // STEP 2: Load spreadsheet data and timezone
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("Form Responses 1");
  var data = sheet.getDataRange().getValues();
  var tz = ss.getSpreadsheetTimeZone(); // Cache timezone once outside the loop
  
  // STEP 3: Group and sum volunteer entries by lowercase email address
  // Columns: [0] Timestamp, [1] Email Address, [2] Name, [3] Date, [4] Tasks, [5] Hours worked
  var peopleMap = {};

  for (var i = 1; i < data.length; i++) {
    var email = data[i][1] ? data[i][1].toString().trim() : "";
    var name = data[i][2] ? data[i][2].toString().trim() : "Volunteer";
    var dateVal = data[i][3];
    var task = data[i][4];
    var hours = parseFloat(data[i][5]) || 0;

    // Skip rows with no email address
    if (!email) continue;

    // If testing with TARGET_EMAIL, skip all non-matching addresses
    if (TARGET_EMAIL && email.toLowerCase() !== TARGET_EMAIL.toLowerCase()) {
      continue;
    }

    // Initialize volunteer record on first encounter
    var key = email.toLowerCase();
    if (!peopleMap[key]) {
      peopleMap[key] = {
        email: email,
        name: name,
        totalHours: 0,
        entries: []
      };
    }

    // Update name to the latest spelling in the sheet
    if (name) {
      peopleMap[key].name = name;
    }

    // Format work date cleanly for the email line item
    var formattedDate = (dateVal instanceof Date) 
      ? Utilities.formatDate(dateVal, tz, "MM/dd/yyyy") 
      : dateVal;

    // Add hours to cumulative total and append entry details
    peopleMap[key].totalHours += hours;
    peopleMap[key].entries.push({
      date: formattedDate,
      task: task,
      hours: hours
    });
  }

  // STEP 4: Exit early if no matching volunteer records were found
  if (Object.keys(peopleMap).length === 0) {
    Logger.log("No records found for target email: " + TARGET_EMAIL);
    return;
  }

  // STEP 5: Format and send an itemized summary email to each matched volunteer
  for (var key in peopleMap) {
    var person = peopleMap[key];
    var subject = "Hours Worked Summary - 8th Grade HT Class Fundraiser";
    
    var body = "Hi " + person.name + ",\n\n" +
               "Thank you for your help with the HT 8th Grade Class Fundraiser! Here is a breakdown of your recorded hours:\n\n";

    person.entries.forEach(function(entry) {
      body += "• Date: " + entry.date + " | Task: " + entry.task + " | Hours: " + entry.hours + "\n";
    });

    body += "\n----------------------------------------\n" +
            "Total Hours Worked: " + person.totalHours.toFixed(2) + " hrs\n" +
            "----------------------------------------\n\n" +
            "Please let us know if you have any questions or corrections.\n\n" +
            "Best regards,\n" +
            "Hillel Morris and Sarah Gryka\n" +
            "Co-chairs, Hillel Torah 8th Grade Hot Dog Lunch Fundraiser\n";

    MailApp.sendEmail(person.email, subject, body);
    Logger.log("Email sent to: " + person.email + " (" + person.totalHours.toFixed(2) + " hrs)");
  }
  
  // STEP 6: Log completion
  Logger.log("Execution completed successfully.");
}

/**
 * Weekly Timesheet Balance & Reconciliation Report
 * Calculates Beginning Balance + Weekly Changes = Ending Balance by volunteer,
 * updates the 'Weekly Report' tab, and emails multiple administrators.
 */
const CONFIG = {
  SOURCE_SHEET_NAME: 'Form Responses 1',
  REPORT_SHEET_NAME: 'Weekly Report',
  ADMIN_EMAILS: [
    'sarah814@gmail.com',
    'hillel.morris@gmail.com'
  ],
  EMAIL_SUBJECT_PREFIX: 'Weekly Hot Dog Fundraiser Timesheet Report'
};

function sendWeeklyTimesheetReport() {
  // STEP 1: Load source sheet and validate that data exists
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sourceSheet = ss.getSheetByName(CONFIG.SOURCE_SHEET_NAME);
  if (!sourceSheet) {
    throw new Error(`Sheet "${CONFIG.SOURCE_SHEET_NAME}" not found.`);
  }

  const data = sourceSheet.getDataRange().getValues();
  if (data.length < 2) {
    Logger.log('No data rows found.');
    return;
  }

  // STEP 2: Calculate 7-day reporting period boundaries and format date headers
  // Beginning Balance = entries submitted strictly before periodStart
  // Changes During Week = entries submitted from periodStart through now
  // Ending Balance = all entries through now (Beginning + Changes)
  const tz = ss.getSpreadsheetTimeZone();
  const now = new Date();
  const periodStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const startDateStr = Utilities.formatDate(periodStart, tz, 'M/d/yyyy');
  const endDateStr = Utilities.formatDate(now, tz, 'M/d/yyyy');

  // STEP 3: Aggregate hours by normalized email (unifying name variations like Jill vs. Jillian)
  // Columns: [0] Timestamp, [1] Email Address, [2] Name, [3] Date, [4] Tasks, [5] Hours worked
  const volunteers = {};

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const timestamp = parseDate_(row[0]);
    const rawEmail = String(row[1] || '').trim().toLowerCase();
    const rawName = String(row[2] || '').trim();
    const workDate = parseDate_(row[3]);
    const task = String(row[4] || '').trim();
    const hours = parseFloat(row[5]) || 0;

    if (!rawEmail && !rawName) continue;

    const key = rawEmail || rawName.toLowerCase();

    if (!volunteers[key]) {
      volunteers[key] = {
        name: rawName,
        email: rawEmail,
        beginningBalance: 0,
        weeklyChangeHours: 0,
        weeklyChangesList: [],
        endingBalance: 0
      };
    }

    // Keep the most recent non-empty name spelling
    if (rawName) {
      volunteers[key].name = rawName;
    }

    // Classify entry by submission Timestamp so Beginning + Changes = Ending
    if (timestamp && timestamp >= periodStart && timestamp <= now) {
      volunteers[key].weeklyChangeHours += hours;
      const workDateLabel = workDate
        ? Utilities.formatDate(workDate, tz, 'M/d')
        : 'N/A';
      volunteers[key].weeklyChangesList.push(`${workDateLabel}: +${hours}h (${task})`);
    } else if (!timestamp || timestamp < periodStart) {
      volunteers[key].beginningBalance += hours;
    }

    // Add to Ending Balance as of run date
    if (!timestamp || timestamp <= now) {
      volunteers[key].endingBalance += hours;
    }
  }

  // STEP 4: Sort volunteers alphabetically by name and compute grand totals
  const sortedList = Object.values(volunteers).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  let grandBeginning = 0;
  let grandChanges = 0;
  let grandEnding = 0;

  sortedList.forEach(v => {
    grandBeginning += v.beginningBalance;
    grandChanges += v.weeklyChangeHours;
    grandEnding += v.endingBalance;
  });

  // STEP 5: Write the updated summary table to the 'Weekly Report' sheet tab
  writeToReportSheet_(
    ss,
    sortedList,
    grandBeginning,
    grandChanges,
    grandEnding,
    startDateStr,
    endDateStr
  );

  // STEP 6: Validate administrator email list and send the HTML report email
  const recipients = CONFIG.ADMIN_EMAILS
    .map(e => String(e || '').trim())
    .filter(e => e.length > 0)
    .join(',');

  if (!recipients) {
    throw new Error('No valid administrator email addresses configured in CONFIG.ADMIN_EMAILS.');
  }

  const htmlBody = buildHtmlEmail_(
    sortedList,
    grandBeginning,
    grandChanges,
    grandEnding,
    startDateStr,
    endDateStr,
    ss.getUrl()
  );

  MailApp.sendEmail({
    to: recipients,
    subject: `${CONFIG.EMAIL_SUBJECT_PREFIX} (${startDateStr} – ${endDateStr})`,
    htmlBody: htmlBody
  });
}

/**
 * Helper: Writes the reconciliation summary table to the 'Weekly Report' tab.
 */
function writeToReportSheet_(ss, list, grandBeginning, grandChanges, grandEnding, startDateStr, endDateStr) {
  // Step 1: Locate or create the 'Weekly Report' tab
  let reportSheet = ss.getSheetByName(CONFIG.REPORT_SHEET_NAME);
  if (!reportSheet) {
    reportSheet = ss.insertSheet(CONFIG.REPORT_SHEET_NAME);
  }

  // Step 2: Clear columns A:F so existing scratch formulas in Z:AD remain untouched
  reportSheet.getRange('A1:F100').clearContent();

  // Step 3: Write report title, subtitle, and styled column headers
  const tz = ss.getSpreadsheetTimeZone();
  const subtitle = `Reporting Period: ${startDateStr} – ${endDateStr} | Generated: ${Utilities.formatDate(new Date(), tz, 'M/d/yyyy h:mm a')}`;

  reportSheet.getRange('A1').setValue('Weekly Volunteer Hours Report').setFontWeight('bold').setFontSize(13);
  reportSheet.getRange('A2').setValue(subtitle).setFontStyle('italic');

  const headers = [
    'Name',
    'Email Address',
    `Beginning Balance as of ${startDateStr}`,
    'Changes Made During Week (Hours)',
    'Changes Made During Week (Details)',
    `Ending Balance as of ${endDateStr}`
  ];

  const headerRange = reportSheet.getRange(4, 1, 1, headers.length);
  headerRange.setValues([headers])
    .setFontWeight('bold')
    .setBackground('#1f4e78')
    .setFontColor('#ffffff');

  // Step 4: Populate volunteer rows and append the grand total row
  if (list.length > 0) {
    const rows = list.map(v => [
      v.name,
      v.email,
      round2_(v.beginningBalance),
      round2_(v.weeklyChangeHours),
      v.weeklyChangesList.length > 0 ? v.weeklyChangesList.join('; ') : 'No changes',
      round2_(v.endingBalance)
    ]);

    reportSheet.getRange(5, 1, rows.length, headers.length).setValues(rows);

    const totalRowIdx = 5 + rows.length;
    const totalRow = [
      'TOTAL',
      '',
      round2_(grandBeginning),
      round2_(grandChanges),
      '',
      round2_(grandEnding)
    ];
    reportSheet.getRange(totalRowIdx, 1, 1, headers.length)
      .setValues([totalRow])
      .setFontWeight('bold')
      .setBackground('#e8eef5');
  }

  // Step 5: Auto-fit column widths
  reportSheet.autoResizeColumns(1, headers.length);
}

/**
 * Helper: Builds the formatted HTML email body with dynamic date headers.
 */
function buildHtmlEmail_(list, grandBeginning, grandChanges, grandEnding, startDateStr, endDateStr, sheetUrl) {
  // Build table rows for each volunteer
  const rowsHtml = list.map(v => {
    const changeDetails = v.weeklyChangesList.length > 0
      ? `<br><span style="font-size:11px; color:#555;">${v.weeklyChangesList.join('<br>')}</span>`
      : '';
    const changeDisplay = v.weeklyChangeHours !== 0
      ? `<strong>${v.weeklyChangeHours > 0 ? '+' : ''}${round2_(v.weeklyChangeHours)}</strong>${changeDetails}`
      : '0';

    return `
      <tr>
        <td style="padding:8px; border:1px solid #ddd;">${escapeHtml_(v.name)}</td>
        <td style="padding:8px; border:1px solid #ddd; text-align:right;">${round2_(v.beginningBalance)}</td>
        <td style="padding:8px; border:1px solid #ddd; text-align:left;">${changeDisplay}</td>
        <td style="padding:8px; border:1px solid #ddd; text-align:right; font-weight:bold;">${round2_(v.endingBalance)}</td>
      </tr>
    `;
  }).join('');

  // Return complete HTML email wrapper with header, table, footer totals, and sheet link
  return `
    <div style="font-family: Arial, sans-serif; color: #222; max-width: 780px;">
      <h2 style="color: #1f4e78; margin-bottom: 4px;">Weekly Volunteer Hours Report</h2>
      <p style="margin-top: 0; color: #555;">
        <strong>Period Covered:</strong> ${startDateStr} – ${endDateStr}
      </p>
      <table style="border-collapse: collapse; width: 100%; font-size: 13px;">
        <thead>
          <tr style="background-color: #1f4e78; color: #ffffff;">
            <th style="padding:10px 8px; border:1px solid #ddd; text-align:left;">Name</th>
            <th style="padding:10px 8px; border:1px solid #ddd; text-align:right;">Beginning Balance as of ${startDateStr}</th>
            <th style="padding:10px 8px; border:1px solid #ddd; text-align:left;">Changes Made During Week</th>
            <th style="padding:10px 8px; border:1px solid #ddd; text-align:right;">Ending Balance as of ${endDateStr}</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
        <tfoot>
          <tr style="background-color: #e8eef5; font-weight: bold;">
            <td style="padding:10px 8px; border:1px solid #ddd;">TOTAL</td>
            <td style="padding:10px 8px; border:1px solid #ddd; text-align:right;">${round2_(grandBeginning)}</td>
            <td style="padding:10px 8px; border:1px solid #ddd; text-align:left;">${grandChanges > 0 ? '+' : ''}${round2_(grandChanges)} hrs</td>
            <td style="padding:10px 8px; border:1px solid #ddd; text-align:right;">${round2_(grandEnding)}</td>
          </tr>
        </tfoot>
      </table>
      <p style="font-size: 12px; color: #666; margin-top: 16px;">
        View the full spreadsheet: <a href="${sheetUrl}">HT Class of 2027-2028 Hot Dog Fund Raiser Timesheet</a>
      </p>
    </div>
  `;
}

/**
 * Helper: Safely converts Date objects or date strings into valid Date instances.
 */
function parseDate_(val) {
  if (val instanceof Date && !isNaN(val)) return val;
  if (!val) return null;
  const parsed = new Date(val);
  return isNaN(parsed) ? null : parsed;
}

/**
 * Helper: Rounds numbers to 2 decimal places to avoid floating-point drift.
 */
function round2_(num) {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Helper: Escapes HTML special characters in user-entered text.
 */
function escapeHtml_(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}