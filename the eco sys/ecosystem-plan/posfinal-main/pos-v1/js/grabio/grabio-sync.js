// ===================================
// GRABIO POS - SYNC (orders, refunds, voids, catalog, purchases)
// Device auth only: storeId + deviceId + deviceToken from pairing.
// ===================================

let grabioHeartbeatTimer = null;
let grabioHeartbeatInFlight = false;
let grabioPendingHeartbeat = false;
let grabioOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
let grabioSyncListenersBound = false;
let grabioQueueDrainInFlight = false;

const GRABIO_SYNC_QUEUE_SOURCE = 'grabio';
const GRABIO_ENTITY_ORDER = 'order';
const GRABIO_ENTITY_REFUND = 'refund';
const GRABIO_ENTITY_VOID = 'void';
const GRABIO_ENTITY_PURCHASE = 'purchase';
const GRABIO_ENTITY_PRODUCT = 'product';
const GRABIO_VOID_ENDPOINT_MISSING = 'void_endpoint_missing';
const GRABIO_DOC_COUNTER_INV_KEY = 'grabio_doc_counter_inv';
const GRABIO_DOC_COUNTER_PO_KEY = 'grabio_doc_counter_po';
const GRABIO_DOC_SETTINGS_CATEGORY = 'grabio';

function bindGrabioSyncListeners() {
    if (grabioSyncListenersBound || typeof window === 'undefined') return;
    grabioSyncListenersBound = true;
    window.addEventListener('online', handleGrabioOnline);
    window.addEventListener('offline', handleGrabioOffline);
}

function handleGrabioOnline() {
    grabioOnline = true;
    console.log('🌐 Grabio sync: back online');
    if (isGrabioPaired()) {
        sendGrabioHeartbeat({ reason: 'online' });
        drainGrabioQueue().catch((error) => {
            console.error('[Grabio] Failed draining queue on reconnect:', error);
        });
        startGrabioHeartbeat();
    }
}

function handleGrabioOffline() {
    grabioOnline = false;
    console.log('📡 Grabio sync: offline — heartbeat queued until online');
    grabioPendingHeartbeat = true;
}

function normalizeNumber(value, fallback = 0) {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function asString(value) {
    return value === null || value === undefined ? '' : String(value);
}

const GRABIO_FETCH_TIMEOUT_MS = 10000;

function isTransientNetworkError(error) {
    const name = asString(error && error.name).toLowerCase();
    const message = asString(error && (error.message || error.name || error)).toLowerCase();
    return (
        name === 'aborterror' ||
        message.includes('failed to fetch') ||
        message.includes('network') ||
        message.includes('err_network_changed') ||
        message.includes('load failed') ||
        message.includes('timed out') ||
        message.includes('timeout') ||
        message.includes('aborted')
    );
}

function getGrabioSyncAuth() {
    const cfg = getGrabioConfig();
    return {
        storeId: asString(cfg.storeId).trim(),
        deviceId: asString(cfg.deviceId).trim(),
        deviceToken: asString(cfg.deviceToken).trim(),
        composedProductSource: asString(cfg.composedProductSource || 'platform').trim() || 'platform'
    };
}

function getGrabioLocalProductType(apiType) {
    if (apiType === 'composed') return 'composed';
    if (apiType === 'raw_material' || apiType === 'inventory') return 'raw_material';
    return 'item';
}

function parseGrabioJson(value, fallback) {
    if (value && typeof value === 'object') return value;
    if (!value) return fallback;
    try {
        return JSON.parse(value);
    } catch (error) {
        return fallback;
    }
}

function grabioBusinessDateKey(timestamp) {
    let date;
    if (timestamp === null || timestamp === undefined || timestamp === '') {
        date = new Date();
    } else if (typeof timestamp === 'number') {
        date = new Date(timestamp);
    } else {
        date = new Date(timestamp);
    }
    if (Number.isNaN(date.getTime())) date = new Date();
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function grabioShortToken() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    }
    return Math.random().toString(16).slice(2, 10);
}

function looksLikeOpaqueGrabioId(value) {
    const text = asString(value).trim();
    if (!text) return true;
    if (/^pos-/i.test(text)) return true;
    if (isGrabioDatedDocNumber(text)) return true;
    if (isGrabioCanonicalDocNumber(text, 'ORD') || isGrabioCanonicalDocNumber(text, 'PO')) {
        return false;
    }
    if (/^ORD[-_]/i.test(text) || /^INV[-_]/i.test(text)) return true;
    if (/^[A-Za-z0-9]{18,}$/.test(text) && !/^SALE-/i.test(text)) {
        return true;
    }
    return false;
}

function isGrabioDatedDocNumber(value) {
    const text = asString(value).trim();
    // Wrong locked formats: ORD-2026-09-21-000009 / PO-2026-09-21-001
    return /^(ORD|INV|PO)-\d{4}-\d{2}-\d{2}([_-]\d+)?$/i.test(text);
}

function isGrabioCanonicalDocNumber(value, prefix) {
    const text = asString(value).trim();
    const p = asString(prefix).trim().toUpperCase();
    if (!text || !p) return false;
    return new RegExp(`^${p}-\\d{6}$`, 'i').test(text);
}

function formatGrabioDocNumber(prefix, sequence) {
    const n = Math.max(1, Math.floor(Number(sequence) || 1));
    return `${String(prefix).toUpperCase()}-${String(n).padStart(6, '0')}`;
}

