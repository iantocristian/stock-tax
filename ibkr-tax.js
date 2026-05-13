'use strict';

const fs = require('fs');
const path = require('path');
const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');

const argv = yargs(hideBin(process.argv)).options({
  i: { type: 'string', demandOption: true, alias: 'inputfile', describe: 'Path to IBKR CSV export (may contain multiple sections)' },
  r: { type: 'string', demandOption: true, alias: 'ratesfile', describe: 'Path to BNR rates CSV (Date, EUR/RON, USD/RON, ...)' },
  o: { type: 'string', default: 'audit.csv', alias: 'auditfile', describe: 'Path to audit output CSV' },
  d: { type: 'string', default: 'du-summary.csv', alias: 'dufile', describe: 'Path to DU summary output CSV' },
  y: { type: 'number', alias: 'year', describe: 'Filter to a specific tax year (default: all years)' },
}).argv;

// ─── Constants ───────────────────────────────────────────────────────────────

const INCOME_TYPE = 'transfer_titluri_si_instrumente_financiare';
const EXCEL_EPOCH = new Date(1899, 11, 30); // Excel serial date epoch

const TRADES_HEADERS = [
  'CurrencyPrimary', 'AssetClass', 'Symbol', 'Description', 'ListingExchange',
  'UnderlyingSymbol', 'UnderlyingListingExchange', 'Issuer', 'IssuerCountryCode',
  'DateTime', 'Put/Call', 'TradeDate', 'TransactionType', 'Exchange', 'Proceeds',
  'Taxes', 'IBCommission', 'IBCommissionCurrency', 'NetCash', 'CostBasis',
  'FifoPnlRealized', 'MtmPnl', 'Buy/Sell', 'OrderTime',
];

const DIVIDEND_HEADERS_PREFIX = ['CurrencyPrimary', 'FXRateToBase', 'Symbol', 'Description', 'ListingExchange'];

const CORP_ACTION_HEADERS_PREFIX = ['ClientAccountID', 'AccountAlias', 'Model', 'CurrencyPrimary', 'FXRateToBase', 'AssetClass'];

// ─── Date parsing ────────────────────────────────────────────────────────────

function excelSerialToDate(serial) {
  const days = Math.floor(serial);
  const ms = days * 86400000;
  return new Date(EXCEL_EPOCH.getTime() + ms);
}

function parseTradeDate(raw) {
  if (!raw) return null;
  const s = raw.trim().replace(/^"|"$/g, '');

  // Excel serial number (e.g. "45370" or "45370.14964")
  if (/^\d{4,6}(\.\d+)?$/.test(s)) {
    return excelSerialToDate(parseFloat(s));
  }
  // ISO format: 2025-09-26 or 2025-09-26 05:54:04
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return new Date(s);
  }
  // US-style: M/D/YY or MM/DD/YY
  const usMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (usMatch) {
    let yr = parseInt(usMatch[3], 10);
    if (yr < 100) yr += 2000;
    return new Date(yr, parseInt(usMatch[1], 10) - 1, parseInt(usMatch[2], 10));
  }
  return null;
}

function formatDate(d) {
  if (!d) return '';
  return d.toISOString().slice(0, 10);
}

// ─── CSV section splitter ────────────────────────────────────────────────────

function splitSections(raw) {
  const lines = raw.split(/\r?\n/).filter(l => l.trim() !== '');
  const sections = { trades: [], corpActions: [], dividends: [] };
  let currentSection = null;
  let currentHeaders = null;

  for (const line of lines) {
    const clean = line.replace(/^"|"$/g, '');
    const firstFields = clean.split(',').slice(0, 6).map(f => f.replace(/^"|"$/g, '').trim());

    if (firstFields[0] === 'CurrencyPrimary' && firstFields[1] === 'AssetClass') {
      currentSection = 'trades';
      currentHeaders = parseCSVLine(line);
      continue;
    }
    if (firstFields[0] === 'ClientAccountID' || (firstFields[0] === 'CurrencyPrimary' && firstFields[1] === 'FXRateToBase' && firstFields[5] !== 'UnderlyingSymbol')) {
      // Detect corp-actions vs dividends by checking header shape
      if (firstFields.includes('ActionDescription') || firstFields.includes('FifoPnlRealized')) {
        currentSection = 'corpActions';
      } else {
        // Could be dividends or corp actions — check for dividend-specific columns
        if (line.includes('GrossAmount') || line.includes('NetAmount') || line.includes('Tax')) {
          currentSection = 'dividends';
        } else {
          currentSection = 'corpActions';
        }
      }
      currentHeaders = parseCSVLine(line);
      continue;
    }

    if (!currentSection || !currentHeaders) continue;

    const values = parseCSVLine(line);
    if (values.length < 3) continue;

    const row = {};
    currentHeaders.forEach((h, idx) => {
      row[h] = values[idx] !== undefined ? values[idx] : '';
    });
    sections[currentSection].push(row);
  }

  return sections;
}

