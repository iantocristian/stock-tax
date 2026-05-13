'use strict';

const fs = require('fs');
const path = require('path');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');

const { splitSections } = require('./lib/parse-csv');
const { fetchRates, loadRatesFromCSV } = require('./lib/bnr');
const { loadCountryOverrides } = require('./lib/classify');
const {
  processTrades, enrichAuditRows, buildDUSummary,
  processDividends, enrichDividendRows, buildDividendDUSummary,
  round2,
} = require('./lib/process-trades');
const { runChecks, runDividendChecks } = require('./lib/checks');
const { writeAuditCSV, writeDividendAuditCSV, writeDUTotalsCSV, writeDUBreakdownCSV } = require('./lib/export');

const argv = yargs(hideBin(process.argv)).options({
  i: { type: 'string', demandOption: true, alias: 'inputfile', describe: 'Path to IBKR CSV export' },
  o: { type: 'string', default: 'audit.csv', alias: 'auditfile', describe: 'Path to trade audit output CSV' },
  d: { type: 'string', default: 'du-summary.csv', alias: 'dufile', describe: 'Path to DU summary output CSV' },
  y: { type: 'number', alias: 'year', describe: 'Filter to a specific tax year (default: all)' },
  r: { type: 'string', alias: 'ratesfile', describe: 'Path to local BNR rates CSV (skips fetching from BNR)' },
}).argv;