function readGrabioDocCounter(kind) {
    const key = kind === 'PO' ? GRABIO_DOC_COUNTER_PO_KEY : GRABIO_DOC_COUNTER_INV_KEY;
    if (typeof getAppSetting !== 'function') return 0;
    const raw = parseInt(getAppSetting(key), 10);
    return Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

async function writeGrabioDocCounter(kind, value) {
    const key = kind === 'PO' ? GRABIO_DOC_COUNTER_PO_KEY : GRABIO_DOC_COUNTER_INV_KEY;
    if (typeof setAppSetting !== 'function') return;
    await setAppSetting(key, String(Math.max(0, Math.floor(Number(value) || 0))), GRABIO_DOC_SETTINGS_CATEGORY);
}

async function allocateGrabioDocNumber(kind) {
    const prefix = kind === 'PO' ? 'PO' : 'INV';
    const next = readGrabioDocCounter(prefix) + 1;
    await writeGrabioDocCounter(prefix, next);
    return formatGrabioDocNumber(prefix, next);
}

function bumpGrabioDocCounterFromLabel(kind, label) {
    const prefix = kind === 'PO' ? 'PO' : 'INV';
    if (!isGrabioCanonicalDocNumber(label, prefix)) return;
    const match = asString(label).trim().match(/(\d{6})$/);
    if (!match) return;
    const n = parseInt(match[1], 10);
    if (!Number.isFinite(n) || n <= readGrabioDocCounter(prefix)) return;
    return writeGrabioDocCounter(prefix, n);
}

function formatGrabioInvoiceLabel(invoiceNumber) {
    const text = asString(invoiceNumber).trim();
    if (!text || looksLikeOpaqueGrabioId(text)) return '';
    // Cloud POST /pos/orders returns ORD-000001. Do not show local INV- or dated ORD-YYYY-MM-DD-.
    if (isGrabioCanonicalDocNumber(text, 'ORD')) return text.toUpperCase();
    return '';
}

function formatGrabioPurchaseLabel(poNumber) {
    const text = asString(poNumber).trim();
    if (isGrabioCanonicalDocNumber(text, 'PO')) return text.toUpperCase();
    return formatGrabioInvoiceLabel(text);
}

function isGrabioInventoryProduct(product) {
    if (!product || typeof product !== 'object') return false;
    const role = asString(product.catalogRole || product.catalog_role || product.role).toLowerCase();
    const type = asString(product.productType || product.type).toLowerCase();
    const kind = asString(product.kind || product.incomingKind).toLowerCase();
    return (
        role === 'inventory' ||
        type === 'raw_material' ||
        type === 'inventory' ||
        kind === 'inventory' ||
        product.vposMenuVisible === false
    );
}

function getGrabioNotes(salePayload) {
    return parseGrabioJson(salePayload && salePayload.notes, {});
}

function getStoredGrabioMeta(salePayload) {
    const notes = getGrabioNotes(salePayload);
    return notes && notes.grabio && typeof notes.grabio === 'object' ? notes.grabio : {};
}

function buildGrabioLocalSaleId(saleId, timestamp) {
    // Forever-unique sync id. Never the printed ticket. Never bare sqlite id alone.
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    const idPart = asString(saleId).trim() || grabioShortToken();
    return `${grabioBusinessDateKey(timestamp)}-${idPart}-${grabioShortToken()}`;
}

function getGrabioLocalSaleId(salePayload) {
    const meta = getStoredGrabioMeta(salePayload);
    const stored = asString(meta.localSaleId || (salePayload && salePayload.localSaleId)).trim();
    if (stored) return stored;
    // Do not fall back to bare sqlite/ticket id — that collides across days.
    return '';
}

function getGrabioDisplayTicket(salePayload) {
    if (!salePayload) return '';
    const meta = getStoredGrabioMeta(salePayload);
    const explicit = asString(meta.displayTicket || salePayload.displayTicket).trim();
    if (explicit) return explicit;
    const receipt = asString(salePayload.receiptNumber).trim();
    if (receipt) return receipt.replace(/^SALE-/i, '').replace(/^0+/, '') || receipt;
    return asString(salePayload.id).trim();
}

function getGrabioInvoiceDisplay(salePayload) {
    const meta = getStoredGrabioMeta(salePayload);
    const fromMeta = formatGrabioInvoiceLabel(
        meta.invoiceNumber || (salePayload && salePayload.grabioInvoiceNumber)
    );
    if (fromMeta) return fromMeta;
    return 'pending sync';
}

async function persistGrabioSaleMeta(saleId, patch) {
    if (!saleId || typeof runExec !== 'function' || typeof runQuery !== 'function') return null;
    const rows = runQuery('SELECT notes FROM sales WHERE id = ?', [saleId]);
    const notes = parseGrabioJson(rows && rows[0] && rows[0].notes, {});
    notes.grabio = { ...(notes.grabio || {}), ...patch };
    await runExec('UPDATE sales SET notes = ? WHERE id = ?', [JSON.stringify(notes), saleId]);
    return notes.grabio;
}

async function ensureGrabioSaleIdentity(salePayload, sqliteId) {
    const saleId = sqliteId || (salePayload && salePayload.id);
    const existingMeta = getStoredGrabioMeta(salePayload);
    const existingLocal = asString(existingMeta.localSaleId || (salePayload && salePayload.localSaleId)).trim();
    const localSaleId = existingLocal || buildGrabioLocalSaleId(saleId, salePayload && salePayload.timestamp);
    const displayTicket = getGrabioDisplayTicket({ ...salePayload, id: saleId });
    const invoiceNumber = formatGrabioInvoiceLabel(
        existingMeta.invoiceNumber || (salePayload && salePayload.grabioInvoiceNumber)
    );

    const meta = {
        localSaleId,
        displayTicket,
        syncStatus: invoiceNumber ? 'synced' : 'pending'
    };
    if (invoiceNumber) meta.invoiceNumber = invoiceNumber;
    if (salePayload) {
        salePayload.id = saleId;
        salePayload.localSaleId = localSaleId;
        salePayload.displayTicket = displayTicket;
        if (invoiceNumber) salePayload.grabioInvoiceNumber = invoiceNumber;
        const notes = getGrabioNotes(salePayload);
        notes.grabio = { ...(notes.grabio || {}), ...meta };
        salePayload.notes = notes;
    }
    if (saleId) {
        await persistGrabioSaleMeta(saleId, meta);
    }
    return meta;
}

async function ensureGrabioProductIdColumn() {
    const cols = typeof runQuery === 'function' ? runQuery('PRAGMA table_info(products)', []) : [];
    const hasColumn = (cols || []).some((col) => col && col.name === 'grabioProductId');
    if (!hasColumn) {
        await runExec('ALTER TABLE products ADD COLUMN grabioProductId TEXT');
    }
}

function grabioProductColumns() {
    const cols = typeof runQuery === 'function' ? runQuery('PRAGMA table_info(products)', []) : [];
    return new Set((cols || []).map((col) => col && col.name).filter(Boolean));
}

function grabioCatalogFields(product, grabioId, columns) {
    const now = Date.now();
    const candidates = [
        ['name', asString(product.name)],
        ['category', asString(product.category || 'General')],
        ['type', getGrabioLocalProductType(asString(product.type || product.productType))],
        ['price', normalizeNumber(product.price, 0)],
        ['description', asString(product.description)],
        ['stock', normalizeNumber(product.stock, 0)],
        ['updatedAt', now],
        ['createdAt', now],
        ['grabioProductId', grabioId],
        ['synced', 1],
        ['icon', '📦']
    ];
    return candidates.filter(([name]) => columns.has(name));
}

async function upsertCatalogProducts(products) {
    if (typeof runExec !== 'function') {
        throw new Error('runExec is not available');
    }
    // Never delete local-only rows. A catalog pull updates a product that
    // already has this remote id, or inserts a new row. Local products with
    // no remote id stay on the POS.

    const sellable = (products || []).filter((product) => !isGrabioInventoryProduct(product) && asString(product.id));
    if (sellable.length === 0) return;

    await ensureGrabioProductIdColumn();
    const columns = grabioProductColumns();

    for (const product of sellable) {
        const grabioId = asString(product.id).trim();
        const existing = typeof runQuery === 'function'
            ? runQuery('SELECT id FROM products WHERE grabioProductId = ?', [grabioId])
            : [];
        const localId = existing && existing[0] ? existing[0].id : null;
        const fields = grabioCatalogFields(product, grabioId, columns)
            .filter(([name]) => !(localId && name === 'createdAt'));
        if (fields.length === 0) continue;
        if (localId) {
            await runExec(
                `UPDATE products SET ${fields.map(([name]) => `${name} = ?`).join(', ')} WHERE id = ?`,
                [...fields.map(([, value]) => value), localId]
            );
            continue;
        }
        await runExec(
            `INSERT INTO products (${fields.map(([name]) => name).join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`,
            fields.map(([, value]) => value)
        );
    }
}

function getGrabioQueueEntity(row) {
    const data = row && row.data ? row.data : {};
    return asString(data.grabioEntity || GRABIO_ENTITY_ORDER).trim() || GRABIO_ENTITY_ORDER;
}

async function listPendingGrabioQueueRows() {
    if (typeof getPendingSyncOperations !== 'function') return [];
    const rows = await getPendingSyncOperations();
    return rows.filter((row) => {
        const data = row && row.data ? row.data : {};
        return row && row.synced === 0 && data && data.source === GRABIO_SYNC_QUEUE_SOURCE;
    });
}

async function addGrabioQueueItem(entity, tableName, payload) {
    const queueData = {
        ...payload,
        source: GRABIO_SYNC_QUEUE_SOURCE,
        grabioEntity: entity
    };
    if (typeof addToSyncQueue === 'function') {
        await addToSyncQueue('INSERT', tableName, queueData);
    } else if (typeof runExec === 'function') {
        await runExec(
            `INSERT INTO sync_queue (operation, table_name, data, timestamp, synced)
             VALUES (?, ?, ?, ?, 0)`,
            ['INSERT', tableName, JSON.stringify(queueData), Date.now()]
        );
    } else {
        throw new Error('No sync queue writer available');
    }
    return { queued: true, entity };
}

async function addGrabioOrderToQueue(salePayload) {
    const localSaleId = getGrabioLocalSaleId(salePayload);
    const pending = await listPendingGrabioQueueRows();
    const alreadyQueued = pending.some((row) => {
        const data = row.data || {};
        return getGrabioQueueEntity(row) === GRABIO_ENTITY_ORDER && asString(data.localSaleId).trim() === localSaleId;
    });
    if (alreadyQueued) return { queued: false, localSaleId, reason: 'already_queued' };

    await addGrabioQueueItem(GRABIO_ENTITY_ORDER, 'sales', {
        ...salePayload,
        localSaleId
    });
    return { queued: true, localSaleId };
}

function toGrabioOrderItems(items) {
    if (!Array.isArray(items)) return [];
    return items
        .map((item) => {
            const linkedId = asString(item.grabioProductId).trim();
            const localId =
                asString(item.productId).trim() ||
                asString(item.id).trim() ||
                asString(item.product_id).trim();
            const productId = linkedId || localId;
            const quantity = normalizeNumber(item.quantity, 0);
            if (!productId || quantity <= 0) return null;
            const price = normalizeNumber(item.price ?? item.unitPrice, 0);
            const name = asString(item.name);
            return {
                productId,
                name,
                productName: name,
                quantity,
                price,
                total: normalizeNumber(item.total, price * quantity)
            };
        })
        .filter(Boolean);
}

function parseGrabioOrderNotes(notes) {
    if (!notes) return {};
    if (typeof notes === 'object') return notes;
    try {
        return JSON.parse(notes);
    } catch (error) {
        return {};
    }
}

function getGrabioOrderEventMetadata(salePayload) {
    const notes = parseGrabioOrderNotes(salePayload && salePayload.notes);
    const notesEvent =
        notes && notes.grabioEvent && typeof notes.grabioEvent === 'object'
            ? notes.grabioEvent
            : {};
    const eventSnapshot =
        salePayload && salePayload.eventSnapshot && typeof salePayload.eventSnapshot === 'object'
            ? salePayload.eventSnapshot
            : notesEvent.eventSnapshot && typeof notesEvent.eventSnapshot === 'object'
                ? notesEvent.eventSnapshot
                : null;
    const eventId = asString(
        (salePayload && salePayload.eventId) ||
            notesEvent.eventId ||
            (eventSnapshot && (eventSnapshot.eventId || eventSnapshot.id))
    ).trim();
    const eventName = asString(
        (salePayload && salePayload.eventName) ||
            notesEvent.eventName ||
            (eventSnapshot && (eventSnapshot.eventName || eventSnapshot.name))
    ).trim();
    const isEventSale = Boolean(
        (salePayload && salePayload.isEventSale) ||
            notes._grabioEventSale ||
            notesEvent.isEventSale
    );

    if (!isEventSale || !eventId) return null;
    const eventSaleType = asString(
        (salePayload && salePayload.eventSaleType) ||
            notesEvent.eventSaleType ||
            notes.grabioEvent?.eventSaleType
    ).trim();

    const metadata = {
        isEventSale: true,
        eventId,
        eventName,
        eventSaleType: eventSaleType || 'cash',
        eventSnapshot: eventSnapshot
            ? {
                eventId,
                eventName,
                status: asString(eventSnapshot.status || ''),
                saleMode: asString(eventSnapshot.saleMode || 'mark_only') || 'mark_only',
                includedDrinks: normalizeNumber(eventSnapshot.includedDrinks, 0) || null,
                startAt: eventSnapshot.startAt || null,
                endAt: eventSnapshot.endAt || null,
                updatedAt: eventSnapshot.updatedAt || null
            }
            : null
    };

    if (salePayload?.isEventEntryFee || notesEvent.isEventEntryFee) {
        metadata.isEventEntryFee = true;
        metadata.eventEntryId = asString(
            salePayload?.eventEntryId || notesEvent.eventEntryId
        ).trim();
        metadata.includedDrinks = normalizeNumber(
            salePayload?.includedDrinks || notesEvent.includedDrinks,
            0
        );
        metadata.entryCustomerName = asString(
            salePayload?.entryCustomerName ||
                notesEvent.entryCustomerName ||
                (salePayload?.customerInfo && salePayload.customerInfo.name)
        ).trim();
        metadata.entryCustomerPhone = asString(
            salePayload?.entryCustomerPhone ||
                notesEvent.entryCustomerPhone ||
                (salePayload?.customerInfo && salePayload.customerInfo.phone)
        ).trim();
    }

    const linkedEventEntryId = asString(
        salePayload?.linkedEventEntryId || notesEvent.linkedEventEntryId
    ).trim();
    const eventTicketId = asString(
        salePayload?.eventTicketId || notesEvent.eventTicketId
    ).trim();
    if (eventTicketId) {
        metadata.eventTicketId = eventTicketId;
        metadata.ticketNumber = asString(
            salePayload?.ticketNumber || notesEvent.ticketNumber
        ).trim();
        metadata.linkedEntryCustomerName = asString(
            salePayload?.linkedEntryCustomerName || notesEvent.linkedEntryCustomerName
        ).trim();
        metadata.linkedDrinkQuantity = normalizeNumber(
            salePayload?.linkedDrinkQuantity || notesEvent.linkedDrinkQuantity,
            countLinkedDrinkQuantity(salePayload && salePayload.items)
        );
    } else if (linkedEventEntryId) {
        metadata.linkedEventEntryId = linkedEventEntryId;
        metadata.linkedEntryCustomerName = asString(
            salePayload?.linkedEntryCustomerName || notesEvent.linkedEntryCustomerName
        ).trim();
        metadata.linkedDrinkQuantity = normalizeNumber(
            salePayload?.linkedDrinkQuantity || notesEvent.linkedDrinkQuantity,
            countLinkedDrinkQuantity(salePayload && salePayload.items)
        );
    }

    return metadata;
}

function countLinkedDrinkQuantity(items) {
    if (!Array.isArray(items)) return 0;
    return items.reduce((sum, item) => sum + Math.max(0, normalizeNumber(item.quantity, 0)), 0);
}

function isGrabioRefundLedgerSale(salePayload) {
    const method = asString(salePayload && salePayload.paymentMethod).toUpperCase();
    return method === 'REFUND';
}

function toGrabioOrderPayload(salePayload) {
    const auth = getGrabioSyncAuth();
    const totals = salePayload && salePayload.totals ? salePayload.totals : {};
    const customerInfo =
        salePayload && salePayload.customerInfo && typeof salePayload.customerInfo === 'object'
            ? salePayload.customerInfo
            : {};
    const payload = {
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        localSaleId: getGrabioLocalSaleId(salePayload),
        displayTicket: getGrabioDisplayTicket(salePayload),
        composedProductSource: auth.composedProductSource,
        paymentMethod: asString(salePayload && salePayload.paymentMethod).trim() || 'cash',
        customerName: asString(customerInfo.name).trim(),
        customerPhone: asString(customerInfo.phone).trim(),
        timestamp:
            asString(salePayload && salePayload.timestamp).trim() ||
            new Date().toISOString(),
        items: toGrabioOrderItems(salePayload && salePayload.items),
        totals: {
            subtotal: normalizeNumber(totals.subtotal, 0),
            taxAmount: normalizeNumber(totals.taxAmount ?? totals.tax, 0),
            discountAmount: normalizeNumber(totals.discountAmount ?? totals.discount, 0),
            total: normalizeNumber(totals.total, 0)
        }
    };
    const eventMetadata = getGrabioOrderEventMetadata(salePayload);
    if (eventMetadata) {
        payload.isEventSale = true;
        payload.eventId = eventMetadata.eventId;
        payload.eventName = eventMetadata.eventName;
        payload.eventSaleType = eventMetadata.eventSaleType;
        if (eventMetadata.eventSnapshot) {
            payload.eventSnapshot = eventMetadata.eventSnapshot;
        }
        if (eventMetadata.isEventEntryFee) {
            payload.isEventEntryFee = true;
            payload.eventEntryId = eventMetadata.eventEntryId;
            payload.includedDrinks = eventMetadata.includedDrinks;
            payload.entryCustomerName = eventMetadata.entryCustomerName;
            if (eventMetadata.entryCustomerPhone) {
                payload.entryCustomerPhone = eventMetadata.entryCustomerPhone;
            }
        }
        if (eventMetadata.linkedEventEntryId) {
            payload.linkedEventEntryId = eventMetadata.linkedEventEntryId;
            payload.linkedEntryCustomerName = eventMetadata.linkedEntryCustomerName;
            payload.linkedDrinkQuantity = eventMetadata.linkedDrinkQuantity;
        }
        if (eventMetadata.eventTicketId) {
            payload.eventTicketId = eventMetadata.eventTicketId;
            if (eventMetadata.ticketNumber) {
                payload.ticketNumber = eventMetadata.ticketNumber;
            }
            if (eventMetadata.linkedEntryCustomerName) {
                payload.linkedEntryCustomerName = eventMetadata.linkedEntryCustomerName;
            }
            if (eventMetadata.linkedDrinkQuantity) {
                payload.linkedDrinkQuantity = eventMetadata.linkedDrinkQuantity;
            }
        }
    }
    return payload;
}

async function grabioPostJson(path, body, options = {}) {
    const timeoutMs = Number(options && options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : GRABIO_FETCH_TIMEOUT_MS;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;
    let response;
    try {
        response = await fetch(getGrabioApiUrl(path), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            ...(controller ? { signal: controller.signal } : {})
        });
    } catch (error) {
        if (error && error.name === 'AbortError') {
            const timeoutError = new Error(`Grabio request timed out after ${timeoutMs}ms`);
            timeoutError.name = 'AbortError';
            throw timeoutError;
        }
        throw error;
    } finally {
        if (timer) clearTimeout(timer);
    }
    let data = {};
    try {
        data = await response.json();
    } catch (e) {
        data = {};
    }
    return { response, data };
}

function handleGrabioAuthFailure(response) {
    if (response.status !== 401) return false;
    stopGrabioHeartbeat();
    if (typeof openGrabioPairingModal === 'function') {
        openGrabioPairingModal();
    }
    return true;
}

async function postGrabioOrder(payload, options = {}) {
    const { response, data } = await grabioPostJson('/pos/orders', payload, options);
    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Order push failed (HTTP ${response.status})`);
    }
    return { response, data };
}

function grabioFreshRefundKey() {
    const uuid = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
    return `ref-${uuid}`;
}

async function ensureGrabioRefundIdColumn() {
    if (typeof runQuery !== 'function' || typeof runExec !== 'function') return;
    try {
        const cols = runQuery('PRAGMA table_info(refunds)') || [];
        const hasColumn = cols.some((col) => col && col.name === 'grabioRefundId');
        if (!hasColumn) {
            await runExec('ALTER TABLE refunds ADD COLUMN grabioRefundId TEXT');
        }
    } catch (error) {
        console.warn('[Grabio] Could not ensure refunds.grabioRefundId column:', error);
    }
}

function grabioRefundPushId(refund) {
    const remote = asString(refund && refund.grabioRefundId).trim();
    if (remote) return remote;
    const rawId = asString(refund && (refund.id || refund.localRefundId)).trim();
    if (!rawId) return '';
    if (rawId.startsWith('ref-') || rawId.startsWith('local-')) return rawId;
    return grabioFreshRefundKey();
}

function toGrabioRefundPayload(refundPayload) {
    const auth = getGrabioSyncAuth();
    const refunds = Array.isArray(refundPayload && refundPayload.refunds)
        ? refundPayload.refunds
        : [refundPayload];
    return {
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        refunds: refunds
            .filter(Boolean)
            .map((r) => {
                const remoteId = grabioRefundPushId(r);
                return {
                    id: remoteId,
                    grabioRefundId: remoteId,
                    localRefundId: asString(r.localRefundId || r.id).trim(),
                    saleId: asString(r.saleId || r.localSaleId).trim(),
                    localSaleId: asString(r.localSaleId || r.saleId).trim(),
                    refundAmount: normalizeNumber(r.refundAmount, 0),
                    refundType: asString(r.refundType || 'full').trim() || 'full',
                    refundItems: Array.isArray(r.refundItems)
                        ? r.refundItems
                        : parseGrabioJson(r.refundItems, []),
                    reason: asString(r.reason).trim(),
                    approvedBy: asString(r.approverName || r.approvedBy).trim(),
                    approverUsername: asString(r.approverUsername || r.approvedBy).trim(),
                    approverRole: asString(r.approverRole).trim(),
                    processedBy: asString(r.processedBy).trim(),
                    receiptNumber: asString(r.receiptNumber).trim(),
                    timestamp: asString(r.timestamp).trim() || new Date().toISOString(),
                    paymentMethod: asString(r.paymentMethod || 'cash').trim() || 'cash'
                };
            })
            .filter((r) => r.id && r.saleId && r.refundAmount > 0)
    };
}

function toGrabioVoidPayload(voidPayload) {
    const auth = getGrabioSyncAuth();
    const voids = Array.isArray(voidPayload && voidPayload.voids) ? voidPayload.voids : [voidPayload];
    return {
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        voids: voids
            .filter(Boolean)
            .map((v) => ({
                localSaleId: asString(v.localSaleId).trim(),
                displayTicket: asString(v.displayTicket).trim(),
                reason: asString(v.reason || 'pos_delete').trim() || 'pos_delete',
                timestamp: asString(v.timestamp).trim() || new Date().toISOString(),
                status: 'cancelled'
            }))
            .filter((v) => v.localSaleId)
    };
}

function toGrabioPurchasePayload(purchasePayload) {
    const auth = getGrabioSyncAuth();
    const purchases = Array.isArray(purchasePayload && purchasePayload.purchases)
        ? purchasePayload.purchases
        : [purchasePayload];
    return {
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        purchases: purchases.filter(Boolean).map(mapGrabioPurchaseFields)
    };
}

function mapGrabioPurchaseFields(p) {
    const totalAmount = normalizeNumber(p.totalAmount ?? p.total_amount ?? p.total, 0);
    const amountPaid = normalizeNumber(p.amountPaid ?? p.paidAmount ?? p.paid_amount, totalAmount);
    const explicit = asString(p.paymentStatus || p.payment_status).toLowerCase();
    let paymentStatus = 'unpaid';
    if (explicit === 'paid' || explicit === 'partial' || explicit === 'unpaid') {
        paymentStatus = explicit;
    } else if (totalAmount > 0 && amountPaid >= totalAmount - 0.005) {
        paymentStatus = 'paid';
    } else if (amountPaid > 0) {
        paymentStatus = 'partial';
    }

    let poNumber = formatGrabioPurchaseLabel(p.poNumber || p.po_number);
    let invoiceNumber = asString(p.invoiceNumber).trim();
    if (isGrabioDatedDocNumber(invoiceNumber) || isGrabioCanonicalDocNumber(invoiceNumber, 'PO')) {
        if (!poNumber && isGrabioCanonicalDocNumber(invoiceNumber, 'PO')) {
            poNumber = invoiceNumber.toUpperCase();
        }
        invoiceNumber = '';
    }

    return {
        id: asString(p.id).trim(),
        supplierId: asString(p.supplierId).trim(),
        supplierName: asString(p.supplierName).trim(),
        date: asString(p.date || p.deliveryDate).trim(),
        poNumber: poNumber || undefined,
        invoiceNumber,
        items: Array.isArray(p.items) ? p.items : [],
        totalAmount,
        paidAmount: amountPaid,
        amountPaid,
        paymentStatus,
        status: asString(p.status || 'received').trim() || 'received',
        notes: asString(p.notes)
    };
}

async function postGrabioRefunds(payload) {
    const body = toGrabioRefundPayload(payload);
    const { response, data } = await grabioPostJson('/pos/refunds', body);
    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Refund push failed (HTTP ${response.status})`);
    }
    return { response, data };
}

