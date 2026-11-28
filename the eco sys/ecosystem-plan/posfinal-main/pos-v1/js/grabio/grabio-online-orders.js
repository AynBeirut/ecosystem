// ===================================
// GRABIO POS — Phase 2: platform orders → POS (paid / unpaid / partial)
// Polls GET /pos/online-orders on heartbeat + interval.
// ===================================

const GRABIO_ONLINE_ORDERS_SETTINGS = {
    cacheKey: 'grabio_online_orders_cache',
    category: 'grabio-online-orders',
    pollIntervalMs: 45 * 1000
};

let grabioOnlineOrdersCache = [];
let grabioOnlineOrdersPollTimer = null;
let grabioOnlineOrdersById = new Map();

function grabioOnlineAuthQuery(extra = {}) {
    if (typeof getGrabioConfig !== 'function') return null;
    const cfg = getGrabioConfig();
    const storeId = String(cfg.storeId || '').trim();
    const deviceId = String(cfg.deviceId || '').trim();
    const deviceToken = String(cfg.deviceToken || '').trim();
    if (!storeId || !deviceId || !deviceToken) return null;
    return new URLSearchParams({ storeId, deviceId, deviceToken, ...extra });
}

async function loadGrabioOnlineOrdersCache() {
    if (typeof getAppSetting !== 'function') return [];
    const raw = getAppSetting(GRABIO_ONLINE_ORDERS_SETTINGS.cacheKey);
    const parsed = (() => {
        try {
            return raw ? JSON.parse(raw) : [];
        } catch (e) {
            return [];
        }
    })();
    grabioOnlineOrdersCache = Array.isArray(parsed) ? parsed : [];
    grabioOnlineOrdersById = new Map(grabioOnlineOrdersCache.map((o) => [String(o.orderId), o]));
    return grabioOnlineOrdersCache;
}

async function saveGrabioOnlineOrdersCache(orders) {
    grabioOnlineOrdersCache = Array.isArray(orders) ? orders.slice(0, 200) : [];
    grabioOnlineOrdersById = new Map(grabioOnlineOrdersCache.map((o) => [String(o.orderId), o]));
    if (typeof setAppSetting === 'function') {
        await setAppSetting(
            GRABIO_ONLINE_ORDERS_SETTINGS.cacheKey,
            JSON.stringify(grabioOnlineOrdersCache),
            GRABIO_ONLINE_ORDERS_SETTINGS.category
        );
    }
}

function paymentStatusLabel(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'paid') return 'Paid';
    if (s === 'partial') return 'Partial';
    return 'Unpaid';
}

function formatGrabioMoney(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n)) return '$0.00';
    if (typeof formatMoney === 'function') return formatMoney(n);
    return `$${n.toFixed(2)}`;
}

function normalizePlatformOrder(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const total = Number(raw.total || 0);
    let amountPaid = Number(raw.amountPaid ?? raw.paidAmount);
    if (!Number.isFinite(amountPaid)) amountPaid = 0;
    let paymentStatus = String(raw.paymentStatus || '').toLowerCase();
    if (!paymentStatus) {
        if (total > 0 && amountPaid >= total - 0.005) paymentStatus = 'paid';
        else if (amountPaid > 0) paymentStatus = 'partial';
        else paymentStatus = 'unpaid';
    }
    if (paymentStatus === 'paid' && amountPaid <= 0 && total > 0) {
        amountPaid = total;
    }
    const amountDue =
        Number.isFinite(Number(raw.amountDue))
            ? Number(raw.amountDue)
            : Math.max(0, total - amountPaid);
    const updatedAt =
        raw.updatedAt || raw.syncedAt || raw.createdAt || new Date().toISOString();
    return {
        orderId: String(raw.orderId || raw.id || '').trim(),
        invoiceNumber: String(raw.invoiceNumber || '').trim(),
        customerName: String(raw.customerName || '').trim(),
        customerPhone: String(raw.customerPhone || '').trim(),
        total: Number.isFinite(total) ? total : 0,
        amountPaid,
        amountDue,
        paymentStatus,
        status: String(raw.status || 'pending').trim(),
        source: String(raw.source || raw.orderChannel || 'web').trim(),
        updatedAt,
        createdAt: raw.createdAt || updatedAt,
        itemCount: Number(raw.itemCount) || 0
    };
}

function updateGrabioOnlineOrdersBadge() {
    const badge = document.getElementById('grabio-online-orders-badge');
    if (!badge) return;
    const open = grabioOnlineOrdersCache.filter(
        (o) => o.paymentStatus === 'unpaid' || o.paymentStatus === 'partial'
    ).length;
    if (open > 0) {
        badge.textContent = String(open);
        badge.classList.remove('d-none');
    } else {
        badge.classList.add('d-none');
    }
}

