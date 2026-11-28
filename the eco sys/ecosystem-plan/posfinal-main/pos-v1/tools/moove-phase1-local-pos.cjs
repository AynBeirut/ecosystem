/**
 * Writes Phase1 sale + refund into local POS SQLite (same DB Electron uses), then pushes via cloud API.
 */
const fs = require('fs');
const { openDb, getGrabioAuth, getSampleProduct, DEFAULT_DB } = require('./lib/read-pos-auth.cjs');

const stamp = Date.now();
const day = new Date().toISOString().slice(0, 10);

async function post(api, path, body) {
  const res = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  return { status: res.status, ok: res.ok, data };
}

async function main() {
  const auth = await getGrabioAuth();
  const product = await getSampleProduct();
  if (!product) throw new Error('No sellable product in local DB');

  const db = await openDb();
  const ts = new Date().toISOString();
  const items = [
    {
      id: product.id,
      productId: product.id,
      name: product.name,
      quantity: 1,
      price: Number(product.price) || 1,
      total: Number(product.price) || 1,
      type: product.type || 'item'
    }
  ];
  const totals = {
    subtotal: items[0].total,
    tax: 0,
    total: items[0].total,
    discount: 0,
    taxEnabled: false
  };
  const receiptNumber = `SALE-P1-${stamp}`;
  const notes = JSON.stringify({
    grabio: {
      localSaleId: `${day}-local-${stamp}`,
      displayTicket: receiptNumber.replace('SALE-', ''),
      syncStatus: 'pending'
    }
  });

  db.run(
    `INSERT INTO sales (timestamp, date, items, totals, paymentMethod, customerInfo, receiptNumber, cashierName, notes, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [
      ts,
      day,
      JSON.stringify(items),
      JSON.stringify(totals),
      'Cash',
      JSON.stringify({ name: 'Phase1 Local POS', phone: '+96170000888' }),
      receiptNumber,
      'admin',
      notes
    ]
  );

  const saleIdRes = db.exec('SELECT last_insert_rowid() as id');
  const saleId = saleIdRes[0].values[0][0];
  const localSaleId = `${day}-local-${stamp}`;

  const orderBody = {
    ...auth,
    localSaleId,
    displayTicket: receiptNumber.replace('SALE-', ''),
    composedProductSource: auth.composedProductSource,
    paymentMethod: 'cash',
    customerName: 'Phase1 Local POS',
    customerPhone: '+96170000888',
    timestamp: ts,
    items: items.map((i) => ({
      productId: String(i.productId),
      name: i.name,
      quantity: i.quantity,
      price: i.price,
      total: i.total
    })),
    totals: {
      subtotal: totals.subtotal,
      taxAmount: 0,
      discountAmount: 0,
      total: totals.total
    }
  };

  const order = await post(auth.apiBase, '/pos/orders', orderBody);
  const invoice = order.data?.invoiceNumber || null;

  db.run(
    `UPDATE sales SET notes = ? WHERE id = ?`,
    [
      JSON.stringify({
        grabio: {
          localSaleId,
          displayTicket: receiptNumber.replace('SALE-', ''),
          syncStatus: order.ok ? 'synced' : 'pending',
          invoiceNumber: invoice,
          orderId: order.data?.orderId || null,
          lastSyncAt: new Date().toISOString()
        }
      }),
      saleId
    ]
  );

  const refundAmount = Math.min(1, totals.total);
  db.run(
    `INSERT INTO refunds (saleId, originalSaleDate, refundAmount, refundType, refundItems, reason, approvedBy, approverUsername, approverRole, processedBy, timestamp, receiptNumber, paymentMethod, notes, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [
      saleId,
      day,
      refundAmount,
      'partial',
      JSON.stringify(items),
      'phase1 local refund',
      1,
      'admin',
      'admin',
      'admin',
      Date.now(),
      `REF-P1-${stamp}`,
      'Cash',
      `Phase1 refund for ${receiptNumber}`
    ]
  );
  const refundId = db.exec('SELECT last_insert_rowid() as id')[0].values[0][0];

  const refund = await post(auth.apiBase, '/pos/refunds', {
    ...auth,
    refunds: [
      {
        id: String(refundId),
        saleId: localSaleId,
        localSaleId,
        refundAmount,
        refundType: 'partial',
        refundItems: items,
        reason: 'phase1 local refund',
        approvedBy: 'admin',
        processedBy: 'admin',
        timestamp: new Date().toISOString(),
        paymentMethod: 'cash'
      }
    ]
  });

  const outPath = DEFAULT_DB;
  fs.writeFileSync(outPath, Buffer.from(db.export()));

  console.log(
    JSON.stringify(
      {
        localDb: outPath,
        saleId,
        receiptNumber,
        localSaleId,
        cloudOrder: order,
        cloudRefund: refund,
        invoiceNumber: invoice
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