async function postGrabioVoids(payload) {
    const body = toGrabioVoidPayload(payload);
    const { response, data } = await grabioPostJson('/pos/voids', body);
    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }
    if (response.status === 404 || response.status === 405) {
        const error = new Error(GRABIO_VOID_ENDPOINT_MISSING);
        error.code = GRABIO_VOID_ENDPOINT_MISSING;
        error.httpStatus = response.status;
        error.cloudPayload = body;
        throw error;
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Void push failed (HTTP ${response.status})`);
    }
    return { response, data };
}

async function postGrabioPurchases(payload) {
    const body = toGrabioPurchasePayload(payload);
    const { response, data } = await grabioPostJson('/pos/purchases', body);
    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Purchase push failed (HTTP ${response.status})`);
    }
    return { response, data };
}

async function postGrabioCustomerRepair({ dryRun = true, candidates = [] } = {}) {
    const auth = getGrabioSyncAuth();
    const { response, data } = await grabioPostJson('/pos/order-customer-repair', {
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        dryRun,
        candidates
    });

    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }

    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Customer repair failed (HTTP ${response.status})`);
    }

    return data;
}

async function applyGrabioOrderSyncResult(salePayload, data) {
    const saleId = salePayload && (salePayload.sqliteId || salePayload.id);
    const cloudInv = formatGrabioInvoiceLabel(data && data.invoiceNumber);
    const storedInv = formatGrabioInvoiceLabel(
        getStoredGrabioMeta(salePayload).invoiceNumber ||
            (salePayload && salePayload.grabioInvoiceNumber)
    );
    const invoiceNumber = cloudInv || storedInv || '';
    const orderId = asString(data && data.orderId).trim();
    const syncStatus = invoiceNumber ? 'synced' : 'pending';
    if (!saleId) {
        if (salePayload) {
            salePayload.grabioInvoiceNumber = invoiceNumber || null;
            salePayload.grabioSyncStatus = syncStatus;
        }
        return;
    }
    await persistGrabioSaleMeta(saleId, {
        invoiceNumber: invoiceNumber || null,
        orderId: orderId || null,
        syncStatus,
        lastSyncAt: new Date().toISOString()
    });
    salePayload.grabioInvoiceNumber = invoiceNumber || null;
    salePayload.grabioSyncStatus = syncStatus;
}

function grabioQueuedVoidSaleIds(rows) {
    const ids = new Set();
    for (const row of rows || []) {
        if (getGrabioQueueEntity(row) !== GRABIO_ENTITY_VOID) continue;
        const data = row && row.data ? row.data : {};
        const list = Array.isArray(data.voids) ? data.voids : [data];
        for (const entry of list) {
            const id = asString(entry && entry.localSaleId).trim();
            if (id) ids.add(id);
        }
    }
    return ids;
}

async function drainGrabioQueue() {
    if (grabioQueueDrainInFlight || !isGrabioPaired() || !grabioOnline) {
        return { success: false, skipped: true };
    }
    grabioQueueDrainInFlight = true;
    try {
        const pendingRows = await listPendingGrabioQueueRows();
        if (pendingRows.length === 0) return { success: true, pushed: 0 };
        const queueRank = { order: 0, product: 1, purchase: 1, refund: 2, void: 3 };
        pendingRows.sort((left, right) => {
            const leftRank = queueRank[getGrabioQueueEntity(left)] ?? 1;
            const rightRank = queueRank[getGrabioQueueEntity(right)] ?? 1;
            return leftRank - rightRank;
        });
        const voidedSaleIds = grabioQueuedVoidSaleIds(pendingRows);

        let pushed = 0;
        for (const row of pendingRows) {
            const entity = getGrabioQueueEntity(row);
            const data = row.data || {};
            try {
                if (entity === GRABIO_ENTITY_REFUND) {
                    await postGrabioRefunds(data);
                } else if (entity === GRABIO_ENTITY_VOID) {
                    await postGrabioVoids(data);
                } else if (entity === GRABIO_ENTITY_PURCHASE) {
                    await postGrabioPurchases(data);
                } else if (entity === GRABIO_ENTITY_PRODUCT) {
                    await postGrabioProductQueue(data);
                } else {
                    if (isGrabioRefundLedgerSale(data)) {
                        if (typeof markSyncOperationComplete === 'function') {
                            await markSyncOperationComplete(row.id);
                        }
                        continue;
                    }
                    const payload = toGrabioOrderPayload(data);
                    if (voidedSaleIds.has(asString(payload.localSaleId).trim())) {
                        if (typeof markSyncOperationComplete === 'function') {
                            await markSyncOperationComplete(row.id);
                        }
                        continue;
                    }
                    if (!Array.isArray(payload.items) || payload.items.length === 0) {
                        console.warn('[Grabio] Queue row has no valid items, skipping:', row.id);
                        continue;
                    }
                    const { data: orderData } = await postGrabioOrder(payload);
                    await applyGrabioOrderSyncResult(data, orderData);
                }
                if (typeof markSyncOperationComplete === 'function') {
                    await markSyncOperationComplete(row.id);
                }
                pushed += 1;
            } catch (error) {
                if (error && error.code === GRABIO_VOID_ENDPOINT_MISSING) {
                    data.voidEndpointMissing = true;
                    data.cloudPayload = error.cloudPayload;
                    data.lastError = `POST /pos/voids missing (HTTP ${error.httpStatus}). Keep in outbox. Payload stored on row.`;
                    if (typeof runExec === 'function') {
                        await runExec('UPDATE sync_queue SET data = ? WHERE id = ?', [
                            JSON.stringify(data),
                            row.id
                        ]);
                    }
                    console.warn('[Grabio] /pos/voids not live. Outbox kept. Cloud payload:', error.cloudPayload);
                    continue;
                }
                console.warn('[Grabio] Queue item retry later:', entity, error);
            }
        }

        if (pushed > 0) {
            console.log(`[Grabio] Drained ${pushed} queued item(s)`);
        }
        return { success: true, pushed };
    } finally {
        grabioQueueDrainInFlight = false;
    }
}

async function sendGrabioHeartbeat(options = {}) {
    if (!isGrabioPaired()) {
        return { success: false, skipped: true, reason: 'not_paired' };
    }

    if (!grabioOnline) {
        grabioPendingHeartbeat = true;
        return { success: false, skipped: true, reason: 'offline' };
    }

    if (grabioHeartbeatInFlight) {
        grabioPendingHeartbeat = true;
        return { success: false, skipped: true, reason: 'in_flight' };
    }

    const cfg = getGrabioConfig();
    grabioHeartbeatInFlight = true;

    try {
        const { response, data } = await grabioPostJson('/pos/heartbeat', {
            storeId: cfg.storeId,
            deviceId: cfg.deviceId,
            deviceToken: cfg.deviceToken
        });

        if (response.status === 401) {
            console.warn('🔑 Grabio heartbeat rejected (401) — re-pair required');
            stopGrabioHeartbeat();
            if (typeof openGrabioPairingModal === 'function') {
                openGrabioPairingModal();
            }
            throw new Error('Grabio session expired. Generate a new code in admin and pair again.');
        }

        if (!response.ok || data.success === false) {
            throw new Error(data.message || data.error || `Heartbeat failed (HTTP ${response.status})`);
        }

        if (data.store) {
            applyGrabioStoreProfile(data.store).catch((error) => {
                console.warn('[Grabio] Store profile sync failed:', error);
            });
        }

        grabioPendingHeartbeat = false;
        if (options.reason) {
            console.log(`💓 Grabio heartbeat OK (${options.reason})`);
        } else {
            console.log('💓 Grabio heartbeat OK');
        }
        drainGrabioQueue().catch((error) => {
            console.warn('[Grabio] Queue drain after heartbeat failed:', error);
        });
        if (typeof syncGrabioEventAndOnlineOrderState === 'function') {
            syncGrabioEventAndOnlineOrderState({ silent: options.reason === 'start' }).catch((eventError) => {
                console.warn('[Grabio] Event/order state sync failed:', eventError);
            });
        }
        return { success: true, data };
    } catch (error) {
        if (isTransientNetworkError(error)) {
            grabioPendingHeartbeat = true;
            grabioOnline = typeof navigator !== 'undefined' ? navigator.onLine : false;
            console.warn('Grabio heartbeat delayed by network change; will retry automatically.');
            return { success: false, skipped: true, reason: 'network_changed' };
        }
        console.error('Grabio heartbeat error:', error);
        throw error;
    } finally {
        grabioHeartbeatInFlight = false;
        if (grabioPendingHeartbeat && grabioOnline && isGrabioPaired()) {
            grabioPendingHeartbeat = false;
            sendGrabioHeartbeat({ reason: 'queued' }).catch(() => {});
        }
    }
}

function startGrabioHeartbeat(intervalSeconds) {
    bindGrabioSyncListeners();
    stopGrabioHeartbeat();

    if (!isGrabioPaired()) {
        console.log('⚠️ Grabio heartbeat not started — not paired');
        return;
    }

    const seconds =
        intervalSeconds ||
        Math.round(getGrabioHeartbeatIntervalMs() / 1000) ||
        30;
    const intervalMs = seconds * 1000;

    console.log(`💓 Grabio heartbeat every ${seconds}s`);

    if (grabioOnline) {
        sendGrabioHeartbeat({ reason: 'start' }).catch(() => {});
    } else {
        grabioPendingHeartbeat = true;
    }

    grabioHeartbeatTimer = setInterval(() => {
        if (grabioOnline && isGrabioPaired()) {
            sendGrabioHeartbeat().catch(() => {});
        } else {
            grabioPendingHeartbeat = true;
        }
    }, intervalMs);
}

function stopGrabioHeartbeat() {
    if (grabioHeartbeatTimer) {
        clearInterval(grabioHeartbeatTimer);
        grabioHeartbeatTimer = null;
        console.log('⏸️ Grabio heartbeat stopped');
    }
}

async function applyGrabioStoreProfile(store) {
    if (!store || typeof saveCompanyInfo !== 'function') return { applied: false };
    const name = asString(store.name || store.storeName).trim();
    if (!name) return { applied: false, reason: 'no_name' };
    const phone = asString(store.phone).trim();
    const email = asString(store.email).trim();
    const website = asString(store.website || store.websiteUrl).trim();
    const address = asString(store.address || store.location).trim();
    const taxId = asString(store.taxId).trim();
    const logo = asString(store.logo || store.logoUrl).trim();
    let current = null;
    try {
        current = typeof getCompanyInfo === 'function' ? await getCompanyInfo() : null;
    } catch (error) {
        current = null;
    }
    const same = current
        && asString(current.companyName).trim() === name
        && asString(current.phone).trim() === phone
        && asString(current.email).trim() === email
        && asString(current.website).trim() === website
        && asString(current.address).trim() === address
        && asString(current.taxId).trim() === taxId
        && asString(current.logo).trim() === logo;
    if (same) return { applied: false, unchanged: true, name };
    await saveCompanyInfo({
        companyName: name,
        phone,
        website,
        email,
        taxId,
        address,
        logo,
        updatedBy: null
    });
    if (typeof saveDatabase === 'function') await saveDatabase();
    console.log('[Grabio] Receipt company set from store profile:', name);
    return { applied: true, name };
}

async function pullGrabioCatalog() {
    if (!isGrabioPaired()) {
        return { success: false, skipped: true, reason: 'not_paired' };
    }
    if (!grabioOnline) {
        return { success: false, skipped: true, reason: 'offline' };
    }

    const auth = getGrabioSyncAuth();
    const query = new URLSearchParams({
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        composedProductSource: auth.composedProductSource
    });

    const response = await fetch(`${getGrabioApiUrl('/pos/catalog')}?${query.toString()}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
    });

    let data = {};
    try {
        data = await response.json();
    } catch (e) {
        data = {};
    }

    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Catalog pull failed (HTTP ${response.status})`);
    }

    const products = Array.isArray(data.products) ? data.products : [];
    if (data.store) {
        await applyGrabioStoreProfile(data.store);
    }
    await upsertCatalogProducts(products);
    if (typeof saveDatabase === 'function') {
        await saveDatabase();
    }

    console.log(`[Grabio] Catalog synced (${products.length} sellable from GET /pos/catalog)`);
    return { success: true, productsCount: products.length, products };
}

function mapGrabioProductPushFields(p) {
    const type = asString(p.type || p.productType).toLowerCase();
    const isInventory = type === 'raw_material' || type === 'inventory';
    return {
        id: asString(p.id || p.productId),
        name: asString(p.name),
        category: asString(p.category),
        price: normalizeNumber(p.price, 0),
        cost: normalizeNumber(p.cost, 0),
        barcode: asString(p.barcode),
        stock: normalizeNumber(p.stock, 0),
        unit: asString(p.unit),
        description: asString(p.description),
        type: isInventory ? 'raw_material' : type === 'composed' ? 'composed' : type || 'simple',
        productType: isInventory ? 'raw_material' : type === 'composed' ? 'composed' : 'simple',
        catalogRole: isInventory ? 'inventory' : 'sellable'
    };
}

function grabioFreshRemoteKey() {
    const uuid = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
    return `local-${uuid}`;
}

function grabioLocalPushId(product) {
    const remote = asString(product && product.grabioProductId).trim();
    if (remote.startsWith('local-')) return remote;
    const localId = asString(product && (product.id || product.productId)).trim();
    if (!localId) return '';
    if (localId.startsWith('local-')) return localId;
    return grabioFreshRemoteKey();
}

function grabioProductPushId(product, storeId) {
    const remote = asString(product && product.grabioProductId).trim();
    const prefix = `pos-${storeId}-`;
    if (remote.startsWith(prefix)) return remote.slice(prefix.length);
    if (!remote) return grabioLocalPushId(product);
    return remote;
}

function productNeedsGrabioPush(product) {
    const remote = asString(product && product.grabioProductId).trim();
    const unsynced = product && (product.synced === 0 || product.synced === '0');
    if (!remote) return true;
    return Boolean(unsynced);
}

async function markGrabioProductsSynced(list, storeId) {
    await ensureGrabioProductIdColumn();
    const columns = grabioProductColumns();
    for (const product of list) {
        const localRowId = product.localRowId !== undefined && product.localRowId !== null
            ? product.localRowId
            : product.id;
        if (localRowId === undefined || localRowId === null || String(localRowId).trim() === '') continue;
        const webId = `pos-${storeId}-${grabioProductPushId(product, storeId)}`;
        if (columns.has('synced')) {
            await runExec('UPDATE products SET grabioProductId = ?, synced = 1 WHERE id = ?', [webId, localRowId]);
        } else {
            await runExec('UPDATE products SET grabioProductId = ? WHERE id = ?', [webId, localRowId]);
        }
    }
}

function grabioProductIsCreate(product, storeId) {
    const remote = asString(product && product.grabioProductId).trim();
    return !remote.startsWith(`pos-${storeId}-`);
}

async function postGrabioProductQueue(payload, attempt) {
    const auth = getGrabioSyncAuth();
    const list = Array.isArray(payload && payload.products) ? payload.products : [];
    if (!list.length) return { success: false, skipped: true, reason: 'empty' };
    const { response, data } = await grabioPostJson('/pos/products', {
        storeId: auth.storeId,
        deviceId: auth.deviceId,
        deviceToken: auth.deviceToken,
        products: list.map((product) => ({
            ...mapGrabioProductPushFields({
                ...product,
                id: grabioProductPushId(product, auth.storeId)
            }),
            create: grabioProductIsCreate(product, auth.storeId)
        }))
    });
    if (handleGrabioAuthFailure(response)) {
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Product push failed (HTTP ${response.status})`);
    }
    const skipped = new Set((Array.isArray(data.skippedExisting) ? data.skippedExisting : []).map((id) => String(id)));
    const written = list.filter((product) => !skipped.has(grabioProductPushId(product, auth.storeId)));
    if (written.length) await markGrabioProductsSynced(written, auth.storeId);
    if (skipped.size && attempt !== 1) {
        const retry = [];
        for (const product of list) {
            if (!skipped.has(grabioProductPushId(product, auth.storeId))) continue;
            const fresh = grabioFreshRemoteKey();
            const localRowId = product.localRowId !== undefined && product.localRowId !== null
                ? product.localRowId
                : product.id;
            product.grabioProductId = fresh;
            if (localRowId !== undefined && localRowId !== null && typeof runExec === 'function') {
                await runExec('UPDATE products SET grabioProductId = ?, synced = 0 WHERE id = ?', [fresh, localRowId]);
            }
            retry.push(product);
        }
        if (typeof saveDatabase === 'function') await saveDatabase();
        return postGrabioProductQueue({ products: retry }, 1);
    }
    if (skipped.size) {
        throw new Error('Product sync could not assign a unique remote ID. The products remain queued for retry.');
    }
    if (typeof saveDatabase === 'function') await saveDatabase();
    return { success: true, synced: data.synced || written.length, skippedExisting: Array.from(skipped) };
}

