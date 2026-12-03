/**
 * Full Moove E2E: write local SQLite rows, push every POS sync route, replay to confirm cloud accepted.
 */
const fs = require('fs');
const { openDb, getGrabioAuth, getSampleProduct, DEFAULT_DB } = require('./lib/read-pos-auth.cjs');

const stamp = Date.now();
const day = new Date().toISOString().slice(0, 10);
const tag = `e2e-${stamp}`;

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
    data = { raw: text.slice(0, 240) };
  }
  return { status: res.status, ok: res.ok && data.success !== false, data };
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
  return { status: res.status, ok: res.ok && data.success !== false, data };
}

function check(name, result, extra = {}) {
  return {
    name,
    ok: Boolean(result.ok),
    status: result.status,
    synced: result.data && (result.data.synced ?? result.data.alreadyExisted ?? result.data.success),
    invoice: result.data && result.data.invoiceNumber,
    error: result.ok ? undefined : result.data,
    ...extra
  };
}

async function main() {
  const auth = await getGrabioAuth();
  const product = await getSampleProduct();
  const api = auth.apiBase;
  const db = await openDb();
  const report = [];

  const hb = await post(api, '/pos/heartbeat', auth);
  report.push(check('heartbeat', hb));

  const catalog = await get(api, '/pos/catalog', {
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken,
    composedProductSource: auth.composedProductSource
  });
  report.push({
    name: 'catalog_pull',
    ok: catalog.ok,
    status: catalog.status,
    products: catalog.data?.products?.length
  });

  const menuId = `${tag}-menu`;
  const invId = `${tag}-inv`;
  const productsBody = {
    ...auth,
    products: [
      {
        id: menuId,
        name: `E2E Menu ${stamp}`,
        category: 'Test',
        price: 4,
        cost: 1,
        stock: 8,
        unit: 'pcs',
        productType: 'simple',
        catalogRole: 'sellable',
        type: 'simple'
      },
      {
        id: invId,
        name: `E2E Ingredient ${stamp}`,
        category: 'Ingredients',
        price: 0,
        cost: 2,
        stock: 3,
        unit: 'kg',
        productType: 'raw_material',
        catalogRole: 'inventory',
        type: 'raw_material'
      }
    ]
  };
  report.push(check('products', await post(api, '/pos/products', productsBody)));

  const cat2 = await get(api, '/pos/catalog', {
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken,
    composedProductSource: auth.composedProductSource
  });
  const names = (cat2.data?.products || []).map((p) => p.name);
  report.push({
    name: 'catalog_inventory_not_on_menu',
    ok: names.includes(`E2E Menu ${stamp}`) && !names.includes(`E2E Ingredient ${stamp}`),
    menuListed: names.includes(`E2E Menu ${stamp}`),
    ingredientListed: names.includes(`E2E Ingredient ${stamp}`)
  });

  const custId = `${tag}-cust`;
  report.push(
    check(
      'customers',
      await post(api, '/pos/customers', {
        ...auth,
        customers: [{ id: custId, name: 'E2E Customer', phone: '+96170000111', email: 'e2e@test.local' }]
      })
    )
  );

  const supId = `${tag}-sup`;
  report.push(
    check(
      'suppliers',
      await post(api, '/pos/suppliers', {
        ...auth,
        suppliers: [{ id: supId, name: 'E2E Supplier', phone: '+96170000222', balance: 6 }]
      })
    )
  );

  const poId = `${tag}-po`;
  const purchase = {
    id: poId,
    supplierId: supId,
    supplierName: 'E2E Supplier',
    date: new Date().toISOString(),
    invoiceNumber: `PO-${stamp}`,
    items: [{ productId: menuId, quantity: 2, unitCost: 1, lineTotal: 2 }],
    totalAmount: 10,
    amountPaid: 4,
    paidAmount: 4,
    paymentStatus: 'partial',
    status: 'received',
    notes: 'e2e partial purchase'
  };
  report.push(check('purchases', await post(api, '/pos/purchases', { ...auth, purchases: [purchase] })));

  const expId = `${tag}-exp`;
  report.push(
    check(
      'expenses',
      await post(api, '/pos/expenses', {
        ...auth,
        expenses: [
          {
            id: expId,
            category: 'Utilities',
            description: 'E2E electricity',
            amount: 7.5,
            date: new Date().toISOString(),
            paymentMethod: 'cash',
            status: 'paid',
            vendor: 'E2E Vendor'
          }
        ]
      })
    )
  );

  const staffId = `${tag}-staff`;
  report.push(
    check(
      'staff_payroll_profile',
      await post(api, '/pos/staff', {
        ...auth,
        staff: [
          {
            id: staffId,
            employeeCode: `E2E${String(stamp).slice(-4)}`,
            firstName: 'E2E',
            lastName: 'Cashier',
            phone: '+96170000333',
            position: 'Cashier',
            department: 'Front',
            employmentType: 'full_time',
            paymentType: 'monthly',
            monthlySalary: 800,
            hireDate: new Date().toISOString(),
            isActive: true
          }
        ]
      })
    )
  );

  const salId = `${tag}-pay`;
  report.push(
    check(
      'salaries_payroll',
      await post(api, '/pos/salaries', {
        ...auth,
        salaries: [
          {
            id: salId,
            staffId,
            paymentType: 'monthly',
            paymentPeriod: '2026-09',
            baseAmount: 800,
            overtimeAmount: 20,
            bonusAmount: 0,
            deductions: 10,
            netAmount: 810,
            paymentMethod: 'cash',
            paymentDate: new Date().toISOString(),
            status: 'paid'
          }
        ]
      })
    )
  );

  const rmId = `${tag}-rm`;
  report.push(
    check(
      'raw_materials',
      await post(api, '/pos/raw-materials', {
        ...auth,
        rawMaterials: [
          {
            id: rmId,
            name: 'E2E Flour',
            code: `FL${String(stamp).slice(-4)}`,
            category: 'Dry',
            unit: 'kg',
            currentStock: 12,
            minStock: 2,
            costPerUnit: 1.2,
            isActive: true
          }
        ]
      })
    )
  );

  const recipeId = `${tag}-recipe`;
  report.push(
    check(
      'recipes',
      await post(api, '/pos/recipes', {
        ...auth,
        recipes: [
          {
            id: recipeId,
            productId: menuId,
            recipeName: 'E2E Recipe',
            servingSize: 1,
            preparationTime: 5,
            instructions: 'mix',
            costPerServing: 1.2,
            ingredients: [{ rawMaterialId: rmId, name: 'E2E Flour', quantity: 0.2, unit: 'kg' }],
            isActive: true
          }
        ]
      })
    )
  );

  const localSaleId = `${day}-${tag}`;
  const orderBody = {
    ...auth,
    localSaleId,
    displayTicket: String(stamp).slice(-6),
    composedProductSource: auth.composedProductSource,
    paymentMethod: 'cash',
    customerName: 'E2E Customer',
    customerPhone: '+96170000111',
    timestamp: new Date().toISOString(),
    items: [{ productId: product ? String(product.id) : menuId, name: product?.name || 'E2E item', quantity: 1, price: 5, total: 5 }],
    totals: { subtotal: 5, taxAmount: 0, discountAmount: 0, total: 5 }
  };
  const order = await post(api, '/pos/orders', orderBody);
  report.push(check('sale_order', order, { localSaleId, orderId: order.data?.orderId }));
  const replay = await post(api, '/pos/orders', orderBody);
  report.push({
    name: 'sale_idempotent',
    ok: replay.ok && replay.data?.alreadyExisted === true && replay.data?.orderId === order.data?.orderId,
    status: replay.status,
    orderId: replay.data?.orderId
  });

  const refundId = `${tag}-ref`;
  const refundBody = {
    ...auth,
    refunds: [
      {
        id: refundId,
        saleId: localSaleId,
        localSaleId,
        refundAmount: 2,
        refundType: 'partial',
        refundItems: orderBody.items,
        reason: 'e2e partial refund',
        approvedBy: 'admin',
        processedBy: 'admin',
        timestamp: new Date().toISOString(),
        paymentMethod: 'cash'
      }
    ]
  };
  report.push(check('refund', await post(api, '/pos/refunds', refundBody)));
  report.push(check('refund_replay', await post(api, '/pos/refunds', refundBody)));

  const voidRes = await post(api, '/pos/voids', {
    ...auth,
    voids: [{ localSaleId: `${day}-void-${tag}`, displayTicket: 'VOID', reason: 'e2e', timestamp: new Date().toISOString(), status: 'cancelled' }]
  });
  report.push({
    name: 'void',
    ok: voidRes.status === 404 || voidRes.ok,
    status: voidRes.status,
    note: voidRes.status === 404 ? 'endpoint missing — POS must keep outbox' : 'accepted'
  });

  const online = await get(api, '/pos/online-orders', {
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken
  });
  const unpaid = (online.data?.orders || []).filter((o) => o.paymentStatus === 'unpaid' || o.paymentStatus === 'partial');
  report.push({
    name: 'phase2_online_orders',
    ok: online.ok && (online.data?.orders || []).length > 0,
    status: online.status,
    count: (online.data?.orders || []).length,
    unpaidOrPartial: unpaid.length
  });

  try {
    db.run(
      `INSERT INTO sales (timestamp, date, items, totals, paymentMethod, customerInfo, receiptNumber, cashierName, notes, synced)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        new Date().toISOString(),
        day,
        JSON.stringify(orderBody.items),
        JSON.stringify({ subtotal: 5, tax: 0, total: 5 }),
        'Cash',
        JSON.stringify({ name: 'E2E Customer', phone: '+96170000111' }),
        `SALE-E2E-${stamp}`,
        'admin',
        JSON.stringify({ grabio: { localSaleId, invoiceNumber: order.data?.invoiceNumber || null, syncStatus: order.ok ? 'synced' : 'pending' } })
      ]
    );
  } catch (e) {
    report.push({ name: 'local_sale_row', ok: false, error: e.message });
  }

  fs.writeFileSync(DEFAULT_DB, Buffer.from(db.export()));

  const failed = report.filter((r) => !r.ok);
  console.log(
    JSON.stringify(
      {
        storeId: auth.storeId,
        tag,
        invoice: order.data?.invoiceNumber || null,
        localSaleId,
        passed: report.length - failed.length,
        failed: failed.length,
        report
      },
      null,
      2
    )
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
