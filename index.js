const fs = require('fs');
const csv = require('csv-parser');
const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');

const argv = yargs(hideBin(process.argv)).options({
  i: { type: 'string', demandOption: true, alias: 'inputfile', describe: 'Path to input CSV file' },
  r: { type: 'string', demandOption: true, alias: 'ratesfile', describe: 'Path to rates CSV file' },
  p: { type: 'string', demandOption: true, alias: 'outputfile', describe: 'Path to output CSV file' }
}).argv;

const ratesMap = {};
let rateDates = [];

fs.createReadStream(argv.ratesfile)
  .pipe(csv())
  .on('data', (data) => {
    ratesMap[data.Date] = parseFloat(data['USD/RON']);
    rateDates.push(data.Date);
  })
  .on('end', () => {
    rateDates = rateDates.sort();
    processTransactions();
  });

function getRateForDate(date) {
  if (ratesMap[date]) {
    return ratesMap[date];
  }
  // Find the closest earlier rate
  let closest = rateDates.findIndex(d => d > date);
  if (closest === 0 || closest === -1) {
    return 0; // If no earlier rate is found or the first rate is later than the date, return 0
  }
  return ratesMap[rateDates[closest - 1]];
}

function processTransactions() {
  const buys = [];
  const results = [];

  const csvWriter = createCsvWriter({
    path: argv.outputfile,
    header: [
      {id: 'dateBuy', title: 'Date of Purchase'},
      {id: 'dateSell', title: 'Date of Sell'},
      {id: 'ticker', title: 'Ticker'},
      {id: 'buyPrice', title: 'Price of Buy'},
      {id: 'sellPrice', title: 'Price of Sell'},
      {id: 'quantity', title: 'Quantity'},
      {id: 'profitUSD', title: 'Profit USD'},
      {id: 'rate', title: 'USD/RON'},
      {id: 'profitRON', title: 'Profit RON'}
    ]
  });

  fs.createReadStream(argv.inputfile)
    .pipe(csv())
    .on('data', (data) => {
      const quantity = parseInt(data.Quantity);
      const pricePerShare = parseFloat(data['Price per share'].replace(/^\$+|\$+$/g, ''));

      if (data.Type.includes('BUY')) {
        buys.push({ ticker: data.Ticker, price: pricePerShare, quantity, date: data.Date });
      } else if (data.Type.includes('STOCK SPLIT')) {
        // Calculate the total quantity of shares before the split for this ticker
        const tickerBuys = buys.filter(buy => buy.ticker === data.Ticker);
        const totalQuantity = tickerBuys.reduce((sum, buy) => sum + buy.quantity, 0);
        const splitFactor = (quantity + totalQuantity) / totalQuantity;

        // Adjust the quantity of each buy proportionally
        buys.forEach(buy => {
          if (buy.ticker === data.Ticker) {
            buy.quantity = Math.floor(buy.quantity * splitFactor); // Adjust quantity for stock split
            buy.price /= splitFactor; // Adjust price per share for stock split
          }
        });
      } else if (data.Type.includes('SELL')) {
        let sellQuantity = quantity;
        let sellPrice = pricePerShare;
        let dateSell = data.Date;
        let rate = getRateForDate(dateSell.split('T')[0]);

        for (let i = 0; i < buys.length && sellQuantity > 0; i++) {
          if (buys[i].ticker === data.Ticker && buys[i].quantity > 0) {
            let quantityToSell = Math.min(buys[i].quantity, sellQuantity);
            let profitUSD = (sellPrice - buys[i].price) * quantityToSell;
            let profitRON = profitUSD * rate;
            results.push({
              dateBuy: buys[i].date,
              dateSell: dateSell,
              ticker: data.Ticker,
              buyPrice: buys[i].price,
              sellPrice: sellPrice,
              quantity: quantityToSell,
              profitUSD: profitUSD.toFixed(2),
              rate,
              profitRON: profitRON.toFixed(2)
            });

            buys[i].quantity -= quantityToSell;
            sellQuantity -= quantityToSell;
          }
        }
      }
    })
    .on('end', () => {
      csvWriter.writeRecords(results)
        .then(() => console.log('The CSV file was written successfully'));
    });
}