async function queueGrabioProducts(products) {
    const list = (Array.isArray(products) ? products : []).filter((product) => asString(product && product.name).trim());
    if (!list.length) return { success: false, skipped: true, reason: 'empty' };
    for (const product of list) {
        if (asString(product.grabioProductId).trim()) continue;
        const localRowId = product.localRowId !== undefined ? product.localRowId : product.id;
        if (localRowId === undefined || localRowId === null || String(localRowId).trim() === '') {
            throw new Error('Cannot sync a product without a local ID');
        }
        await ensureGrabioProductIdColumn();
        const remoteKey = grabioLocalPushId(product);
        await runExec('UPDATE products SET grabioProductId = ?, synced = 0 WHERE id = ?', [remoteKey, localRowId]);
        product.grabioProductId = remoteKey;
    }
    if (typeof saveDatabase === 'function') await saveDatabase();
    const payload = {
        products: list.map((product) => ({
            ...product,
            localRowId: product.localRowId !== undefined ? product.localRowId : product.id
        }))
    };
    if (!isGrabioPaired() || !grabioOnline) {
        await addGrabioQueueItem(GRABIO_ENTITY_PRODUCT, 'products', payload);
        return { success: false, queued: true, reason: isGrabioPaired() ? 'offline' : 'not_paired' };
    }
    try {
        return await postGrabioProductQueue(payload);
    } catch (error) {
        await addGrabioQueueItem(GRABIO_ENTITY_PRODUCT, 'products', payload);
        console.warn('[Grabio] Product queued for retry:', error);
        return { success: false, queued: true, reason: 'push_failed', error: error.message || String(error) };
    }
}