function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

// ─── BNR rates ───────────────────────────────────────────────────────────────

function loadRates(filepath) {
  const raw = fs.readFileSync(filepath, 'utf-8');
  const lines = raw.split(/\r?\n/).filter(l => l.trim());
  const headers = parseCSVLine(lines[0]);

  const currencyColumns = {};
  for (const h of headers) {
    const m = h.match(/^(\w+)\/RON$/);
    if (m) currencyColumns[m[1]] = h;
  }

  const dailyRates = {}; // { currency: { 'YYYY-MM-DD': rate } }
  const yearlyTotals = {}; // { currency: { year: { sum, count } } }

  for (let i = 1; i < lines.length; i++) {
    const vals = parseCSVLine(lines[i]);
    const dateIdx = headers.indexOf('Date');
    const date = vals[dateIdx];
    if (!date) continue;
    const year = date.slice(0, 4);

    for (const [currency, colName] of Object.entries(currencyColumns)) {
      const idx = headers.indexOf(colName);
      const rate = parseFloat(vals[idx]);
      if (isNaN(rate)) continue;

      if (!dailyRates[currency]) dailyRates[currency] = {};
      dailyRates[currency][date] = rate;

      if (!yearlyTotals[currency]) yearlyTotals[currency] = {};
      if (!yearlyTotals[currency][year]) yearlyTotals[currency][year] = { sum: 0, count: 0 };
      yearlyTotals[currency][year].sum += rate;
      yearlyTotals[currency][year].count += 1;
    }
  }

  const annualAverages = {};
  for (const [currency, years] of Object.entries(yearlyTotals)) {
    annualAverages[currency] = {};
    for (const [year, { sum, count }] of Object.entries(years)) {
      annualAverages[currency][year] = sum / count;
    }
  }

  return { dailyRates, annualAverages, supportedCurrencies: Object.keys(currencyColumns) };
}

// ─── Option event classification ─────────────────────────────────────────────

function classifyOptionEvent(row) {
  const txType = row['TransactionType'] || '';
  const buySell = row['Buy/Sell'] || '';
  const proceeds = parseFloat(row['Proceeds']) || 0;
  const costBasis = parseFloat(row['CostBasis']) || 0;
  const fifo = parseFloat(row['FifoPnlRealized']) || 0;

  if (txType === 'BookTrade' && proceeds === 0 && costBasis !== 0) {
    if (fifo !== 0) return 'expiry';
    return 'assignment_exercise';
  }
  if (txType === 'BookTrade' && proceeds === 0 && costBasis === 0) {
    return 'assignment_exercise';
  }

  if (buySell === 'BUY') return 'close_short';
  if (buySell === 'SELL') {
    if (proceeds !== 0) return 'close_long';
    return 'expiry';
  }

  return 'unknown';
}

// ─── Country resolution ─────────────────────────────────────────────────────

function resolveCountry(row, overrides) {
  const symbol = row['Symbol'] || '';
  const assetClass = row['AssetClass'] || '';
  const underlying = row['UnderlyingSymbol'] || '';

  const key = `${symbol}|${assetClass}`;
  if (overrides[key]) return overrides[key];

  if (row['IssuerCountryCode']) return row['IssuerCountryCode'];

  // For options, try to derive from underlying
  if (assetClass === 'OPT' && underlying) {
    const underKey = `${underlying}|STK`;
    if (overrides[underKey]) return overrides[underKey];
  }

  return 'UNKNOWN';
}

