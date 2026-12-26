const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadGrabioSyncWithFetch(fetchImpl) {
    const context = {
        window: {},
        document: { readyState: 'loading', addEventListener() {} },
        console: { log() {}, error() {}, warn() {} },
        crypto,
        AbortController,
        setTimeout,
        clearTimeout,
        fetch: fetchImpl,
        getGrabioApiUrl: (p) => `https://example.invalid${p}`,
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

test('grabioPostJson aborts stalled fetch within timeoutMs instead of hanging', async () => {
    const hangingFetch = (_url, opts) => new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
            opts.signal.addEventListener('abort', () => {
                const err = new Error('The operation was aborted');
                err.name = 'AbortError';
                reject(err);
            });
        }
    });
    const ctx = loadGrabioSyncWithFetch(hangingFetch);
    const start = Date.now();
    await assert.rejects(
        () => ctx.grabioPostJson('/pos/orders', { test: true }, { timeoutMs: 80 }),
        (err) => err && err.name === 'AbortError' && ctx.isTransientNetworkError(err)
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1000, `Expected quick abort, took ${elapsed}ms`);
});

test('isTransientNetworkError recognizes timeout and abort errors', () => {
    const ctx = loadGrabioSyncWithFetch(() => Promise.reject(new Error('unused')));
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    assert.equal(ctx.isTransientNetworkError(abortErr), true);
    assert.equal(ctx.isTransientNetworkError(new Error('Request timed out')), true);
});