async function pushGrabioProducts(products) {
    return queueGrabioProducts(products);
}

async function pushUnsyncedLocalProducts() {
    await ensureGrabioProductIdColumn();
    const rows = typeof runQuery === 'function' ? runQuery('SELECT * FROM products') : [];
    const pending = (rows || []).filter((product) => productNeedsGrabioPush(product) && asString(product.name).trim());
    if (!pending.length) return { success: true, synced: 0, pending: 0, names: [] };
    const result = await queueGrabioProducts(pending);
    return { ...result, pending: pending.length, names: pending.map((product) => product.name) };
}

async function pushGrabioOrder(salePayload, options = {}) {
    const { queueIfOffline = true, timeoutMs } = options;

    if (!salePayload || typeof salePayload !== 'object') {
        return drainGrabioQueue();
    }

    if (isGrabioRefundLedgerSale(salePayload)) {
        return { success: false, skipped: true, reason: 'refund_ledger' };
    }

    await ensureGrabioSaleIdentity(salePayload, salePayload.sqliteId || salePayload.id);
    const payload = toGrabioOrderPayload(salePayload);
    if (!Array.isArray(payload.items) || payload.items.length === 0) {
        throw new Error('Cannot push empty sale payload to Grabio');
    }

    if (!isGrabioPaired()) {
        if (queueIfOffline) {
            await addGrabioOrderToQueue(salePayload);
            return {
                success: false,
                queued: true,
                reason: 'not_paired',
                localSaleId: payload.localSaleId,
                invoiceNumber: payload.invoiceNumber || null,
                displayTicket: payload.displayTicket
            };
        }
        return { success: false, skipped: true, reason: 'not_paired' };
    }

    if (!grabioOnline) {
        if (queueIfOffline) {
            await addGrabioOrderToQueue(salePayload);
            return {
                success: false,
                queued: true,
                reason: 'offline',
                localSaleId: payload.localSaleId,
                invoiceNumber: payload.invoiceNumber || null,
                displayTicket: payload.displayTicket
            };
        }
        return { success: false, skipped: true, reason: 'offline' };
    }

    try {
        const { data } = await postGrabioOrder(payload, timeoutMs ? { timeoutMs } : {});
        await applyGrabioOrderSyncResult(salePayload, data);
        if (data && data.alreadyExisted) {
            console.log(`[Grabio] Order already existed for localSaleId=${payload.localSaleId}`);
        } else {
            console.log(`[Grabio] Order pushed localSaleId=${payload.localSaleId} invoice=${data.invoiceNumber || 'pending'}`);
        }

        const ticket =
            data && data.eventTicket && typeof data.eventTicket === 'object'
                ? data.eventTicket
                : data && data.ticket && typeof data.ticket === 'object'
                    ? data.ticket
                    : null;
        const ticketNumber = String(
            (data && (data.ticketNumber || data.ticket_number)) ||
                ticket?.ticketNumber ||
                ticket?.ticket_number ||
                ''
        ).trim();
        const eventTicketId = String(
            (data && (data.eventTicketId || data.event_ticket_id)) ||
                ticket?.eventTicketId ||
                ticket?.id ||
                ''
        ).trim();

        return {
            success: true,
            orderId: data.orderId,
            invoiceNumber:
                formatGrabioInvoiceLabel(data.invoiceNumber) ||
                formatGrabioInvoiceLabel(salePayload.grabioInvoiceNumber) ||
                null,
            alreadyExisted: Boolean(data.alreadyExisted),
            localSaleId: payload.localSaleId,
            displayTicket: payload.displayTicket,
            eventTicketId: eventTicketId || null,
            ticketNumber: ticketNumber || null,
            eventTicket: ticket
        };
    } catch (error) {
        if (queueIfOffline) {
            await addGrabioOrderToQueue(salePayload);
            console.warn('[Grabio] Push failed, queued order for retry:', error);
            return {
                success: false,
                queued: true,
                reason: 'push_failed',
                localSaleId: payload.localSaleId,
                invoiceNumber: payload.invoiceNumber || null,
                displayTicket: payload.displayTicket,
                error: error.message || String(error)
            };
        }
        throw error;
    }
}

