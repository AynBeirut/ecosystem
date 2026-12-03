#!/usr/bin/env node
/**
 * One-time: push historical local sales to Grabio POST /pos/orders.
 * Uses composedProductSource=pos so platform stock is NOT re-deducted.
 * Idempotency: localSaleId = hist-{sqlite sale id}
 *
 * Usage:
 *   npm install better-sqlite3   # once, in pos-v1 folder
 *   node scripts/migrate-historical-sales-to-grabio.mjs --dry-run
 *   node scripts/migrate-historical-sales-to-grabio.mjs --execute --limit 5
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const API_BASE =
  process.env.GRABIO_API_BASE ||
  'https://us-central1-market-flow-7b074.cloudfunctions.net/api';

const DEFAULT_DB = process.env.POS_DB_PATH || 'C:\\AynBeirutPOS-Data\\pos-database.sqlite';

function parseArgs(argv) {
  const args = {
    db: DEFAULT_DB,
    dryRun: true,
    execute: false,
    limit: 0,
    delayMs: 250,
    composedProductSource: 'pos',
    storeId: process.env.GRABIO_STORE_ID || '',
    deviceId: process.env.GRABIO_DEVICE_ID || '',
    deviceToken: process.env.GRABIO_DEVICE_TOKEN || '',
  };

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') {
      args.execute = true;
      args.dryRun = false;
    } else if (arg === '--dry-run') {
      args.dryRun = true;
      args.execute = false;
    } else if (arg === '--limit') {
      args.limit = Number(argv[++i] || 0);
    } else if (arg === '--db') {
      args.db = argv[++i] || args.db;
    } else if (arg === '--delay-ms') {
      args.delayMs = Number(argv[++i] || 250);
    } else if (arg === '--store-id') {
      args.storeId = argv[++i] || '';
    } else if (arg === '--device-id') {
      args.deviceId = argv[++i] || '';
    } else if (arg === '--device-token') {
      args.deviceToken = argv[++i] || '';
    } else if (arg === '--composed-source') {
      args.composedProductSource = argv[++i] === 'platform' ? 'platform' : 'pos';
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    }
  }

  return args;
}

function printHelp() {
  console.log(`Migrate historical POS sales → Grabio /pos/orders

Options:
  --dry-run              Report only (default)
  --execute              POST orders to Grabio
  --db <path>            SQLite path (default: ${DEFAULT_DB})
  --limit <n>            Max sales to process (0 = all)
  --delay-ms <n>         Pause between POSTs (default: 250)
  --store-id / --device-id / --device-token
                         Override pairing creds (else read app_settings)
  --composed-source pos  Use "pos" for history (no stock deduction)

Env: GRABIO_STORE_ID, GRABIO_DEVICE_ID, GRABIO_DEVICE_TOKEN, POS_DB_PATH
`);
}

function loadSqlite(dbPath) {
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch {
    console.error('Missing better-sqlite3. Run once: npm install better-sqlite3');
    process.exit(1);
  }

  if (!fs.existsSync(dbPath)) {
    console.error(`Database not found: ${dbPath}`);
    process.exit(1);
  }

  return new Database(dbPath, { readonly: true });
}

function readGrabioAuth(db, overrides) {
  const keys = {
    storeId: 'grabio_store_id',
    deviceId: 'grabio_device_id',
    deviceToken: 'grabio_device_token',
    composedProductSource: 'grabio_composed_product_source',
  };

  const rows = db
    .prepare(
      `SELECT key, value FROM app_settings
       WHERE key IN (?, ?, ?, ?)`,
    )
    .all(
      keys.storeId,
      keys.deviceId,
      keys.deviceToken,
      keys.composedProductSource,
    );

  const map = Object.fromEntries(rows.map((r) => [r.key, r.value || '']));

  return {
    storeId: overrides.storeId || map[keys.storeId] || '',
    deviceId: overrides.deviceId || map[keys.deviceId] || '',
    deviceToken: overrides.deviceToken || map[keys.deviceToken] || '',
    composedProductSource:
      overrides.composedProductSource ||
      (map[keys.composedProductSource] === 'platform' ? 'platform' : 'pos'),
  };
}

function loadLocalProducts(db) {
  const rows = db.prepare('SELECT id, name, barcode FROM products').all();
  const byId = new Map();
  for (const row of rows) {
    byId.set(String(row.id), {
      id: String(row.id),
      name: String(row.name || '').trim(),
      barcode: String(row.barcode || '').trim(),
    });
  }
  return byId;
}

async function fetchGrabioCatalog(auth) {
  const query = new URLSearchParams({
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken,
    composedProductSource: auth.composedProductSource,
  });

  const response = await fetch(`${API_BASE}/pos/catalog?${query}`, {
    headers: { 'Content-Type': 'application/json' },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    throw new Error(data.error || `Catalog fetch failed HTTP ${response.status}`);
  }

  return Array.isArray(data.products) ? data.products : [];
}

function buildProductResolver(localProducts, catalogProducts) {
  const byBarcode = new Map();
  const byName = new Map();

  for (const p of catalogProducts) {
    const barcode = String(p.barcode || '').trim();
    const name = String(p.name || '').trim().toLowerCase();
    if (barcode) byBarcode.set(barcode, String(p.id));
    if (name && !byName.has(name)) byName.set(name, String(p.id));
  }

  return function resolveGrabioProductId(localItem) {
    const localId = String(localItem.id ?? localItem.productId ?? '').trim();
    const local = localProducts.get(localId);
    const directId = localId;

    if (catalogProducts.length > 0 && catalogProducts.some((p) => String(p.id) === directId)) {
      return { productId: directId, strategy: 'direct_id' };
    }
    if (local?.barcode && byBarcode.has(local.barcode)) {
      return { productId: byBarcode.get(local.barcode), strategy: 'barcode' };
    }
    const itemName = String(localItem.name || local?.name || '')
      .trim()
      .toLowerCase();
    if (itemName && byName.has(itemName)) {
      return { productId: byName.get(itemName), strategy: 'name' };
    }

    // Fallback: use local product ID or generate one from name
    if (localId) return { productId: `local-${localId}`, strategy: 'local_id' };
    const fallbackName = String(localItem.name || '').trim();
    if (fallbackName) return { productId: `local-name-${fallbackName.replace(/\s+/g, '-').toLowerCase()}`, strategy: 'local_name' };
    return null;
  };
}

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function toIsoTimestamp(sale) {
  if (sale.timestamp) {
    const n = Number(sale.timestamp);
    if (Number.isFinite(n) && n > 0) return new Date(n).toISOString();
  }
  if (sale.date) {
    const d = new Date(sale.date);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function buildOrderPayload(sale, auth, resolveProduct) {
  const items = parseJson(sale.items, []);
  const totals = parseJson(sale.totals, {});
  const mappedItems = [];
  const skipped = [];

  for (const item of items) {
    const resolved = resolveProduct(item);
    if (!resolved) {
      skipped.push(item);
      continue;
    }
    const qty = Math.max(1, Number(item.quantity) || 1);
    const price = Number(item.price ?? item.unitPrice) || 0;
    mappedItems.push({
      productId: resolved.productId,
      name: String(item.name || ''),
      quantity: qty,
      price,
      total: Number(item.total) || price * qty,
    });
  }

  if (mappedItems.length === 0) {
    return { ok: false, reason: 'no_mappable_items', skipped };
  }

  return {
    ok: true,
    payload: {
      storeId: auth.storeId,
      deviceId: auth.deviceId,
      deviceToken: auth.deviceToken,
      localSaleId: `hist-${sale.id}`,
      composedProductSource: auth.composedProductSource,
      paymentMethod: String(sale.paymentMethod || 'cash').trim() || 'cash',
      timestamp: toIsoTimestamp(sale),
      items: mappedItems,
      totals: {
        subtotal: Number(totals.subtotal) || 0,
        taxAmount: Number(totals.tax ?? totals.taxAmount) || 0,
        discountAmount: Number(totals.discount ?? totals.discountAmount) || 0,
        total: Number(totals.total) || 0,
      },
    },
    skipped,
  };
}

async function postOrder(payload) {
  const response = await fetch(`${API_BASE}/pos/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    return;
  }

  const db = loadSqlite(args.db);
  const auth = readGrabioAuth(db, args);

  if (!auth.storeId || !auth.deviceId || !auth.deviceToken) {
    console.error('Grabio not paired in this database. Pair POS first, or pass --store-id --device-id --device-token');
    process.exit(1);
  }

  console.log(`Mode: ${args.execute ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`DB: ${args.db}`);
  console.log(`Store: ${auth.storeId}`);
  console.log(`Device: ${auth.deviceId}`);
  console.log(`composedProductSource: ${auth.composedProductSource} (pos = no stock re-deduction)`);

  const localProducts = loadLocalProducts(db);
  let catalog = [];
  try {
    catalog = await fetchGrabioCatalog(auth);
    console.log(`Grabio catalog: ${catalog.length} products`);
  } catch (error) {
    console.warn(`Catalog fetch failed: ${error.message} — using local IDs as fallback`);
  }

  const resolveProduct = buildProductResolver(localProducts, catalog);
  const sales = db
    .prepare('SELECT id, timestamp, date, items, totals, paymentMethod, receiptNumber FROM sales ORDER BY id ASC')
    .all();

  const limited = args.limit > 0 ? sales.slice(0, args.limit) : sales;
  console.log(`Sales in DB: ${sales.length} | processing: ${limited.length}`);

  const stats = {
    ready: 0,
    skipped: 0,
    posted: 0,
    existed: 0,
    failed: 0,
  };

  for (const sale of limited) {
    const built = buildOrderPayload(sale, auth, resolveProduct);
    if (!built.ok) {
      stats.skipped += 1;
      if (args.dryRun && stats.skipped <= 5) {
        console.log(`  skip sale #${sale.id} (${sale.receiptNumber || 'no receipt'}): ${built.reason}`);
      }
      continue;
    }

    stats.ready += 1;

    if (args.dryRun) {
      if (stats.ready <= 5) {
        console.log(
          `  ok sale #${sale.id} → localSaleId=hist-${sale.id}, items=${built.payload.items.length}, total=${built.payload.totals.total}`,
        );
      }
      continue;
    }

    const { response, data } = await postOrder(built.payload);
    if (response.ok && data.success) {
      if (data.alreadyExisted) stats.existed += 1;
      else stats.posted += 1;
      console.log(`  ✓ sale #${sale.id} → orderId=${data.orderId}${data.alreadyExisted ? ' (already existed)' : ''}`);
    } else {
      stats.failed += 1;
      console.error(`  ✗ sale #${sale.id} HTTP ${response.status}: ${data.error || 'unknown'}`);
    }

    if (args.delayMs > 0) await sleep(args.delayMs);
  }

  console.log('\nSummary:', stats);

  if (args.dryRun) {
    console.log('\nRun with --execute to POST. Start with --execute --limit 5 to test a batch.');
  }

  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
