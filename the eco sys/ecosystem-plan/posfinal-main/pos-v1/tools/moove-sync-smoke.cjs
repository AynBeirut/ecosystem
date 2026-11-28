/**
 * Moove (mooveelectro@gmail.com) sync smoke — uses pairing from C:\AynBeirutPOS-Data\pos-database.sqlite
 * Run: node tools/moove-sync-smoke.cjs
 */
const API = 'https://us-central1-market-flow-7b074.cloudfunctions.net/api';
const auth = {
  storeId: 'EZfuoNQFTJVU4cubNuckpp4K7zw2',
  deviceId: 'Imiib1I4nDretCwOqpUp',
  deviceToken: '31e3ade8ae66eaca098a00ef0d31e5879e091a3f6a142305309115b24bb62731'
};

async function post(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  let data = {};
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  return { status: res.status, ok: res.ok, data };
}

async function get(path, query) {
  const q = new URLSearchParams(query).toString();
  const res = await fetch(`${API}${path}?${q}`);
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { status: res.status, ok: res.ok, data };
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function main() {
  const stamp = Date.now();
  const localSaleId = `${todayKey()}-sync-smoke-${stamp}`;
  const results = { at: new Date().toISOString(), storeId: auth.storeId, steps: [] };

  const hb = await post('/pos/heartbeat', auth);
  results.steps.push({ step: 'heartbeat', ...hb });

  const catalog = await get('/pos/catalog', {
    ...auth,
    composedProductSource: 'platform'
  });
  const productCount = Array.isArray(catalog.data?.products) ? catalog.data.products.length : 0;
  results.steps.push({
    step: 'catalog',
    status: catalog.status,
    ok: catalog.ok,
    productCount
  });

  const firstProduct = catalog.data?.products?.[0];
  const productId = firstProduct ? String(firstProduct.id || firstProduct.productId || '1') : '1';

  const orderBody = {
    ...auth,
    localSaleId,
    composedProductSource: 'platform',
    paymentMethod: 'cash',
    customerName: 'Sync Smoke Test',
    customerPhone: '+96170000001',
    timestamp: new Date().toISOString(),
    items: [
      {
        productId,
        name: firstProduct?.name || 'Test item',
        quantity: 1,
        price: 1.0,
        total: 1.0
      }
    ],
    totals: { subtotal: 1.0, taxAmount: 0, discountAmount: 0, total: 1.0 }
  };
  const order = await post('/pos/orders', orderBody);
  results.steps.push({
    step: 'order',
    localSaleId,
    status: order.status,
    ok: order.ok,
    data: order.data
  });

  const refundId = `refund-smoke-${stamp}`;
  const refund = await post('/pos/refunds', {
    ...auth,
    refunds: [
      {
        id: refundId,
        saleId: localSaleId,
        localSaleId,
        refundAmount: 1.0,
        refundType: 'full',
        refundItems: orderBody.items,
        reason: 'sync smoke test',
        approvedBy: 'sync-smoke',
        processedBy: 'sync-smoke',
        timestamp: new Date().toISOString(),
        paymentMethod: 'cash'
      }
    ]
  });
  results.steps.push({ step: 'refund', refundId, status: refund.status, ok: refund.ok, data: refund.data });

  const voidPayload = {
    ...auth,
    voids: [
      {
        localSaleId: `${todayKey()}-void-smoke-${stamp}`,
        displayTicket: 'VOID-SMOKE',
        reason: 'sync_smoke_probe',
        timestamp: new Date().toISOString(),
        status: 'cancelled'
      }
    ]
  };
  const voidRes = await post('/pos/voids', voidPayload);
  results.steps.push({
    step: 'void',
    status: voidRes.status,
    ok: voidRes.ok,
    data: voidRes.data,
    note: voidRes.status === 404 || voidRes.status === 405 ? 'endpoint_missing_expected' : 'live'
  });

  console.log(JSON.stringify(results, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