function saleHasGrabioOrder(sale) {
    const meta = getStoredGrabioMeta(sale);
    return Boolean(asString(meta.orderId).trim() || formatGrabioInvoiceLabel(meta.invoiceNumber));
}

async function queueGrabioRefund(refundPayload) {
    const body = toGrabioRefundPayload(refundPayload);
    if (!body.refunds.length) {
        throw new Error('Refund payload missing id, saleId, or amount');
    }
    const orderSynced = Boolean(refundPayload && refundPayload.orderSynced);
    if (!orderSynced || !isGrabioPaired() || !grabioOnline) {
        await addGrabioQueueItem(GRABIO_ENTITY_REFUND, 'refunds', body);
        return {
            success: false,
            queued: true,
            reason: !orderSynced ? 'order_not_synced' : (isGrabioPaired() ? 'offline' : 'not_paired')
        };
    }
    try {
        await postGrabioRefunds(body);
        return { success: true };
    } catch (error) {
        await addGrabioQueueItem(GRABIO_ENTITY_REFUND, 'refunds', body);
        console.warn('[Grabio] Refund queued for retry:', error);
        return { success: false, queued: true, reason: 'push_failed', error: error.message || String(error) };
    }
}

async function queueGrabioVoid(voidPayload) {
    const body = toGrabioVoidPayload(voidPayload);
    if (!body.voids.length) {
        throw new Error('Void payload missing localSaleId');
    }
    if (!isGrabioPaired() || !grabioOnline) {
        await addGrabioQueueItem(GRABIO_ENTITY_VOID, 'voids', body);
        return { success: false, queued: true, reason: isGrabioPaired() ? 'offline' : 'not_paired', cloudPayload: body };
    }
    try {
        await postGrabioVoids(body);
        return { success: true, cloudPayload: body };
    } catch (error) {
        await addGrabioQueueItem(GRABIO_ENTITY_VOID, 'voids', body);
        if (error && error.code === GRABIO_VOID_ENDPOINT_MISSING) {
            console.warn('[Grabio] POST /pos/voids missing. Outbox kept. Payload:', error.cloudPayload || body);
            return {
                success: false,
                queued: true,
                reason: GRABIO_VOID_ENDPOINT_MISSING,
                cloudPayload: error.cloudPayload || body
            };
        }
        console.warn('[Grabio] Void queued for retry:', error);
        return {
            success: false,
            queued: true,
            reason: 'push_failed',
            error: error.message || String(error),
            cloudPayload: body
        };
    }
}

