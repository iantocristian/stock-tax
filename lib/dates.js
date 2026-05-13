'use strict';

const EXCEL_EPOCH = new Date(1899, 11, 30);

function excelSerialToDate(serial) {
  const days = Math.floor(serial);
  return new Date(EXCEL_EPOCH.getTime() + days * 86400000);
}

function parseTradeDate(raw) {
  if (!raw) return null;
  const s = raw.trim().replace(/^"|"$/g, '');

  if (/^\d{4,6}(\.\d+)?$/.test(s)) {
    return excelSerialToDate(parseFloat(s));
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return new Date(s.slice(0, 10) + 'T00:00:00');
  }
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
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

module.exports = { parseTradeDate, formatDate };