function renderGrabioOnlineOrdersModal() {
    const body = document.getElementById('grabio-online-orders-body');
    if (!body) return;
    const rows = grabioOnlineOrdersCache
        .slice()
        .sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
    if (rows.length === 0) {
        body.innerHTML =
            '<p style="padding:16px;color:#666;">No platform orders in cache yet. New web/V·POS orders appear here after sync.</p>';
        return;
    }
    body.innerHTML = `
        <table class="grabio-online-orders-table">
            <thead>
                <tr>
                    <th>Invoice</th>
                    <th>Customer</th>
                    <th>Total</th>
                    <th>Paid</th>
                    <th>Due</th>
                    <th>Payment</th>
                    <th>Status</th>
                </tr>
            </thead>
            <tbody>
                ${rows
                    .map((o) => {
                        const pay = String(o.paymentStatus || 'unpaid').toLowerCase();
                        const payClass =
                            pay === 'paid' ? 'is-paid' : pay === 'partial' ? 'is-partial' : 'is-unpaid';
                        const inv = o.invoiceNumber || 'pending';
                        return `<tr>
                            <td>${inv}</td>
                            <td>${o.customerName || '—'}<br><small>${o.customerPhone || ''}</small></td>
                            <td>${formatGrabioMoney(o.total)}</td>
                            <td>${formatGrabioMoney(o.amountPaid)}</td>
                            <td>${formatGrabioMoney(o.amountDue)}</td>
                            <td><span class="grabio-pay-pill ${payClass}">${paymentStatusLabel(pay)}</span></td>
                            <td>${o.status || '—'}</td>
                        </tr>`;
                    })
                    .join('')}
            </tbody>
        </table>`;
}

function showGrabioOnlineOrdersModal() {
    const modal = document.getElementById('grabio-online-orders-modal');
    if (!modal) return;
    renderGrabioOnlineOrdersModal();
    modal.style.display = 'flex';
}

function closeGrabioOnlineOrdersModal() {
    const modal = document.getElementById('grabio-online-orders-modal');
    if (modal) modal.style.display = 'none';
}

function notifyGrabioPlatformOrderChanges({ newOrders = [], paymentUpdates = [] }) {
    if (typeof showNotification !== 'function') return;
    newOrders.forEach((o) => {
        const pay = paymentStatusLabel(o.paymentStatus);
        showNotification(
            `Grabio order ${o.invoiceNumber || o.orderId}: ${pay} — ${formatGrabioMoney(o.total)}`,
            o.paymentStatus === 'paid' ? 'success' : 'info'
        );
    });
    paymentUpdates.forEach(({ order, from, to }) => {
        showNotification(
            `Order ${order.invoiceNumber || order.orderId}: ${paymentStatusLabel(from)} → ${paymentStatusLabel(to)}`,
            to === 'paid' ? 'success' : 'info'
        );
    });
}

function mergeGrabioOnlineOrders(incoming, options = {}) {
    const list = Array.isArray(incoming) ? incoming : [];
    const newOrders = [];
    const paymentUpdates = [];
    const merged = new Map(grabioOnlineOrdersById);

    for (const order of list) {
        if (!order || !order.orderId) continue;
        const id = String(order.orderId);
        const prev = merged.get(id);
        if (!prev) {
            newOrders.push(order);
            merged.set(id, order);
            continue;
        }
        const prevPay = String(prev.paymentStatus || '').toLowerCase();
        const nextPay = String(order.paymentStatus || '').toLowerCase();
        if (prevPay && nextPay && prevPay !== nextPay) {
            paymentUpdates.push({ order, from: prevPay, to: nextPay });
        }
        merged.set(id, { ...prev, ...order });
    }

    const cache = Array.from(merged.values());
    if (!options.silent) {
        if (paymentUpdates.length) {
            notifyGrabioPlatformOrderChanges({ newOrders: [], paymentUpdates });
        }
        if (newOrders.length) {
            if (typeof notifyGrabioOnlineOrders === 'function') {
                notifyGrabioOnlineOrders(newOrders);
            } else {
                notifyGrabioPlatformOrderChanges({ newOrders, paymentUpdates: [] });
            }
        }
    }
    return cache;
}