async function pushGrabioPurchase(purchasePayload, options = {}) {
    const { queueIfOffline = true } = options;
    const payload = purchasePayload && typeof purchasePayload === 'object' ? { ...purchasePayload } : {};
    if (isGrabioDatedDocNumber(payload.invoiceNumber) || isGrabioDatedDocNumber(payload.poNumber)) {
        if (isGrabioDatedDocNumber(payload.invoiceNumber)) payload.invoiceNumber = '';
        if (isGrabioDatedDocNumber(payload.poNumber)) delete payload.poNumber;
    }

    const body = toGrabioPurchasePayload(payload);
    if (!isGrabioPaired()) {
        if (queueIfOffline) {
            await addGrabioQueueItem(GRABIO_ENTITY_PURCHASE, 'purchases', body);
            return { success: false, queued: true, reason: 'not_paired', poNumber: null };
        }
        return { success: false, skipped: true, reason: 'not_paired', poNumber: null };
    }
    if (!grabioOnline) {
        if (queueIfOffline) {
            await addGrabioQueueItem(GRABIO_ENTITY_PURCHASE, 'purchases', body);
            return { success: false, queued: true, reason: 'offline', poNumber: null };
        }
        return { success: false, skipped: true, reason: 'offline', poNumber: null };
    }
    try {
        const { data } = await postGrabioPurchases(body);
        const cloudPo = formatGrabioPurchaseLabel(
            data &&
                (data.poNumber ||
                    data.purchaseNumber ||
                    (data.purchase && (data.purchase.poNumber || data.purchase.purchaseNumber)) ||
                    (data.purchases &&
                        data.purchases[0] &&
                        (data.purchases[0].poNumber || data.purchases[0].purchaseNumber)))
        );
        return { success: true, poNumber: cloudPo || null };
    } catch (error) {
        if (queueIfOffline) {
            await addGrabioQueueItem(GRABIO_ENTITY_PURCHASE, 'purchases', body);
            return {
                success: false,
                queued: true,
                reason: 'push_failed',
                poNumber: null,
                error: error.message || String(error)
            };
        }
        throw error;
    }
}