async function main() {
  // ── 1. Load BNR rates ──────────────────────────────────────────────────────
  let rates;
  if (argv.ratesfile) {
    console.log(`Loading BNR rates from local file: ${argv.ratesfile}`);
    rates = loadRatesFromCSV(argv.ratesfile);
  } else {
    const yearsToFetch = argv.year ? [argv.year] : [2025];
    console.log(`Fetching BNR rates for years: ${yearsToFetch.join(', ')}`);
    const cacheDir = path.dirname(argv.inputfile);
    rates = await fetchRates(yearsToFetch, cacheDir);
  }

  const relevantCurrencies = ['EUR', 'USD', 'GBP'];
  console.log('  Annual averages:');
  for (const cur of relevantCurrencies) {
    if (!rates.annualAverages[cur]) continue;
    const ys = Object.entries(rates.annualAverages[cur])
      .map(([y, r]) => `${y}: ${round2(r)}`).join(', ');
    console.log(`    ${cur}/RON — ${ys}`);
  }

  // ── 2. Load IBKR export ────────────────────────────────────────────────────
  console.log(`\nLoading IBKR export: ${argv.inputfile}`);
  const raw = fs.readFileSync(argv.inputfile, 'utf-8');
  const sections = splitSections(raw);
  console.log(`  Trades:            ${sections.trades.length} rows`);
  console.log(`  Corporate actions: ${sections.corpActions.length} rows`);
  console.log(`  Dividends:         ${sections.dividends.length} rows`);

  // ── 3. Country overrides (optional) ────────────────────────────────────────
  const overridesPath = path.join(path.dirname(argv.inputfile), 'country_overrides.csv');
  const countryOverrides = loadCountryOverrides(overridesPath);
  if (Object.keys(countryOverrides).length > 0) {
    console.log(`  Country overrides: ${Object.keys(countryOverrides).length} entries`);
  }

  // ── 4. Process trades ─────────────────────────────────────────────────────
  console.log('\nProcessing trades...');
  const { auditRows, summary, warnings } = processTrades(
    sections.trades, countryOverrides, argv.year
  );

  const stkCount = auditRows.filter(r => r.assetClass === 'STK').length;
  const optCount = auditRows.filter(r => r.assetClass === 'OPT').length;
  console.log(`  Included: ${auditRows.length} rows (STK: ${stkCount}, OPT: ${optCount})`);

  // ── 5. Process dividends ──────────────────────────────────────────────────
  console.log('\nProcessing dividends...');
  const {
    dividendAuditRows, dividendSummary, warnings: divWarnings,
  } = processDividends(sections.dividends, argv.year);
  console.log(`  Included: ${dividendAuditRows.length} rows`);

  // ── 6. Enrich with BNR rates ──────────────────────────────────────────────
  const enrichWarnings = enrichAuditRows(auditRows, rates);
  const divEnrichWarnings = enrichDividendRows(dividendAuditRows, rates);

  // ── 7. Build DU summaries ─────────────────────────────────────────────────
  const { totals: tradeTotals, breakdown: tradeBreakdown, warnings: tradeDuWarnings } = buildDUSummary(summary, rates);
  const { totals: divTotals, breakdown: divBreakdown, warnings: divDuWarnings } = buildDividendDUSummary(dividendSummary, rates);
  const allTotals = [...tradeTotals, ...divTotals]
    .sort((a, b) => a.year - b.year || a.incomeType.localeCompare(b.incomeType) || a.country.localeCompare(b.country));
  const allBreakdown = [...tradeBreakdown, ...divBreakdown]
    .sort((a, b) => a.year - b.year || a.incomeType.localeCompare(b.incomeType) || a.country.localeCompare(b.country) || a.currency.localeCompare(b.currency));

  // ── 8. Validation checks ─────────────────────────────────────────────────
  console.log('\n─── Validation Checks: Trades ───');
  const tradeChecks = runChecks(sections.trades, auditRows, argv.year);
  for (const c of tradeChecks) {
    const status = c.pass ? 'PASS' : 'FAIL';
    const detail = c.diff !== undefined
      ? `csv=${c.csvTotal} script=${c.scriptTotal} diff=${c.diff}`
      : `count=${c.count}`;
    console.log(`  [${status}] ${c.check}: ${detail}`);
  }

  if (sections.dividends.length > 0) {
    console.log('\n─── Validation Checks: Dividends ───');
    const divChecks = runDividendChecks(sections.dividends, dividendAuditRows, argv.year);
    for (const c of divChecks) {
      const status = c.pass ? 'PASS' : 'FAIL';
      console.log(`  [${status}] ${c.check}: csv=${c.csvTotal} script=${c.scriptTotal} diff=${c.diff}`);
    }
  }

  // ── 9. Warnings ───────────────────────────────────────────────────────────
  const allWarnings = [...warnings, ...divWarnings, ...enrichWarnings, ...divEnrichWarnings, ...tradeDuWarnings, ...divDuWarnings];
  if (allWarnings.length > 0) {
    console.log(`\n─── Warnings (${allWarnings.length}) ───`);
    for (const w of allWarnings) console.log(`  ⚠ ${w}`);
  }

  // ── 10. Print trade summary ───────────────────────────────────────────────
  console.log('\n─── Trades: Summary by Year / Country / Currency / AssetClass ───');
  for (const [year, countries] of Object.entries(summary).sort()) {
    for (const [country, currencies] of Object.entries(countries).sort()) {
      for (const [currency, assetClasses] of Object.entries(currencies).sort()) {
        for (const [ac, { gain, foreignTax }] of Object.entries(assetClasses).sort()) {
          const parts = [`${year}`, country, currency, ac, `PnL: ${round2(gain)}`];
          if (foreignTax) parts.push(`Tax: ${round2(foreignTax)}`);
          console.log(`  ${parts.join(' | ')}`);
        }
      }
    }
  }

  // ── 11. Print dividend summary ────────────────────────────────────────────
  if (Object.keys(dividendSummary).length > 0) {
    console.log('\n─── Dividends: Summary by Year / Country / Currency ───');
    for (const [year, countries] of Object.entries(dividendSummary).sort()) {
      for (const [country, currencies] of Object.entries(countries).sort()) {
        for (const [currency, { gross, tax, net }] of Object.entries(currencies).sort()) {
          console.log(`  ${year} | ${country} | ${currency} | Gross: ${round2(gross)} | Tax: ${round2(tax)} | Net: ${round2(net)}`);
        }
      }
    }
  }

  // ── 12. Print DU totals by country ──────────────────────────────────────
  console.log('\n─── DU Summary: Totals by Country (RON) ───');
  for (const row of allTotals) {
    const parts = [`${row.year}`, row.country, row.incomeType, `RON ${row.ronAnnualNet}`];
    if (row.ronForeignTax) parts.push(`ForeignTax RON ${row.ronForeignTax}`);
    console.log(`  ${parts.join(' | ')}`);
  }

  // ── 13. Print currency breakdown ──────────────────────────────────────────
  console.log('\n─── DU Summary: Currency Breakdown ───');
  for (const row of allBreakdown) {
    const parts = [
      `${row.year}`, row.country, row.incomeType,
      `${row.currency} ${row.nativeNet}`,
      `× ${row.bnrAnnualAvg}`,
      `= RON ${row.ronAnnualNet}`,
    ];
    if (row.ronForeignTax) parts.push(`ForeignTax RON ${row.ronForeignTax}`);
    console.log(`  ${parts.join(' | ')}`);
  }

  // ── 14. Write outputs ─────────────────────────────────────────────────────
  await writeAuditCSV(auditRows, argv.auditfile);
  console.log(`\nTrade audit:    ${argv.auditfile}`);

  const divAuditFile = argv.auditfile.replace(/\.csv$/, '-dividends.csv');
  if (dividendAuditRows.length > 0) {
    await writeDividendAuditCSV(dividendAuditRows, divAuditFile);
    console.log(`Dividend audit: ${divAuditFile}`);
  }

  await writeDUTotalsCSV(allTotals, argv.dufile);
  const breakdownFile = argv.dufile.replace(/\.csv$/, '-breakdown.csv');
  await writeDUBreakdownCSV(allBreakdown, breakdownFile);
  console.log(`DU totals:      ${argv.dufile}`);
  console.log(`DU breakdown:   ${breakdownFile}`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
