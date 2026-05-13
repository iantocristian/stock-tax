'use strict';

const fs = require('fs');
const { parseCSVLine } = require('./parse-csv');

// ─── Option event classification ─────────────────────────────────────────────

function classifyOptionEvent(row) {
  const txType = row['TransactionType'] || '';
  const buySell = row['Buy/Sell'] || '';
  const proceeds = parseFloat(row['Proceeds']) || 0;
  const costBasis = parseFloat(row['CostBasis']) || 0;
  const fifo = parseFloat(row['FifoPnlRealized']) || 0;

  // BookTrade with zero proceeds typically means expiry or assignment
  if (txType === 'BookTrade' && proceeds === 0) {
    if (costBasis !== 0 && fifo !== 0) return 'expiry';
    return 'assignment_exercise';
  }

  if (buySell === 'BUY') return 'close_short';
  if (buySell === 'SELL') {
    if (proceeds !== 0) return 'close_long';
    return 'expiry';
  }

  return 'unknown';
}

// ─── Country resolution ──────────────────────────────────────────────────────

const US_EXCHANGES = new Set([
  'NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS', 'BZX', 'EDGX', 'IEX',
  'CBOE', 'PHLX', 'ISE', 'MIAX', 'BOX', 'C2', 'EDGO', 'GEMINI',
  'ISLAND', 'BYX', 'PSX', 'DARK', 'IBKRATS', 'BLUEOCEAN', 'VALUE',
]);

/**
 * Builds a symbol → country map from STK rows so options can inherit country
 * from their underlying.
 */
function buildUnderlyingCountryMap(tradeRows) {
  const map = {};
  for (const row of tradeRows) {
    if (row['AssetClass'] === 'STK' && row['IssuerCountryCode']) {
      const sym = (row['Symbol'] || '').trim();
      if (sym && !map[sym]) map[sym] = row['IssuerCountryCode'];
    }
  }
  return map;
}

function resolveCountry(row, overrides, underlyingCountryMap) {
  const symbol = row['Symbol'] || '';
  const assetClass = row['AssetClass'] || '';
  const underlying = (row['UnderlyingSymbol'] || '').trim();

  const key = `${symbol}|${assetClass}`;
  if (overrides[key]) return overrides[key];

  if (row['IssuerCountryCode']) return row['IssuerCountryCode'];

  // For options, derive from underlying symbol
  if (assetClass === 'OPT' && underlying) {
    const underKey = `${underlying}|STK`;
    if (overrides[underKey]) return overrides[underKey];
    if (underlyingCountryMap && underlyingCountryMap[underlying]) {
      return underlyingCountryMap[underlying];
    }
  }

  // Last resort: derive from listing exchange
  const exchange = (row['UnderlyingListingExchange'] || row['ListingExchange'] || '').trim();
  if (US_EXCHANGES.has(exchange)) return 'US';

  return 'UNKNOWN';
}

/**
 * Loads optional country_overrides.csv.
 * Format: symbol,asset_class,country_override
 */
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

module.exports = { classifyOptionEvent, resolveCountry, loadCountryOverrides, buildUnderlyingCountryMap };