function saleTimestampMs(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function isGrabioVoidedSale(sale) {
    const notes = parseGrabioJson(sale && sale.notes, {});
    return Boolean(notes && notes.grabio && notes.grabio.voided);
}

function getGrabioNetSalesTotal(startMs, endMs) {
    if (typeof runQuery !== 'function') return 0;
    const sales = runQuery('SELECT timestamp, date, totals, paymentMethod, refundId, notes FROM sales') || [];
    let gross = 0;
    for (const sale of sales) {
        if (isGrabioRefundLedgerSale(sale) || isGrabioVoidedSale(sale)) continue;
        const ts = saleTimestampMs(sale.timestamp);
        if (ts === null || ts < startMs || ts > endMs) continue;
        const totals = parseGrabioJson(sale.totals, {});
        gross += normalizeNumber(totals.total, 0);
    }
    const refunds = runQuery('SELECT timestamp, refundAmount FROM refunds') || [];
    let refundTotal = 0;
    for (const refund of refunds) {
        const ts = saleTimestampMs(refund.timestamp);
        if (ts === null || ts < startMs || ts > endMs) continue;
        refundTotal += normalizeNumber(refund.refundAmount, 0);
    }
    return gross - refundTotal;
}

async function initGrabioSync() {
    bindGrabioSyncListeners();
    await loadGrabioConfig();
    if (typeof initGrabioEventState === 'function') {
        await initGrabioEventState();
    }
    if (isGrabioPaired()) {
        startGrabioHeartbeat();
        if (grabioOnline) {
            try {
                await sendGrabioHeartbeat({ reason: 'start' });
            } catch (error) {
                console.warn('[Grabio] Startup profile sync failed:', error);
            }
            pushUnsyncedLocalProducts().catch((error) => {
                console.warn('[Grabio] Unsynced product backfill failed:', error);
            });
            drainGrabioQueue().catch((error) => {
                console.error('[Grabio] Initial queue drain failed:', error);
            });
            if (typeof syncGrabioEventAndOnlineOrderState === 'function') {
                syncGrabioEventAndOnlineOrderState({ silent: true }).catch((error) => {
                    console.warn('[Grabio] Initial event/order sync failed:', error);
                });
            }
        }
    }
}

if (typeof window !== 'undefined') {
    window.sendGrabioHeartbeat = sendGrabioHeartbeat;
    window.startGrabioHeartbeat = startGrabioHeartbeat;
    window.stopGrabioHeartbeat = stopGrabioHeartbeat;
    window.pullGrabioCatalog = pullGrabioCatalog;
    window.applyGrabioStoreProfile = applyGrabioStoreProfile;
    window.pushGrabioProducts = pushGrabioProducts;
    window.queueGrabioProducts = queueGrabioProducts;
    window.pushUnsyncedLocalProducts = pushUnsyncedLocalProducts;
    window.pushGrabioOrder = pushGrabioOrder;
    window.postGrabioCustomerRepair = postGrabioCustomerRepair;
    window.drainGrabioQueue = drainGrabioQueue;
    window.queueGrabioOrderForSync = addGrabioOrderToQueue;
    window.saleHasGrabioOrder = saleHasGrabioOrder;
    window.isTransientNetworkError = isTransientNetworkError;
    window.grabioPostJson = grabioPostJson;
    window.grabioFreshRefundKey = grabioFreshRefundKey;
    window.ensureGrabioRefundIdColumn = ensureGrabioRefundIdColumn;
    window.grabioRefundPushId = grabioRefundPushId;
    window.toGrabioRefundPayload = toGrabioRefundPayload;
    window.queueGrabioRefund = queueGrabioRefund;
    window.queueGrabioVoid = queueGrabioVoid;
    window.pushGrabioPurchase = pushGrabioPurchase;
    window.mapGrabioPurchaseFields = mapGrabioPurchaseFields;
    window.mapGrabioProductPushFields = mapGrabioProductPushFields;
    window.ensureGrabioSaleIdentity = ensureGrabioSaleIdentity;
    window.getGrabioLocalSaleId = getGrabioLocalSaleId;
    window.getGrabioDisplayTicket = getGrabioDisplayTicket;
    window.getGrabioInvoiceDisplay = getGrabioInvoiceDisplay;
    window.getGrabioNetSalesTotal = getGrabioNetSalesTotal;
    window.formatGrabioInvoiceLabel = formatGrabioInvoiceLabel;
    window.formatGrabioPurchaseLabel = formatGrabioPurchaseLabel;
    window.allocateGrabioDocNumber = allocateGrabioDocNumber;
    window.isGrabioInventoryProduct = isGrabioInventoryProduct;
    window.initGrabioSync = initGrabioSync;

    const bootSync = () => {
        if (window.dbReady && typeof window.dbReady.then === 'function') {
            window.dbReady.then(initGrabioSync).catch(initGrabioSync);
        } else {
            setTimeout(initGrabioSync, 1000);
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootSync);
    } else {
        bootSync();
    }
}
