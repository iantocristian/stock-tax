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

const ratesMap = { USD: {}, EUR: {} };
let rateDates = [];

fs.createReadStream(argv.ratesfile)
  .pipe(csv())
  .on('data', (data) => {
    ratesMap['USD'][data.Date] = parseFloat(data['USD/RON']);
    ratesMap['EUR'][data.Date] = parseFloat(data['EUR/RON']);
    rateDates.push(data.Date);
  })
  .on('end', () => {
    rateDates = rateDates.sort();
    processTransactions();
  });

function getRateForDate(currency, date) {
  if (ratesMap[currency][date]) {
    return ratesMap[currency][date];
  }
  // Find the closest earlier rate
  let closest = rateDates.findIndex(d => d > date);
  if (closest === 0 || closest === -1) {
    return 0; // If no earlier rate is found or the first rate is later than the date, return 0
  }
  return ratesMap[currency][rateDates[closest - 1]];
}

function processTransactions() {
  const headers = [];
  const results = [];

  fs.createReadStream(argv.inputfile)
    .pipe(csv())
    .on('headers', (originalHeaders) => {
      originalHeaders.forEach(header => headers.push({ id: header, title: header }));
      headers.push({ id: 'Rate', title: 'Rate' });
      headers.push({ id: 'RealisedRON', title: 'Realised RON' });
    })
    .on('data', (data) => {
      data.Rate = getRateForDate(data.Currency, data['Date sold']);
      data.RealisedRON = parseFloat(data.Rate * data['Realised PnL']).toFixed(2);
      results.push(data);
    })
    .on('end', () => {
      const csvWriter = createCsvWriter({
        path: argv.outputfile,
        header: headers
      });
      csvWriter.writeRecords(results)
        .then(() => console.log('The CSV file was written successfully'));
    });
}