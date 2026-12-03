const { getGrabioAuth } = require('./lib/read-pos-auth.cjs');

async function main() {
  const auth = await getGrabioAuth();
  const api = auth.apiBase || 'https://us-central1-market-flow-7b074.cloudfunctions.net/api';
  const q = new URLSearchParams({
    storeId: auth.storeId,
    deviceId: auth.deviceId,
    deviceToken: auth.deviceToken
  });
  const res = await fetch(`${api}/pos/online-orders?${q}`);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 400) };
  }
  const unpaid = (data.orders || []).filter(
    (o) => o.paymentStatus === 'unpaid' || o.paymentStatus === 'partial'
  );
  console.log(
    JSON.stringify(
      {
        http: res.status,
        success: data.success,
        orderCount: (data.orders || []).length,
        openUnpaid: data.openUnpaid,
        unpaidSample: unpaid.slice(0, 5).map((o) => ({
          invoice: o.invoiceNumber,
          customer: o.customerName,
          total: o.total,
          paid: o.amountPaid,
          paymentStatus: o.paymentStatus
        })),
        error: data.error || (res.status === 404 ? 'Deploy GET /pos/online-orders first' : undefined)
      },
      null,
      2
    )
  );
  process.exit(res.ok && data.success ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
