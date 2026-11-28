const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const dbPath = process.argv[2] || 'C:/AynBeirutPOS-Data/pos-database.sqlite';

initSqlJs().then((SQL) => {
  const buf = fs.readFileSync(dbPath);
  const db = new SQL.Database(buf);
  const grabio = db.exec(
    "SELECT key, value, category FROM app_settings WHERE key LIKE 'grabio%'"
  );
  const sales = db.exec(
    'SELECT id, receiptNumber, timestamp, paymentMethod FROM sales ORDER BY id DESC LIMIT 5'
  );
  const queue = db.exec(
    "SELECT id, table_name, synced, substr(data,1,120) as data_preview FROM sync_queue WHERE synced=0 ORDER BY id DESC LIMIT 10"
  );
  console.log(JSON.stringify({ grabio, sales, queue }, null, 2));
});
