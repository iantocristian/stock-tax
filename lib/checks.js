'use strict';

const { round2 } = require('./process-trades');
const { parseTradeDate } = require('./dates');

/**
 * Reconciliation checks between raw CSV rows and processed audit rows.
 * filterYear: if set, only compare CSV rows from that year.
 */
function runChecks(tradeRows, auditRows, filterYear) {
  const checks = [];

  const csvFiltered = filterYear
    ? tradeRows.filter(r => {
      const d = parseTradeDate(r['TradeDate']);
      return d && d.getFullYear() === filterYear;
    })
    : tradeRows;

  // STK realized total: CSV SELL rows vs script output
  const csvStkPnl = csvFiltered
    .filter(r => r['AssetClass'] === 'STK' && r['Buy/Sell'] === 'SELL')
    .reduce((sum, r) => sum + (parseFloat(r['FifoPnlRealized']) || 0), 0);

  const scriptStkPnl = auditRows
    .filter(r => r.assetClass === 'STK')
    .reduce((sum, r) => sum + r.fifoPnl, 0);

  const stkDiff = Math.abs(csvStkPnl - scriptStkPnl);
  checks.push({
    check: 'STK realized total',
    csvTotal: round2(csvStkPnl),
    scriptTotal: round2(scriptStkPnl),
    diff: round2(stkDiff),
    pass: stkDiff < 0.01,
  });

  // OPT realized total
  const csvOptPnl = csvFiltered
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

  // Missing country
  const missingCountry = auditRows.filter(r => r.country === 'UNKNOWN');
  checks.push({
    check: 'Rows with missing country',
    count: missingCountry.length,
    pass: missingCountry.length === 0,
  });

  // Missing currency
  const emptyCurrency = auditRows.filter(r => !r.currency);
  checks.push({
    check: 'Rows with missing currency',
    count: emptyCurrency.length,
    pass: emptyCurrency.length === 0,
  });

  // Unknown option events with nonzero PnL
  const unknownOpt = auditRows.filter(r => r.assetClass === 'OPT' && r.optionEventType === 'unknown');
  checks.push({
    check: 'OPT rows with unknown event type',
    count: unknownOpt.length,
    pass: unknownOpt.length === 0,
  });

  return checks;
}

/**
 * Cross-checks dividend totals: CSV Po-only rows vs script processed.
 */
function runDividendChecks(dividendRows, dividendAuditRows, filterYear) {
  const checks = [];

  let csvFiltered = dividendRows.filter(r => {
    const code = r['Code'] || '';
    return !code.includes('Re');
  });
  if (filterYear) {
    csvFiltered = csvFiltered.filter(r => {
      const d = parseTradeDate(r['Date']);
      return d && d.getFullYear() === filterYear;
    });
  }

  // Gross total
  const csvGross = csvFiltered
    .reduce((sum, r) => sum + (parseFloat(r['GrossAmount']) || 0), 0);
  const scriptGross = dividendAuditRows
    .reduce((sum, r) => sum + r.gross, 0);
  const grossDiff = Math.abs(csvGross - scriptGross);
  checks.push({
    check: 'Dividend gross total',
    csvTotal: round2(csvGross),
    scriptTotal: round2(scriptGross),
    diff: round2(grossDiff),
    pass: grossDiff < 0.01,
  });

  // Net total
  const csvNet = csvFiltered
    .reduce((sum, r) => sum + (parseFloat(r['NetAmount']) || 0), 0);
  const scriptNet = dividendAuditRows
    .reduce((sum, r) => sum + r.net, 0);
  const netDiff = Math.abs(csvNet - scriptNet);
  checks.push({
    check: 'Dividend net total',
    csvTotal: round2(csvNet),
    scriptTotal: round2(scriptNet),
    diff: round2(netDiff),
    pass: netDiff < 0.01,
  });

  // Tax total
  const csvTax = csvFiltered
    .reduce((sum, r) => sum + (parseFloat(r['Tax']) || 0), 0);
  const scriptTax = dividendAuditRows
    .reduce((sum, r) => sum + r.tax, 0);
  const taxDiff = Math.abs(csvTax - scriptTax);
  checks.push({
    check: 'Dividend tax total',
    csvTotal: round2(csvTax),
    scriptTotal: round2(scriptTax),
    diff: round2(taxDiff),
    pass: taxDiff < 0.01,
  });

  return checks;
}

module.exports = { runChecks, runDividendChecks };
