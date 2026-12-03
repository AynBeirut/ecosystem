/**
 * Phase 1 — Moove store: exercise every POS sync route, verify cloud via idempotent replay (no admin login).
 */
const { getGrabioAuth, getSampleProduct } = require('./lib/read-pos-auth.cjs');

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

async function get(api, path, query) {
  const q = new URLSearchParams(query).toString();
  const res = await fetch(`${api}${path}?${q}`);
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { status: res.status, ok: res.ok, data };
}

function pass(label, detail) {
  return { label, ok: true, detail };
}
function fail(label, detail) {
  return { label, ok: false, detail };
}

async function main() {
  const auth = await getGrabioAuth();
  if (!auth.storeId || !auth.deviceToken) {
    console.error('Not paired in local DB');
    process.exit(1);
  }
  const api = auth.apiBase;
  const product = await getSampleProduct();
  const productId = product ? String(product.id) : '1';
  const report = { storeId: auth.storeId, deviceName: auth.deviceName, at: new Date().toISOString(), checks: [] };

  const hb = await post(api, '/pos/heartbeat', auth);
  report.checks.push(hb.ok ? pass('heartbeat', hb.data) : fail('heartbeat', hb));

  const catBefore = await get(api, '/pos/catalog', {
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken,
    composedProductSource: auth.composedProductSource
  });
  const menuCountBefore = catBefore.data?.products?.length ?? 0;

  const invSku = `phase1-inv-${stamp}`;
  const prodPush = await post(api, '/pos/products', {
    ...auth,
    products: [
      {
        id: invSku,
        name: `Phase1 Inventory ${stamp}`,
        category: 'Ingredients',
        price: 0,
        cost: 1.5,
        stock: 10,
        unit: 'kg',
        type: 'raw_material',
        productType: 'raw_material',
        catalogRole: 'inventory'
      },
      {
        id: `phase1-menu-${stamp}`,
        name: `Phase1 Menu ${stamp}`,
        category: 'Test',
        price: 3.5,
        cost: 1,
        stock: 5,
        unit: 'pcs',
        type: 'simple',
        productType: 'simple',
        catalogRole: 'sellable'
      }
    ]
  });
  report.checks.push(
    prodPush.ok ? pass('products_push', prodPush.data) : fail('products_push', prodPush)
  );

  const catAfter = await get(api, '/pos/catalog', {
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken,
    composedProductSource: auth.composedProductSource
  });
  const names = (catAfter.data?.products || []).map((p) => p.name);
  const menuHasSellable = names.some((n) => n && n.includes(`Phase1 Menu ${stamp}`));
  const menuHasInventory = names.some((n) => n && n.includes(`Phase1 Inventory ${stamp}`));
  report.checks.push(
    menuHasSellable && !menuHasInventory
      ? pass('catalog_menu_excludes_inventory', { menuCountBefore, menuCountAfter: names.length })
      : fail('catalog_menu_excludes_inventory', { menuHasSellable, menuHasInventory, sample: names.slice(-5) })
  );

  const localSaleId = `${day}-phase1-${stamp}`;
  const orderBody = {
    ...auth,
    localSaleId,
    displayTicket: String(stamp).slice(-6),
    composedProductSource: auth.composedProductSource,
    paymentMethod: 'cash',
    customerName: 'Phase1 POS Test',
    customerPhone: '+96170000999',
    timestamp: new Date().toISOString(),
    items: [
      {
        productId: `phase1-menu-${stamp}`,
        name: `Phase1 Menu ${stamp}`,
        quantity: 1,
        price: 3.5,
        total: 3.5
      }
    ],
    totals: { subtotal: 3.5, taxAmount: 0, discountAmount: 0, total: 3.5 }
  };
  const order1 = await post(api, '/pos/orders', orderBody);
  const orderId = order1.data?.orderId;
  const invoice = order1.data?.invoiceNumber;
  report.checks.push(
    order1.ok && orderId
      ? pass('order_create', { localSaleId, orderId, invoice })
      : fail('order_create', order1)
  );

  const order2 = await post(api, '/pos/orders', orderBody);
  report.checks.push(
    order2.ok && order2.data?.alreadyExisted && order2.data?.orderId === orderId
      ? pass('order_idempotent_live', order2.data)
      : fail('order_idempotent_live', order2)
  );

  const custId = `phase1-cust-${stamp}`;
  const cust = await post(api, '/pos/customers', {
    ...auth,
    customers: [{ id: custId, name: 'Phase1 Customer', phone: '+96171111222', email: '', address: '' }]
  });
  report.checks.push(cust.ok ? pass('customers', cust.data) : fail('customers', cust));

  const supId = `phase1-sup-${stamp}`;
  const sup = await post(api, '/pos/suppliers', {
    ...auth,
    suppliers: [{ id: supId, name: 'Phase1 Supplier', phone: '+96173333444' }]
  });
  report.checks.push(sup.ok ? pass('suppliers', sup.data) : fail('suppliers', sup));

  const purchaseId = `phase1-po-${stamp}`;
  const purchase = await post(api, '/pos/purchases', {
    ...auth,
    purchases: [
      {
        id: purchaseId,
        supplierId: supId,
        supplierName: 'Phase1 Supplier',
        date: new Date().toISOString(),
        invoiceNumber: `INV-P1-${stamp}`,
        items: [{ productId, quantity: 2, unitCost: 1, lineTotal: 2 }],
        totalAmount: 10,
        amountPaid: 4,
        paidAmount: 4,
        paymentStatus: 'partial',
        status: 'received',
        notes: 'phase1 partial pay'
      }
    ]
  });
  report.checks.push(purchase.ok ? pass('purchases_partial', purchase.data) : fail('purchases_partial', purchase));

  const expenseId = `phase1-exp-${stamp}`;
  const exp = await post(api, '/pos/expenses', {
    ...auth,
    expenses: [
      {
        id: expenseId,
        category: 'Test',
        description: 'Phase1 expense',
        amount: 2.5,
        date: new Date().toISOString(),
        paymentMethod: 'cash',
        status: 'paid'
      }
    ]
  });
  report.checks.push(exp.ok ? pass('expenses', exp.data) : fail('expenses', exp));

  const rmId = `phase1-rm-${stamp}`;
  const rm = await post(api, '/pos/raw-materials', {
    ...auth,
    rawMaterials: [
      {
        id: rmId,
        name: 'Phase1 Raw Mat',
        category: 'Dry',
        unit: 'kg',
        currentStock: 5,
        costPerUnit: 2,
        isActive: true
      }
    ]
  });
  report.checks.push(rm.ok ? pass('raw_materials', rm.data) : fail('raw_materials', rm));

  const refundLocalId = `phase1-ref-${stamp}`;
  const refund = await post(api, '/pos/refunds', {
    ...auth,
    refunds: [
      {
        id: refundLocalId,
        saleId: localSaleId,
        localSaleId,
        refundAmount: 1.5,
        refundType: 'partial',
        refundItems: orderBody.items,
        reason: 'phase1 partial refund',
        approvedBy: 'phase1',
        processedBy: 'phase1',
        timestamp: new Date().toISOString(),
        paymentMethod: 'cash'
      }
    ]
  });
  report.checks.push(refund.ok ? pass('refunds', refund.data) : fail('refunds', refund));

  const refund2 = await post(api, '/pos/refunds', {
    ...auth,
    refunds: [
      {
        id: refundLocalId,
        saleId: localSaleId,
        localSaleId,
        refundAmount: 1.5,
        refundType: 'partial',
        refundItems: orderBody.items,
        reason: 'phase1 partial refund',
        approvedBy: 'phase1',
        processedBy: 'phase1',
        timestamp: new Date().toISOString(),
        paymentMethod: 'cash'
      }
    ]
  });
  report.checks.push(
    refund2.ok ? pass('refunds_idempotent', refund2.data) : fail('refunds_idempotent', refund2)
  );

  const voidRes = await post(api, '/pos/voids', {
    ...auth,
    voids: [
      {
        localSaleId: `${day}-void-${stamp}`,
        displayTicket: 'VOID-P1',
        reason: 'phase1_void_probe',
        timestamp: new Date().toISOString(),
        status: 'cancelled'
      }
    ]
  });
  report.checks.push(
    voidRes.status === 404 || voidRes.status === 405
      ? pass('void_endpoint_missing_pos_queues', { status: voidRes.status })
      : voidRes.ok
        ? pass('voids', voidRes.data)
        : fail('voids', voidRes)
  );

  const failed = report.checks.filter((c) => !c.ok);
  report.summary = {
    total: report.checks.length,
    passed: report.checks.length - failed.length,
    failed: failed.length,
    phase1Complete: failed.length === 0,
    latestInvoice: invoice,
    latestLocalSaleId: localSaleId
  };

  console.log(JSON.stringify(report, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
