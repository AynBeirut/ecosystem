const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadGrabioSync() {
    const context = {
        window: {},
        document: { readyState: 'loading', addEventListener() {} },
        console: { log() {}, error() {}, warn() {} },
        crypto,
        setTimeout,
        clearTimeout,
        getGrabioConfig: () => ({
            storeId: 'store-test-1',
            deviceId: 'dev-test-1',
            deviceToken: 'tok-test-1',
            apiBase: 'https://example.invalid',
            composedProductSource: 'platform',
        }),
        isGrabioPaired: () => true,
    };
    vm.createContext(context);
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '../js/grabio/grabio-sync.js'), 'utf8'),
        context
    );
    return context;
}

test('bare numeric refund IDs across terminals or DB resets never collide', () => {
    const ctx = loadGrabioSync();
    const first = ctx.toGrabioRefundPayload({
        id: '1',
        saleId: 'sale-100',
        refundAmount: 12.5,
        refundType: 'full',
    });
    const second = ctx.toGrabioRefundPayload({
        id: '1',
        saleId: 'sale-200',
        refundAmount: 8.0,
        refundType: 'full',
    });

    assert.equal(first.refunds.length, 1);
    assert.equal(second.refunds.length, 1);
    const id1 = first.refunds[0].id;
    const id2 = second.refunds[0].id;
    assert.match(id1, /^ref-[0-9a-f-]+$/i);
    assert.match(id2, /^ref-[0-9a-f-]+$/i);
    assert.notEqual(id1, id2);
    assert.ok(!id1.includes('/'));
    assert.ok(!id2.includes('/'));
    assert.equal(first.refunds[0].localRefundId, '1');
});

test('persisted grabioRefundId and queued ref- IDs stay idempotent on retry', () => {
    const ctx = loadGrabioSync();
    const stableId = ctx.grabioFreshRefundKey();
    const fromPersisted = ctx.toGrabioRefundPayload({
        id: '1',
        grabioRefundId: stableId,
        localRefundId: '1',
        saleId: 'sale-100',
        refundAmount: 12.5,
        refundType: 'full',
    });
    const retried = ctx.toGrabioRefundPayload(fromPersisted);

    assert.equal(fromPersisted.refunds[0].id, stableId);
    assert.equal(retried.refunds[0].id, stableId);
    assert.equal(retried.refunds[0].localRefundId, '1');
});