function loadCountryOverrides(filepath) {
  const overrides = {};
  if (!filepath || !fs.existsSync(filepath)) return overrides;
  const raw = fs.readFileSync(filepath, 'utf-8');
  const lines = raw.split(/\r?\n/).filter(l => l.trim());
  for (let i = 1; i < lines.length; i++) {
    const parts = parseCSVLine(lines[i]);
    if (parts.length >= 3 && parts[2]) {
      overrides[`${parts[0]}|${parts[1]}`] = parts[2];
    }
  }
  return overrides;
}

// ─── Core processing ────────────────────────────────────────────────────────

function processTrades(tradeRows, rates, countryOverrides, filterYear) {
  const auditRows = [];
  const summary = {}; // summary[year][country][currency][assetClass] = { gain, foreignTax }
  const warnings = [];

  for (const row of tradeRows) {
    const assetClass = row['AssetClass'];
    if (assetClass !== 'STK' && assetClass !== 'OPT') continue;

    const currency = row['CurrencyPrimary'];
    const fifo = parseFloat(row['FifoPnlRealized']) || 0;
    const foreignTax = Math.abs(parseFloat(row['Taxes']) || 0);
    const tradeDate = parseTradeDate(row['TradeDate']);
    if (!tradeDate) {
      warnings.push(`Unparseable TradeDate: ${row['TradeDate']} for ${row['Symbol']}`);
      continue;
    }

    const year = tradeDate.getFullYear();
    if (filterYear && year !== filterYear) continue;

    let optionEventType = '';

    if (assetClass === 'STK') {
      if (row['Buy/Sell'] !== 'SELL') continue;
    } else if (assetClass === 'OPT') {
      optionEventType = classifyOptionEvent(row);
      if (fifo === 0 && optionEventType !== 'expiry') {
        if (optionEventType === 'assignment_exercise') {
          warnings.push(`Assignment/exercise flagged for manual review: ${row['Symbol']} on ${formatDate(tradeDate)}`);
        }
        continue;
      }
    }

    const country = resolveCountry(row, countryOverrides);
    if (country === 'UNKNOWN') {
      warnings.push(`Missing country for ${row['Symbol']} (${assetClass})`);
    }

    // Aggregate
    if (!summary[year]) summary[year] = {};
    if (!summary[year][country]) summary[year][country] = {};
    if (!summary[year][country][currency]) summary[year][country][currency] = {};
    if (!summary[year][country][currency][assetClass]) {
      summary[year][country][currency][assetClass] = { gain: 0, foreignTax: 0 };
    }
    summary[year][country][currency][assetClass].gain += fifo;
    summary[year][country][currency][assetClass].foreignTax += foreignTax;

    auditRows.push({
      year,
      tradeDate: formatDate(tradeDate),
      symbol: row['Symbol'],
      description: row['Description'] || '',
      assetClass,
      optionEventType,
      putCall: row['Put/Call'] || '',
      buySell: row['Buy/Sell'] || '',
      transactionType: row['TransactionType'] || '',
      currency,
      country,
      proceeds: parseFloat(row['Proceeds']) || 0,
      costBasis: parseFloat(row['CostBasis']) || 0,
      fifoPnl: fifo,
      foreignTax,
      ibCommission: parseFloat(row['IBCommission']) || 0,
    });
  }

  return { auditRows, summary, warnings };
}

// ─── DU summary builder ─────────────────────────────────────────────────────

function buildDUSummary(summary, rates) {
  const duRows = [];
  const conversionWarnings = [];

  for (const [year, countries] of Object.entries(summary)) {
    for (const [country, currencies] of Object.entries(countries)) {
      let totalRON = 0;

      for (const [currency, assetClasses] of Object.entries(currencies)) {
        for (const [assetClass, { gain, foreignTax }] of Object.entries(assetClasses)) {
          let avgRate = 1;
          if (currency === 'RON') {
            avgRate = 1;
          } else if (rates.annualAverages[currency] && rates.annualAverages[currency][year]) {
            avgRate = rates.annualAverages[currency][year];
          } else {
            conversionWarnings.push(`No BNR annual average for ${currency} in ${year} — using 0`);
            avgRate = 0;
          }
          totalRON += gain * avgRate;
        }
      }

      duRows.push({
        year: parseInt(year),
        country,
        incomeType: INCOME_TYPE,
        ronAnnualNet: round2(totalRON),
      });
    }
  }

  duRows.sort((a, b) => a.year - b.year || a.country.localeCompare(b.country));
  return { duRows, conversionWarnings };
}

// ─── Audit detail builder with BNR rates ─────────────────────────────────────

