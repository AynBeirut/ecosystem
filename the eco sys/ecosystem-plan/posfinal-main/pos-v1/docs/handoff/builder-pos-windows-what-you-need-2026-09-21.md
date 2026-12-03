# Windows POS builder — what you need (2026-09-21)

**Correction (2026-09-25):** Cloud returns **`ORD-000001`**, not `INV-000001`. Show `invoiceNumber` from `POST /pos/orders`. There is still **no** `POST /pos/voids`.

You work only in `pos-v1` on Windows. Do not hunt a Linux `functions` folder. Do not deploy `functions:api`. Cloud deploy stays on the Linux machine.

API: `https://us-central1-market-flow-7b074.cloudfunctions.net/api`  
Auth every call: `{ storeId, deviceId, deviceToken }` from pairing.  
This is the POS **product** for every store. No store-id hardcode.

---

## Paste brief (authoritative for finish work)

```text
API: https://us-central1-market-flow-7b074.cloudfunctions.net/api
Auth every call: { storeId, deviceId, deviceToken }

Finish in pos-v1 only. Do not deploy functions.

1. localSaleId unique forever (uuid or yyyyMMdd-seq). Ticket # may recycle. Never print localSaleId or pos-{storeId}-…
2. After POST /pos/orders, show response invoiceNumber (ORD-000001). Until then: "pending sync". Do not send ORD-YYYY-MM-DD-…
3. Refunds: POST /pos/refunds
   { refunds: [{ id, saleId, refundAmount, refundType: "full"|"partial", refundItems, reason, paymentMethod, timestamp }] }
   saleId = that sale's localSaleId. Today total = sales − refunds − voids.
4. Delete/void: queue locally. Do not overwrite another sale. No void route yet — report the payload you need.
5. Menu: catalogRole "inventory" for raw materials. Do not put them on the sellable menu.
6. Purchases: amountPaid + paymentStatus (paid|partial|unpaid). Show PO-000001 from the purchase sync response.

Done when: refund hits cloud, next day does not overwrite yesterday, ticket shows ORD-000001 after sync.
```

---

## Document numbers (locked — corrected)

Date is saved on the sale/purchase (`timestamp` / `date`). **Date is not part of the number.**

Wrong: `ORD-2026-09-21-000009`, `PO-2026-09-21-001`, `INV-000001` (do not invent INV locally)  
Right after sync: **`ORD-000001`** from cloud `invoiceNumber`, and **`PO-000001`** from purchase sync response.

- Ticket `#1328` may stay as a local UI number. It is not the Grabio document number.
- `localSaleId` for sync must be unique forever (uuid or `yyyyMMdd-seq`). Internal only. Do not print it.
- Until sync: show **pending sync**. Never show `pos-{storeId}-…`.

## Your job in pos-v1

1. Stop sending dated `ORD-YYYY-MM-DD-…` / `PO-YYYY-MM-DD-…`.
2. After `POST /pos/orders`, display response `invoiceNumber` (`ORD-000001`).
3. Refunds: queue `POST /pos/refunds` with body shape above. `saleId` = that sale’s `localSaleId`. Today = sales − refunds − voids.
4. Delete/void: queue locally; do not overwrite another sale. **No void HTTP route yet** — report the payload you need.
5. Raw materials: `catalogRole: "inventory"`. Not on the sellable menu.
6. Purchases: send `amountPaid` + `paymentStatus` (`paid` | `partial` | `unpaid`). Show `PO-000001` from sync response.

## Do not do

- Deploy functions, hosting, or rules
- Re-run document migration
- Ask Linux for another functions copy
- Little-Hands-only branches

## Done when

Refund hits cloud, next day does not overwrite yesterday, ticket shows **`ORD-000001`** after sync.

🔵 Trust: 93% — from the 21 Sep builder brief plus live `posSync.ts` (order number + refund body). Void route confirmed absent.