async function pollGrabioPlatformOrders(options = {}) {
    if (
        typeof fetch !== 'function' ||
        typeof getGrabioApiUrl !== 'function' ||
        typeof isGrabioPaired !== 'function' ||
        !isGrabioPaired()
    ) {
        return { success: false, skipped: true, reason: 'not_paired' };
    }

    if (typeof isGrabioEventEndpointCoolingDown === 'function' &&
        isGrabioEventEndpointCoolingDown('online-orders')) {
        return { success: false, skipped: true, reason: 'endpoint_unavailable' };
    }

    await loadGrabioOnlineOrdersCache();
    const since =
        (typeof getGrabioOnlineOrdersCursor === 'function' && (await getGrabioOnlineOrdersCursor())) ||
        '';
    const query = grabioOnlineAuthQuery(since ? { since } : {});
    if (!query) return { success: false, skipped: true };

    try {
        const response = await fetch(`${getGrabioApiUrl('/pos/online-orders')}?${query.toString()}`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' }
        });

        if (response.status === 404 || response.status === 405) {
            if (typeof markGrabioEventEndpointUnavailable === 'function') {
                markGrabioEventEndpointUnavailable('online-orders');
            }
            return { success: false, skipped: true, reason: 'endpoint_unavailable', status: response.status };
        }

        let data = {};
        try {
            data = await response.json();
        } catch (e) {
            data = {};
        }

        if (response.status === 401) {
            if (typeof stopGrabioHeartbeat === 'function') stopGrabioHeartbeat();
            if (typeof openGrabioPairingModal === 'function') openGrabioPairingModal();
            throw new Error('Grabio session expired. Re-pair this POS device.');
        }

        if (!response.ok || data.success === false) {
            throw new Error(data.message || data.error || `Online order pull failed (HTTP ${response.status})`);
        }

        const orders = (Array.isArray(data.orders) ? data.orders : [])
            .map(normalizePlatformOrder)
            .filter(Boolean);
        const cache = mergeGrabioOnlineOrders(orders, { silent: options.silent });
        await saveGrabioOnlineOrdersCache(cache);

        const nextCursor =
            data.nextCursor ||
            data.cursor ||
            (orders.length ? orders[orders.length - 1].updatedAt : since);
        if (typeof setGrabioOnlineOrdersCursor === 'function' && nextCursor) {
            await setGrabioOnlineOrdersCursor(nextCursor);
        }

        updateGrabioOnlineOrdersBadge();
        if (document.getElementById('grabio-online-orders-modal')?.style.display === 'flex') {
            renderGrabioOnlineOrdersModal();
        }

        return {
            success: true,
            orders,
            openUnpaid: data.openUnpaid,
            nextCursor,
            cachedCount: cache.length
        };
    } catch (error) {
        if (!options.silent) {
            console.warn('[Grabio] Platform order poll failed:', error);
        }
        return { success: false, error: error.message || String(error) };
    }
}

function startGrabioOnlineOrdersPolling() {
    if (grabioOnlineOrdersPollTimer) return;
    grabioOnlineOrdersPollTimer = setInterval(() => {
        if (typeof isGrabioPaired === 'function' && isGrabioPaired()) {
            pollGrabioPlatformOrders({ silent: true }).catch(() => {});
        }
    }, GRABIO_ONLINE_ORDERS_SETTINGS.pollIntervalMs);
}

async function initGrabioOnlineOrders() {
    await loadGrabioOnlineOrdersCache();
    updateGrabioOnlineOrdersBadge();
    const btn = document.getElementById('grabio-online-orders-btn');
    if (btn && !btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', () => {
            pollGrabioPlatformOrders({ silent: false }).finally(showGrabioOnlineOrdersModal);
        });
    }
    if (typeof isGrabioPaired === 'function' && isGrabioPaired()) {
        startGrabioOnlineOrdersPolling();
        pollGrabioPlatformOrders({ silent: true }).catch(() => {});
    }
}

if (typeof window !== 'undefined') {
    window.pollGrabioPlatformOrders = pollGrabioPlatformOrders;
    window.showGrabioOnlineOrdersModal = showGrabioOnlineOrdersModal;
    window.closeGrabioOnlineOrdersModal = closeGrabioOnlineOrdersModal;
    window.initGrabioOnlineOrders = initGrabioOnlineOrders;
    window.getGrabioOnlineOrdersCache = () => grabioOnlineOrdersCache.slice();

    const boot = () => {
        if (window.dbReady && typeof window.dbReady.then === 'function') {
            window.dbReady.then(initGrabioOnlineOrders).catch(initGrabioOnlineOrders);
        } else {
            setTimeout(initGrabioOnlineOrders, 1200);
        }
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
}