function enrichAuditRows(auditRows, rates) {
  const enrichWarnings = [];

  for (const row of auditRows) {
    const currency = row.currency;
    const year = String(row.year);

    if (currency === 'RON') {
      row.bnrAnnualAvg = 1;
      row.fifoPnlRON = row.fifoPnl;
    } else if (rates.annualAverages[currency] && rates.annualAverages[currency][year]) {
      row.bnrAnnualAvg = rates.annualAverages[currency][year];
      row.fifoPnlRON = round2(row.fifoPnl * row.bnrAnnualAvg);
    } else {
      row.bnrAnnualAvg = 0;
      row.fifoPnlRON = 0;
      enrichWarnings.push(`No BNR rate for ${currency}/${year} on row ${row.symbol} ${row.tradeDate}`);
    }
  }

  return enrichWarnings;
}

// ─── Validation checks ──────────────────────────────────────────────────────

function runChecks(tradeRows, auditRows, summary) {
  const checks = [];

  // STK realized total from script vs sum of SELL rows in CSV
  const csvStkSellPnl = tradeRows
    .filter(r => r['AssetClass'] === 'STK' && r['Buy/Sell'] === 'SELL')
    .reduce((sum, r) => sum + (parseFloat(r['FifoPnlRealized']) || 0), 0);

  const scriptStkPnl = auditRows
    .filter(r => r.assetClass === 'STK')
    .reduce((sum, r) => sum + r.fifoPnl, 0);

  const stkDiff = Math.abs(csvStkSellPnl - scriptStkPnl);
  checks.push({
    check: 'STK realized total',
    csvTotal: round2(csvStkSellPnl),
    scriptTotal: round2(scriptStkPnl),
    diff: round2(stkDiff),
    pass: stkDiff < 0.01,
  });

  // OPT realized total
  const csvOptPnl = tradeRows
    .filter(r => r['AssetClass'] === 'OPT')
    .reduce((sum, r) => sum + (parseFloat(r['FifoPnlRealized']) || 0), 0);

  const scriptOptPnl = auditRows
    .filter(r => r.assetClass === 'OPT')
    .reduce((sum, r) => sum + r.fifoPnl, 0);

  const optDiff = Math.abs(csvOptPnl - scriptOptPnl);
  checks.push({
    check: 'OPT realized total',
    csvTotal: round2(csvOptPnl),
    scriptTotal: round2(scriptOptPnl),
    diff: round2(optDiff),
    pass: optDiff < 0.01,
  });

  // Missing countries
  const missingCountry = auditRows.filter(r => r.country === 'UNKNOWN');
  checks.push({
    check: 'Rows with missing country',
    count: missingCountry.length,
    pass: missingCountry.length === 0,
  });

  // Missing currencies
  const emptyCurrency = auditRows.filter(r => !r.currency);
  checks.push({
    check: 'Rows with missing currency',
    count: emptyCurrency.length,
    pass: emptyCurrency.length === 0,
  });

  // Unknown option events
  const unknownOpt = auditRows.filter(r => r.assetClass === 'OPT' && r.optionEventType === 'unknown');
  checks.push({
    check: 'OPT rows with unknown event type',
    count: unknownOpt.length,
    pass: unknownOpt.length === 0,
  });

  return checks;
}

// ─── Output writers ──────────────────────────────────────────────────────────

async function writeAuditCSV(rows, filepath) {
  const writer = createCsvWriter({
    path: filepath,
    header: [
      { id: 'year', title: 'Year' },
      { id: 'tradeDate', title: 'TradeDate' },
      { id: 'symbol', title: 'Symbol' },
      { id: 'description', title: 'Description' },
      { id: 'assetClass', title: 'AssetClass' },
      { id: 'optionEventType', title: 'OptionEventType' },
      { id: 'putCall', title: 'Put/Call' },
      { id: 'buySell', title: 'Buy/Sell' },
      { id: 'transactionType', title: 'TransactionType' },
      { id: 'currency', title: 'Currency' },
      { id: 'country', title: 'Country' },
      { id: 'proceeds', title: 'Proceeds' },
      { id: 'costBasis', title: 'CostBasis' },
      { id: 'fifoPnl', title: 'FifoPnlRealized' },
      { id: 'foreignTax', title: 'ForeignTax' },
      { id: 'ibCommission', title: 'IBCommission' },
      { id: 'bnrAnnualAvg', title: 'BNR_AnnualAvg' },
      { id: 'fifoPnlRON', title: 'FifoPnl_RON' },
    ],
  });
  await writer.writeRecords(rows);
}

