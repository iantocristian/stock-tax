'use strict';

const https = require('https');
const http = require('http');
const fs = require('fs');

const BNR_YEAR_URL = (year) => `https://www.bnr.ro/files/xml/years/nbrfxrates${year}.xml`;
const BNR_CURRENT_URL = 'https://www.bnr.ro/nbrfxrates.xml';

function fetch(url) {
  const mod = url.startsWith('https') ? https : http;
  return new Promise((resolve, reject) => {
    mod.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`BNR HTTP ${res.statusCode} for ${url}`));
        res.resume();
        return;
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

/**
 * Parses BNR XML (no external XML lib — the format is simple enough).
 * Returns array of { date: 'YYYY-MM-DD', rates: { USD: 4.83, EUR: 4.97, GBP: 5.99, ... } }
 */
function parseBnrXml(xml) {
  const days = [];
  const cubeRe = /<Cube\s+date="(\d{4}-\d{2}-\d{2})">([\s\S]*?)<\/Cube>/g;
  const rateRe = /<Rate\s+currency="(\w+)"(?:\s+multiplier="(\d+)")?>([^<]+)<\/Rate>/g;

  let cubeMatch;
  while ((cubeMatch = cubeRe.exec(xml)) !== null) {
    const date = cubeMatch[1];
    const body = cubeMatch[2];
    const rates = {};

    let rateMatch;
    rateRe.lastIndex = 0;
    while ((rateMatch = rateRe.exec(body)) !== null) {
      const currency = rateMatch[1];
      const multiplier = rateMatch[2] ? parseInt(rateMatch[2], 10) : 1;
      const value = parseFloat(rateMatch[3]);
      rates[currency] = value / multiplier;
    }

    days.push({ date, rates });
  }

  return days;
}

/**
 * Fetches BNR rates for the given years from the BNR website.
 * For the current year (incomplete), also fetches the live daily feed.
 * Caches to disk so repeated runs don't hammer BNR.
 *
 * Returns { dailyRates, annualAverages, supportedCurrencies }
 */
async function fetchRates(years, cacheDir) {
  const allDays = [];
  const currentYear = new Date().getFullYear();

  for (const year of years) {
    const cacheFile = cacheDir
      ? `${cacheDir}/bnr_${year}.xml`
      : null;

    let xml;
    if (cacheFile && fs.existsSync(cacheFile)) {
      console.log(`  BNR ${year}: using cached ${cacheFile}`);
      xml = fs.readFileSync(cacheFile, 'utf-8');
    } else {
      const url = year < currentYear ? BNR_YEAR_URL(year) : BNR_CURRENT_URL;
      console.log(`  BNR ${year}: fetching ${url}`);
      xml = await fetch(url);

      // For past (complete) years, cache to disk
      if (cacheFile && year < currentYear) {
        fs.writeFileSync(cacheFile, xml, 'utf-8');
        console.log(`  BNR ${year}: cached to ${cacheFile}`);
      }
    }

    allDays.push(...parseBnrXml(xml));
  }

  return buildRateIndex(allDays);
}

/**
 * Loads rates from a local CSV file (fallback / legacy support).
 * Expects headers like: Date, EUR/RON, USD/RON, GBP/RON, ...
 */
function loadRatesFromCSV(filepath) {
  const { parseCSVLine } = require('./parse-csv');
  const raw = fs.readFileSync(filepath, 'utf-8');
  const lines = raw.split(/\r?\n/).filter(l => l.trim());
  const headers = parseCSVLine(lines[0]);

  const currencyColumns = {};
  for (const h of headers) {
    const m = h.match(/^(\w+)\/RON$/);
    if (m) currencyColumns[m[1]] = h;
  }

  const allDays = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCSVLine(lines[i]);
    const dateIdx = headers.indexOf('Date');
    const date = vals[dateIdx];
    if (!date) continue;

    const rates = {};
    for (const [currency, colName] of Object.entries(currencyColumns)) {
      const idx = headers.indexOf(colName);
      const rate = parseFloat(vals[idx]);
      if (!isNaN(rate)) rates[currency] = rate;
    }
    allDays.push({ date, rates });
  }

  return buildRateIndex(allDays);
}

/**
 * BNR official annual averages are the arithmetic average of monthly averages
 * (not of daily rates). Each month's average is the arithmetic mean of the
 * daily reference rates published that month.
 * See: https://www.bnr.ro/en/23793-exchange-rates-monthly-quarterly-and-annual-series
 */
function buildRateIndex(days) {
  const dailyRates = {};   // { currency: { 'YYYY-MM-DD': rate } }
  const monthSums = {};    // { currency: { 'YYYY-MM': { sum, count } } }
  const allCurrencies = new Set();

  for (const { date, rates } of days) {
    const month = date.slice(0, 7); // YYYY-MM
    for (const [currency, rate] of Object.entries(rates)) {
      allCurrencies.add(currency);

      if (!dailyRates[currency]) dailyRates[currency] = {};
      dailyRates[currency][date] = rate;

      if (!monthSums[currency]) monthSums[currency] = {};
      if (!monthSums[currency][month]) monthSums[currency][month] = { sum: 0, count: 0 };
      monthSums[currency][month].sum += rate;
      monthSums[currency][month].count += 1;
    }
  }

  // Annual average = average of monthly averages
  const annualAverages = {};
  for (const [currency, months] of Object.entries(monthSums)) {
    const byYear = {};
    for (const [month, { sum, count }] of Object.entries(months)) {
      const year = month.slice(0, 4);
      if (!byYear[year]) byYear[year] = [];
      byYear[year].push(sum / count);
    }

    annualAverages[currency] = {};
    for (const [year, monthlyAvgs] of Object.entries(byYear)) {
      annualAverages[currency][year] = monthlyAvgs.reduce((s, v) => s + v, 0) / monthlyAvgs.length;
    }
  }

  return {
    dailyRates,
    annualAverages,
    supportedCurrencies: [...allCurrencies].sort(),
  };
}

module.exports = { fetchRates, loadRatesFromCSV };
