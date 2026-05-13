'use strict';

const { parseTradeDate, formatDate } = require('./dates');
const { classifyOptionEvent, resolveCountry, buildUnderlyingCountryMap } = require('./classify');

const INCOME_TYPE = 'transfer_titluri_si_instrumente_financiare';

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * Processes trade rows into audit rows + aggregated summary.
 *
 * Returns { auditRows, summary, warnings }
 *   summary shape: summary[year][country][currency][assetClass] = { gain, foreignTax }
 */
function processTrades(tradeRows, countryOverrides, filterYear) {
  const auditRows = [];
  const summary = {};
  const warnings = [];
  const underlyingCountryMap = buildUnderlyingCountryMap(tradeRows);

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

    const country = resolveCountry(row, countryOverrides, underlyingCountryMap);
    if (country === 'UNKNOWN') {
      warnings.push(`Missing country for ${row['Symbol']} (${assetClass})`);
    }

    // Aggregate into summary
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

/**
 * Enriches each audit row with BNR annual-average rate and RON value.
 */
function enrichAuditRows(auditRows, rates) {
  const warnings = [];

  for (const row of auditRows) {
    const { currency, year } = row;
    const yearStr = String(year);

    if (currency === 'RON') {
      row.bnrAnnualAvg = 1;
      row.fifoPnlRON = row.fifoPnl;
    } else if (rates.annualAverages[currency]?.[yearStr]) {
      row.bnrAnnualAvg = rates.annualAverages[currency][yearStr];
      row.fifoPnlRON = round2(row.fifoPnl * row.bnrAnnualAvg);
    } else {
      row.bnrAnnualAvg = 0;
      row.fifoPnlRON = 0;
      warnings.push(`No BNR rate for ${currency}/${yearStr} — row ${row.symbol} ${row.tradeDate}`);
    }
  }

  return warnings;
}

/**
 * Builds the DU (Declaratie Unica) summary: one row per year + country + currency combo.
 * STK + OPT combined into the same legal income type.
 * Shows original currency amounts and the BNR rate used for conversion.
 */
function buildDUSummary(summary, rates) {
  const totals = [];
  const breakdown = [];
  const warnings = [];

  for (const [year, countries] of Object.entries(summary)) {
    for (const [country, currencies] of Object.entries(countries)) {
      let countryRON = 0;
      let countryForeignTaxRON = 0;

      for (const [currency, assetClasses] of Object.entries(currencies).sort()) {
        let avgRate = 1;
        if (currency !== 'RON') {
          if (rates.annualAverages[currency]?.[year]) {
            avgRate = rates.annualAverages[currency][year];
          } else {
            warnings.push(`No BNR annual average for ${currency} in ${year} — using 0`);
            avgRate = 0;
          }
        }

        let nativeGain = 0;
        let nativeForeignTax = 0;
        for (const { gain, foreignTax } of Object.values(assetClasses)) {
          nativeGain += gain;
          nativeForeignTax += foreignTax;
        }

        const ronNet = nativeGain * avgRate;
        const ronTax = nativeForeignTax * avgRate;
        countryRON += ronNet;
        countryForeignTaxRON += ronTax;

        breakdown.push({
          year: parseInt(year), country, incomeType: INCOME_TYPE,
          currency, nativeNet: round2(nativeGain), nativeForeignTax: round2(nativeForeignTax),
          bnrAnnualAvg: round4(avgRate), ronAnnualNet: round2(ronNet), ronForeignTax: round2(ronTax),
        });
      }

      totals.push({
        year: parseInt(year), country, incomeType: INCOME_TYPE,
        ronAnnualNet: round2(countryRON), ronForeignTax: round2(countryForeignTaxRON),
      });
    }
  }

  const sortFn = (a, b) => a.year - b.year || a.country.localeCompare(b.country);
  totals.sort(sortFn);
  breakdown.sort((a, b) => sortFn(a, b) || a.currency.localeCompare(b.currency));
  return { totals, breakdown, warnings };
}

// ─── Dividend processing ─────────────────────────────────────────────────────

const DIVIDEND_INCOME_TYPE = 'dividende';

/**
 * Processes dividend rows into audit rows + aggregated summary.
 *
 * IBKR posts dividends as "Po" (posting) and later reverses/reposts
 * with "Re" (reversal) when withholding is finalized. The "Re" rows
 * are settlement mechanics, not real income. We only count "Po" rows
 * (which include ADR fees as "ADR;Po").
 *
 * Returns { dividendAuditRows, dividendSummary, warnings }
 *   dividendSummary shape: summary[year][country][currency] = { gross, tax, fee, net }
 */
function processDividends(dividendRows, filterYear) {
  const auditRows = [];
  const summary = {};
  const warnings = [];

  for (const row of dividendRows) {
    const code = row['Code'] || '';

    // Skip reversal rows — they cancel provisional postings
    if (code.includes('Re')) continue;

    const dateStr = row['Date'];
    const date = parseTradeDate(dateStr);
    if (!date) {
      warnings.push(`Unparseable dividend date: ${dateStr} for ${row['Symbol']}`);
      continue;
    }

    const year = date.getFullYear();
    if (filterYear && year !== filterYear) continue;

    const currency = row['CurrencyPrimary'];
    const country = row['IssuerCountryCode'] || 'UNKNOWN';
    const gross = parseFloat(row['GrossAmount']) || 0;
    const tax = parseFloat(row['Tax']) || 0;
    const fee = parseFloat(row['Fee']) || 0;
    const net = parseFloat(row['NetAmount']) || 0;

    if (country === 'UNKNOWN') {
      warnings.push(`Missing country for dividend: ${row['Symbol']}`);
    }

    if (!summary[year]) summary[year] = {};
    if (!summary[year][country]) summary[year][country] = {};
    if (!summary[year][country][currency]) {
      summary[year][country][currency] = { gross: 0, tax: 0, fee: 0, net: 0 };
    }
    summary[year][country][currency].gross += gross;
    summary[year][country][currency].tax += tax;
    summary[year][country][currency].fee += fee;
    summary[year][country][currency].net += net;

    auditRows.push({
      year,
      date: formatDate(date),
      symbol: row['Symbol'],
      description: row['Description'] || '',
      currency,
      country,
      code,
      gross,
      tax,
      fee,
      net,
    });
  }

  return { dividendAuditRows: auditRows, dividendSummary: summary, warnings };
}

/**
 * Enriches dividend audit rows with BNR annual-average rate.
 */
function enrichDividendRows(rows, rates) {
  const warnings = [];
  for (const row of rows) {
    const yearStr = String(row.year);
    if (row.currency === 'RON') {
      row.bnrAnnualAvg = 1;
      row.netRON = row.net;
      row.taxRON = row.tax;
    } else if (rates.annualAverages[row.currency]?.[yearStr]) {
      row.bnrAnnualAvg = rates.annualAverages[row.currency][yearStr];
      row.netRON = round2(row.net * row.bnrAnnualAvg);
      row.taxRON = round2(row.tax * row.bnrAnnualAvg);
    } else {
      row.bnrAnnualAvg = 0;
      row.netRON = 0;
      row.taxRON = 0;
      warnings.push(`No BNR rate for ${row.currency}/${yearStr} — dividend ${row.symbol} ${row.date}`);
    }
  }
  return warnings;
}

/**
 * Builds DU rows for dividends: one row per year + country + currency.
 */
function buildDividendDUSummary(dividendSummary, rates) {
  const totals = [];
  const breakdown = [];
  const warnings = [];

  for (const [year, countries] of Object.entries(dividendSummary)) {
    for (const [country, currencies] of Object.entries(countries)) {
      let countryRON = 0;
      let countryForeignTaxRON = 0;

      for (const [currency, { tax, net }] of Object.entries(currencies).sort()) {
        let avgRate = 1;
        if (currency !== 'RON') {
          if (rates.annualAverages[currency]?.[year]) {
            avgRate = rates.annualAverages[currency][year];
          } else {
            warnings.push(`No BNR annual average for ${currency} in ${year} (dividends)`);
            avgRate = 0;
          }
        }

        const ronNet = net * avgRate;
        const ronTax = Math.abs(tax) * avgRate;
        countryRON += ronNet;
        countryForeignTaxRON += ronTax;

        breakdown.push({
          year: parseInt(year), country, incomeType: DIVIDEND_INCOME_TYPE,
          currency, nativeNet: round2(net), nativeForeignTax: round2(Math.abs(tax)),
          bnrAnnualAvg: round4(avgRate), ronAnnualNet: round2(ronNet), ronForeignTax: round2(ronTax),
        });
      }

      totals.push({
        year: parseInt(year), country, incomeType: DIVIDEND_INCOME_TYPE,
        ronAnnualNet: round2(countryRON), ronForeignTax: round2(countryForeignTaxRON),
      });
    }
  }

  const sortFn = (a, b) => a.year - b.year || a.country.localeCompare(b.country);
  totals.sort(sortFn);
  breakdown.sort((a, b) => sortFn(a, b) || a.currency.localeCompare(b.currency));
  return { totals, breakdown, warnings };
}

module.exports = {
  processTrades, enrichAuditRows, buildDUSummary,
  processDividends, enrichDividendRows, buildDividendDUSummary,
  round2,
};