async function writeDUCSV(rows, filepath) {
  const writer = createCsvWriter({
    path: filepath,
    header: [
      { id: 'year', title: 'Year' },
      { id: 'country', title: 'Country' },
      { id: 'incomeType', title: 'IncomeType' },
      { id: 'ronAnnualNet', title: 'RON_AnnualNet' },
    ],
  });
  await writer.writeRecords(rows);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function round2(n) {
  return Math.round(n * 100) / 100;
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Loading BNR rates...');
  const rates = loadRates(argv.ratesfile);
  console.log(`  Currencies: ${rates.supportedCurrencies.join(', ')}`);
  for (const [cur, years] of Object.entries(rates.annualAverages)) {
    const ys = Object.entries(years).map(([y, r]) => `${y}: ${round2(r)}`).join(', ');
    console.log(`  ${cur} annual averages: ${ys}`);
  }

  console.log('\nLoading IBKR export...');
  const raw = fs.readFileSync(argv.inputfile, 'utf-8');
  const sections = splitSections(raw);
  console.log(`  Trades:          ${sections.trades.length} rows`);
  console.log(`  Corporate actions: ${sections.corpActions.length} rows`);
  console.log(`  Dividends:       ${sections.dividends.length} rows`);

  // Country overrides (optional)
  const overridesPath = path.join(path.dirname(argv.inputfile), 'country_overrides.csv');
  const countryOverrides = loadCountryOverrides(overridesPath);
  if (Object.keys(countryOverrides).length > 0) {
    console.log(`  Country overrides: ${Object.keys(countryOverrides).length} entries`);
  }

  console.log('\nProcessing trades...');
  const { auditRows, summary, warnings } = processTrades(
    sections.trades, rates, countryOverrides, argv.year
  );
  console.log(`  Included rows: ${auditRows.length}`);

  const stkCount = auditRows.filter(r => r.assetClass === 'STK').length;
  const optCount = auditRows.filter(r => r.assetClass === 'OPT').length;
  console.log(`    STK: ${stkCount}    OPT: ${optCount}`);

  // Enrich with BNR rates
  const enrichWarnings = enrichAuditRows(auditRows, rates);

  // Build DU summary
  const { duRows, conversionWarnings } = buildDUSummary(summary, rates);

  // Run validation checks
  console.log('\n─── Validation Checks ───');
  const checks = runChecks(sections.trades, auditRows, summary);
  for (const c of checks) {
    const status = c.pass ? 'PASS' : 'FAIL';
    const detail = c.diff !== undefined
      ? `csv=${c.csvTotal} script=${c.scriptTotal} diff=${c.diff}`
      : `count=${c.count}`;
    console.log(`  [${status}] ${c.check}: ${detail}`);
  }

  // Print warnings
  const allWarnings = [...warnings, ...enrichWarnings, ...conversionWarnings];
  if (allWarnings.length > 0) {
    console.log(`\n─── Warnings (${allWarnings.length}) ───`);
    for (const w of allWarnings) {
      console.log(`  ⚠ ${w}`);
    }
  }

  // Print summary
  console.log('\n─── Summary by Year / Country / Currency / AssetClass ───');
  for (const [year, countries] of Object.entries(summary).sort()) {
    for (const [country, currencies] of Object.entries(countries).sort()) {
      for (const [currency, assetClasses] of Object.entries(currencies).sort()) {
        for (const [ac, { gain, foreignTax }] of Object.entries(assetClasses).sort()) {
          console.log(`  ${year} | ${country} | ${currency} | ${ac} | PnL: ${round2(gain)} | Tax: ${round2(foreignTax)}`);
        }
      }
    }
  }

  console.log('\n─── DU Summary (RON, by country) ───');
  for (const row of duRows) {
    console.log(`  ${row.year} | ${row.country} | RON ${row.ronAnnualNet}`);
  }

  // Write output files
  await writeAuditCSV(auditRows, argv.auditfile);
  console.log(`\nAudit CSV written to: ${argv.auditfile}`);

  await writeDUCSV(duRows, argv.dufile);
  console.log(`DU summary written to: ${argv.dufile}`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
