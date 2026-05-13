'use strict';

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

/**
 * Splits a multi-section IBKR CSV export into typed sections.
 * Detects section boundaries by recognizing known header patterns.
 *
 * Returns { trades: [...], corpActions: [...], dividends: [...] }
 * where each element is a plain object keyed by column name.
 */
function splitSections(raw) {
  const lines = raw.split(/\r?\n/).filter(l => l.trim() !== '');
  const sections = { trades: [], corpActions: [], dividends: [] };
  let currentSection = null;
  let currentHeaders = null;

  for (const line of lines) {
    const fields = parseCSVLine(line);
    const f0 = fields[0];
    const f1 = fields[1];

    // Trades header: starts with CurrencyPrimary, AssetClass
    if (f0 === 'CurrencyPrimary' && f1 === 'AssetClass') {
      currentSection = 'trades';
      currentHeaders = fields;
      continue;
    }

    // Corp actions header: starts with ClientAccountID
    if (f0 === 'ClientAccountID') {
      currentSection = 'corpActions';
      currentHeaders = fields;
      continue;
    }

    // Dividends header: starts with CurrencyPrimary, FXRateToBase (not AssetClass)
    if (f0 === 'CurrencyPrimary' && f1 === 'FXRateToBase') {
      currentSection = 'dividends';
      currentHeaders = fields;
      continue;
    }

    if (!currentSection || !currentHeaders) continue;
    if (fields.length < 3) continue;

    const row = {};
    for (let i = 0; i < currentHeaders.length; i++) {
      row[currentHeaders[i]] = fields[i] !== undefined ? fields[i] : '';
    }
    sections[currentSection].push(row);
  }

  return sections;
}

module.exports = { parseCSVLine, splitSections };
