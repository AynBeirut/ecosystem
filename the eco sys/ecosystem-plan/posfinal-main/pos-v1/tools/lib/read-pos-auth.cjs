const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const DEFAULT_DB = 'C:/AynBeirutPOS-Data/pos-database.sqlite';

function rowObjects(result) {
  if (!result || !result[0]) return [];
  const { columns, values } = result[0];
  return values.map((row) => {
    const o = {};
    columns.forEach((c, i) => {
      o[c] = row[i];
    });
    return o;
  });
}

async function openDb(dbPath = DEFAULT_DB) {
  const SQL = await initSqlJs();
  const buf = fs.readFileSync(dbPath);
  return new SQL.Database(buf);
}

async function getGrabioAuth(dbPath) {
  const db = await openDb(dbPath);
  const rows = rowObjects(
    db.exec("SELECT key, value FROM app_settings WHERE key LIKE 'grabio_%'")
  );
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return {
    storeId: map.grabio_store_id || '',
    deviceId: map.grabio_device_id || '',
    deviceToken: map.grabio_device_token || '',
    deviceName: map.grabio_device_name || '',
    composedProductSource: map.grabio_composed_product_source || 'platform',
    apiBase: 'https://us-central1-market-flow-7b074.cloudfunctions.net/api'
  };
}

async function getSampleProduct(dbPath) {
  const db = await openDb(dbPath);
  const rows = rowObjects(
    db.exec(
      "SELECT id, name, price, type FROM products WHERE type IS NULL OR type != 'raw_material' LIMIT 1"
    )
  );
  return rows[0] || null;
}

module.exports = { openDb, rowObjects, getGrabioAuth, getSampleProduct, DEFAULT_DB };
