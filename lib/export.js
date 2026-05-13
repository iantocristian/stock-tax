'use strict';

const createCsvWriter = require('csv-writer').createObjectCsvWriter;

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

async function writeDividendAuditCSV(rows, filepath) {
  const writer = createCsvWriter({
    path: filepath,
    header: [
      { id: 'year', title: 'Year' },
      { id: 'date', title: 'Date' },
      { id: 'symbol', title: 'Symbol' },
      { id: 'description', title: 'Description' },
      { id: 'currency', title: 'Currency' },
      { id: 'country', title: 'Country' },
      { id: 'code', title: 'Code' },
      { id: 'gross', title: 'GrossAmount' },
      { id: 'tax', title: 'Tax' },
      { id: 'fee', title: 'Fee' },
      { id: 'net', title: 'NetAmount' },
      { id: 'bnrAnnualAvg', title: 'BNR_AnnualAvg' },
      { id: 'netRON', title: 'Net_RON' },
      { id: 'taxRON', title: 'Tax_RON' },
    ],
  });
  await writer.writeRecords(rows);
}

async function writeDUTotalsCSV(rows, filepath) {
  const writer = createCsvWriter({
    path: filepath,
    header: [
      { id: 'year', title: 'Year' },
      { id: 'country', title: 'Country' },
      { id: 'incomeType', title: 'IncomeType' },
      { id: 'ronAnnualNet', title: 'RON_AnnualNet' },
      { id: 'ronForeignTax', title: 'RON_ForeignTax' },
    ],
  });
  await writer.writeRecords(rows);
}

async function writeDUBreakdownCSV(rows, filepath) {
  const writer = createCsvWriter({
    path: filepath,
    header: [
      { id: 'year', title: 'Year' },
      { id: 'country', title: 'Country' },
      { id: 'incomeType', title: 'IncomeType' },
      { id: 'currency', title: 'Currency' },
      { id: 'nativeNet', title: 'Native_Net' },
      { id: 'nativeForeignTax', title: 'Native_ForeignTax' },
      { id: 'bnrAnnualAvg', title: 'BNR_AnnualAvg' },
      { id: 'ronAnnualNet', title: 'RON_AnnualNet' },
      { id: 'ronForeignTax', title: 'RON_ForeignTax' },
    ],
  });
  await writer.writeRecords(rows);
}

module.exports = { writeAuditCSV, writeDividendAuditCSV, writeDUTotalsCSV, writeDUBreakdownCSV };
