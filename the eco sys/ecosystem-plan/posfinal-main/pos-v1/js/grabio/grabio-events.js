// ===================================
// GRABIO POS - EVENT STATE + ALERTS
// ===================================

const GRABIO_EVENT_SETTING_KEYS = {
    activeEvent: 'grabio_active_event_cache',
    activeEventUpdatedAt: 'grabio_active_event_updated_at',
    onlineOrdersCursor: 'grabio_online_orders_cursor',
    eventsSyncCursor: 'grabio_events_sync_cursor',
    eventEntriesPrefix: 'grabio_event_entries_',
    storeEvents: 'grabio_store_events_list'
};

const GRABIO_EVENT_SETTINGS_CATEGORY = 'grabio-events';
const GRABIO_EVENT_SALE_SESSION_KEY = 'grabio-current-sale-event-link';
const GRABIO_EVENT_SALE_TYPE_SESSION_KEY = 'grabio-current-sale-event-type';
const GRABIO_EVENT_LINKED_ENTRY_SESSION_KEY = 'grabio-current-linked-entry-id';
const GRABIO_EVENT_LINKED_TICKET_SESSION_KEY = 'grabio-current-linked-ticket';
const GRABIO_DEFAULT_INCLUDED_DRINKS = 3;
const GRABIO_EVENT_ENTRY_CATEGORY = 'ticket';
const GRABIO_EVENT_ENDPOINT_COOLDOWN_MS = 5 * 60 * 1000;
const GRABIO_EVENT_EXPIRED_NOTIFY_KEY = 'grabio-expired-event-notified-id';
const GRABIO_DRINK_BENEFITS = ['none', 'included', 'open_bar'];
const GRABIO_INCLUDED_SCOPES = ['drinks', 'food', 'all'];

let grabioActiveEvent = null;
let grabioStoreEventsCache = [];
let grabioCurrentSaleEventLinked = false;
let grabioCurrentEventSaleType = 'cash';
let grabioLinkedEntryId = '';
let grabioLinkedTicket = null;
let grabioEventsInitialized = false;
let grabioActiveEventEndpointUnavailableUntil = 0;
let grabioOnlineOrdersEndpointUnavailableUntil = 0;
let grabioEventsListEndpointUnavailableUntil = 0;
let grabioEventTicketsEndpointUnavailableUntil = 0;
let grabioOnlineOrderPollInFlight = false;
let grabioActiveEventPollInFlight = false;
let grabioEventUiBound = false;
let grabioExpiredEventWatchTimer = null;

function getGrabioEventAuthQuery(extra = {}) {
    if (typeof getGrabioConfig !== 'function') return null;
    const cfg = getGrabioConfig();
    const storeId = String(cfg.storeId || '').trim();
    const deviceId = String(cfg.deviceId || '').trim();
    const deviceToken = String(cfg.deviceToken || '').trim();
    if (!storeId || !deviceId || !deviceToken) return null;
    return new URLSearchParams({
        storeId,
        deviceId,
        deviceToken,
        ...extra
    });
}

function isGrabioEventEndpointCoolingDown(kind) {
    const until =
        kind === 'online-orders'
            ? grabioOnlineOrdersEndpointUnavailableUntil
            : kind === 'events-list'
                ? grabioEventsListEndpointUnavailableUntil
                : kind === 'event-tickets'
                    ? grabioEventTicketsEndpointUnavailableUntil
                    : grabioActiveEventEndpointUnavailableUntil;
    return Date.now() < until;
}

function markGrabioEventEndpointUnavailable(kind) {
    const until = Date.now() + GRABIO_EVENT_ENDPOINT_COOLDOWN_MS;
    if (kind === 'online-orders') {
        grabioOnlineOrdersEndpointUnavailableUntil = until;
    } else if (kind === 'events-list') {
        grabioEventsListEndpointUnavailableUntil = until;
    } else if (kind === 'event-tickets') {
        grabioEventTicketsEndpointUnavailableUntil = until;
    } else {
        grabioActiveEventEndpointUnavailableUntil = until;
    }
}

function parseGrabioJson(value, fallback = null) {
    if (!value) return fallback;
    if (typeof value === 'object') return value;
    try {
        return JSON.parse(value);
    } catch (error) {
        return fallback;
    }
}

function normalizeGrabioEvent(rawEvent) {
    if (!rawEvent || typeof rawEvent !== 'object') return null;
    const id =
        String(rawEvent.id || rawEvent.eventId || rawEvent.event_id || rawEvent.uuid || '').trim();
    const name =
        String(rawEvent.name || rawEvent.eventName || rawEvent.title || rawEvent.label || '').trim();
    if (!id || !name) return null;

    const normalized = {
        id,
        eventId: id,
        name,
        eventName: name,
        status: String(rawEvent.status || 'active').trim() || 'active',
        saleMode: String(rawEvent.saleMode || rawEvent.sale_mode || 'mark_only').trim() || 'mark_only',
        settings:
            rawEvent.settings && typeof rawEvent.settings === 'object'
                ? rawEvent.settings
                : {},
        includedDrinks: normalizeIncludedDrinks(
            rawEvent.includedDrinks ??
                rawEvent.included_drinks ??
                rawEvent.settings?.includedDrinks ??
                rawEvent.settings?.freeDrinkCount
        ),
        discountPercent: normalizeDiscountPercent(
            rawEvent.discountPercent ??
                rawEvent.discount_percent ??
                rawEvent.settings?.discountPercent ??
                rawEvent.settings?.percent
        ),
        entryFeeAmount: normalizeMoneyAmount(
            rawEvent.entryFeeAmount ??
                rawEvent.entry_fee_amount ??
                rawEvent.settings?.entryFeeAmount ??
                rawEvent.settings?.entryFee
        ),
        drinkBenefit: normalizeDrinkBenefit(
            rawEvent.drinkBenefit ??
                rawEvent.drink_benefit ??
                rawEvent.settings?.drinkBenefit,
            {
                entryFeeAmount: normalizeMoneyAmount(
                    rawEvent.entryFeeAmount ??
                        rawEvent.entry_fee_amount ??
                        rawEvent.settings?.entryFeeAmount
                ),
                openBar: rawEvent.openBar ?? rawEvent.open_bar ?? rawEvent.settings?.openBar
            }
        ),
        includedScope: normalizeIncludedScope(
            rawEvent.includedScope ??
                rawEvent.included_scope ??
                rawEvent.settings?.includedScope ??
                rawEvent.settings?.productScope
        ),
        openBar: Boolean(rawEvent.openBar ?? rawEvent.open_bar ?? rawEvent.settings?.openBar),
        entryTicket: normalizeGrabioEventEntryTicket(rawEvent),
        linkTicketsToSales: rawEvent.linkTicketsToSales !== false,
        startAt: rawEvent.startAt || rawEvent.start_at || rawEvent.startsAt || null,
        endAt: rawEvent.endAt || rawEvent.end_at || rawEvent.endsAt || null,
        updatedAt: rawEvent.updatedAt || rawEvent.updated_at || new Date().toISOString()
    };
    return finalizeEventSaleSettings(normalized);
}

function normalizeIncludedDrinks(value) {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : GRABIO_DEFAULT_INCLUDED_DRINKS;
}

function normalizeDiscountPercent(value) {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 100) : 0;
}

function normalizeMoneyAmount(value) {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function normalizeDrinkBenefit(value, options = {}) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'open_bar' || raw === 'openbar' || options.openBar === true) return 'open_bar';
    if (raw === 'included' || raw === 'included_drinks' || raw === 'drinks') return 'included';
    if (raw === 'none' || raw === 'mark_only') return 'none';
    if (options.openBar === true) return 'open_bar';
    if (normalizeMoneyAmount(options.entryFeeAmount) > 0) return 'included';
    return 'none';
}

function normalizeIncludedScope(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'food' || raw === 'food_only') return 'food';
    if (raw === 'all' || raw === 'any' || raw === 'all_products') return 'all';
    return 'drinks';
}

function deriveGrabioEventSaleMode(event) {
    const entryFeeAmount = normalizeMoneyAmount(event?.entryFeeAmount ?? event?.entryTicket?.feeAmount);
    const discountPercent = normalizeDiscountPercent(event?.discountPercent);
    if (entryFeeAmount > 0) return 'entry_fee';
    if (discountPercent > 0) return 'percent_discount';
    return 'mark_only';
}

function formatGrabioEventPackageSummary(event) {
    if (!event) return 'Mark sales only';
    const parts = [];
    const fee = normalizeMoneyAmount(event.entryFeeAmount ?? event.entryTicket?.feeAmount);
    const discount = normalizeDiscountPercent(event.discountPercent);
    const benefit = normalizeDrinkBenefit(event.drinkBenefit, {
        entryFeeAmount: fee,
        openBar: event.openBar
    });
    const scope = normalizeIncludedScope(event.includedScope);

    if (fee > 0) parts.push(`$${fee.toFixed(2)} entry`);
    if (discount > 0) parts.push(`${discount}% off`);
    if (benefit === 'open_bar') {
        parts.push(`open bar (${scope})`);
    } else if (benefit === 'included') {
        parts.push(`${normalizeIncludedDrinks(event.includedDrinks)} ${scope}`);
    }
    if (parts.length === 0) return 'Mark sales only';
    return parts.join(' · ');
}

function finalizeEventSaleSettings(event) {
    if (!event || typeof event !== 'object') return event;
    const entryFeeAmount = normalizeMoneyAmount(event.entryFeeAmount ?? event.entryTicket?.feeAmount);
    const discountPercent = normalizeDiscountPercent(event.discountPercent);
    const drinkBenefit = normalizeDrinkBenefit(event.drinkBenefit ?? event.settings?.drinkBenefit, {
        entryFeeAmount,
        openBar: event.openBar ?? event.settings?.openBar
    });
    const includedScope = normalizeIncludedScope(
        event.includedScope ?? event.settings?.includedScope ?? event.settings?.productScope
    );
    const includedDrinks =
        drinkBenefit === 'open_bar'
            ? 999
            : drinkBenefit === 'included'
                ? normalizeIncludedDrinks(event.includedDrinks)
                : 0;

    const next = {
        ...event,
        entryFeeAmount,
        discountPercent,
        drinkBenefit,
        includedScope,
        includedDrinks,
        openBar: drinkBenefit === 'open_bar',
        // Derived for Grabio API backward compatibility — NOT mutually exclusive with discount.
        saleMode: deriveGrabioEventSaleMode({ entryFeeAmount, discountPercent })
    };

    next.settings = {
        ...(event.settings && typeof event.settings === 'object' ? event.settings : {}),
        discountPercent,
        entryFeeAmount,
        drinkBenefit,
        includedScope,
        includedDrinks,
        openBar: drinkBenefit === 'open_bar'
    };

    return next;
}

function eventHasEntryTicketProduct(event) {
    if (!event) return false;
    return normalizeMoneyAmount(event.entryFeeAmount ?? event.entryTicket?.feeAmount) > 0;
}

function normalizeGrabioEventEntryTicket(rawEvent) {
    const ticketSource =
        rawEvent?.entryTicket && typeof rawEvent.entryTicket === 'object'
            ? rawEvent.entryTicket
            : rawEvent?.settings?.entryTicket && typeof rawEvent.settings.entryTicket === 'object'
                ? rawEvent.settings.entryTicket
                : null;
    if (!ticketSource) return null;

    const productId = String(
        ticketSource.productId || ticketSource.product_id || ticketSource.id || ''
    ).trim();
    if (!productId) return null;

    return {
        productId,
        feeAmount: normalizeMoneyAmount(
            ticketSource.feeAmount ??
                ticketSource.fee ??
                rawEvent?.entryFeeAmount ??
                rawEvent?.settings?.entryFeeAmount
        ),
        includedDrinks: normalizeIncludedDrinks(
            ticketSource.includedDrinks ??
                ticketSource.included_drinks ??
                rawEvent?.includedDrinks ??
                rawEvent?.settings?.includedDrinks
        )
    };
}

function isGrabioEventEntryProduct(product) {
    if (!product || typeof product !== 'object') return false;

    const category = String(product.category || '').trim().toLowerCase();
    if (category === 'ticket' || category === 'event entry') return true;

    const name = String(product.name || '').trim();
    if (/^entry\s*[·•\-|]\s*/i.test(name)) return true;

    const productId = String(product.id || '').trim();
    if (!productId) return false;

    const activeEvent = getActiveGrabioEvent();
    if (activeEvent?.entryTicket?.productId && String(activeEvent.entryTicket.productId) === productId) {
        return true;
    }

    return false;
}

function getCachedStoreEvents() {
    return Array.isArray(grabioStoreEventsCache) ? grabioStoreEventsCache.slice() : [];
}

function findStoreEventForEntryProduct(product) {
    if (!product) return null;
    const productId = String(product.id || '').trim();
    const events = getCachedStoreEvents();

    if (productId) {
        const byProductId = events.find((event) => {
            if (!event) return false;
            const entryId = parsePositiveIntId(event.entryTicket?.productId);
            return entryId !== null && String(entryId) === productId;
        });
        if (byProductId) return byProductId;
    }

    const nameMatch = String(product.name || '').match(/^entry\s*[·•\-|]\s*(.+)$/i);
    if (nameMatch) {
        const eventName = nameMatch[1].trim().toLowerCase();
        const byName = events.find((event) => {
            const name = String(event?.eventName || event?.name || '')
                .trim()
                .toLowerCase();
            return name && name === eventName;
        });
        if (byName) return byName;
    }

    return null;
}

function resolveGrabioEventForEntryProduct(product) {
    if (!product) return getActiveGrabioEvent();

    const matched = findStoreEventForEntryProduct(product);
    if (matched) return matched;

    const productId = String(product.id || '').trim();
    const activeEvent = getActiveGrabioEvent();
    if (
        activeEvent &&
        activeEvent.entryTicket?.productId &&
        String(activeEvent.entryTicket.productId) === productId
    ) {
        return activeEvent;
    }

    if (/^entry\s*[·•\-|]\s*(.+)$/i.test(String(product.name || ''))) {
        const eventName = String(product.name || '')
            .replace(/^entry\s*[·•\-|]\s*/i, '')
            .trim();
        if (activeEvent && (activeEvent.eventName || activeEvent.name) === eventName) {
            return activeEvent;
        }
    }

    return activeEvent;
}

function cartHasGrabioEventEntryProduct(items = typeof cart !== 'undefined' ? cart : []) {
    if (!Array.isArray(items)) return false;
    return items.some((item) => item._grabioEventEntryProduct || isGrabioEventEntryProduct(item));
}

async function refreshGrabioCatalogAfterEventChange(options = {}) {
    let pullResult = { success: false, skipped: true };

    if (!options.skipPull && typeof pullGrabioCatalog === 'function') {
        try {
            pullResult = await pullGrabioCatalog();
        } catch (error) {
            console.warn('[Grabio] Catalog pull after event change failed:', error);
            pullResult = { success: false, error: error.message || String(error) };
        }
    }

    await syncLocalEventEntryProductsForStore();
    await reloadPosProductMenu();

    if (pullResult.success) {
        if (typeof showNotification === 'function') {
            showNotification('Event catalog updated — Entry product is on the menu', 'success');
        }
    } else if (!options.silent && typeof showNotification === 'function') {
        showNotification(
            'Entry ticket added to menu locally. Tap All categories if you do not see it yet.',
            'info'
        );
    }

    return pullResult;
}

function parsePositiveIntId(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
    const asString = String(value).trim();
    if (!/^\d+$/.test(asString)) return null;
    const parsed = parseInt(asString, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function getEventEntryProductId(event) {
    return parsePositiveIntId(event?.entryTicket?.productId);
}

function getEventEntryProductName(event) {
    const name = String(event?.eventName || event?.name || 'Event').trim();
    return `Entry · ${name}`;
}

async function allocateLocalEventEntryProductId(event) {
    const existingId = getEventEntryProductId(event);
    if (existingId) return existingId;

    const productName = getEventEntryProductName(event);
    if (typeof runQuery === 'function') {
        try {
            const byName = await runQuery('SELECT id FROM products WHERE name = ? LIMIT 1', [
                productName
            ]);
            const namedId = parsePositiveIntId(byName?.[0]?.id);
            if (namedId) return namedId;
        } catch (error) {
            console.warn('[Grabio] Entry product name lookup failed:', error);
        }

        try {
            const maxRows = await runQuery('SELECT MAX(id) as maxId FROM products');
            const maxId = parsePositiveIntId(maxRows?.[0]?.maxId) || 0;
            return maxId + 1;
        } catch (error) {
            console.warn('[Grabio] Entry product max id lookup failed:', error);
        }
    }

    return Date.now() % 1000000000;
}

function shouldShowGrabioEventEntryProductOnMenu(product) {
    if (!isGrabioEventEntryProduct(product)) return true;
    const event = resolveGrabioEventForEntryProduct(product);
    if (!event) {
        // Keep locally provisioned Entry products visible until their event is ended/deleted.
        return true;
    }
    return (
        (event.status === 'active' || event.status === 'scheduled') &&
        eventHasEntryTicketProduct(event)
    );
}

async function reloadPosProductMenu() {
    try {
        if (typeof loadProductsFromDB === 'function') {
            const products = await loadProductsFromDB();
            if (typeof window !== 'undefined' && Array.isArray(window.PRODUCTS)) {
                window.PRODUCTS.splice(0, window.PRODUCTS.length, ...products);
            } else if (typeof window !== 'undefined') {
                window.PRODUCTS = products;
            }
            if (typeof loadCategoriesFromProducts === 'function') {
                loadCategoriesFromProducts();
            }
            if (typeof filterByCategory === 'function' && document.getElementById('product-search')) {
                filterByCategory('all');
                return;
            }
            if (typeof renderProducts === 'function') {
                renderProducts(products);
            }
            return;
        }
        if (typeof reloadProducts === 'function') {
            await reloadProducts();
        }
    } catch (error) {
        console.warn('[Grabio] Failed to reload POS product menu:', error);
    }
}

async function ensureProductsTableColumnsForEntry() {
    if (typeof runExec !== 'function' || typeof runQuery !== 'function') return;
    const columnsToAdd = [
        { name: 'cost', type: 'REAL DEFAULT 0' },
        { name: 'type', type: 'TEXT DEFAULT \'item\'' },
        { name: 'unit', type: 'TEXT' },
        { name: 'hourlyEnabled', type: 'INTEGER DEFAULT 0' },
        { name: 'firstHourRate', type: 'REAL DEFAULT 0' },
        { name: 'additionalHourRate', type: 'REAL DEFAULT 0' },
        { name: 'serviceDuration', type: 'INTEGER DEFAULT 60' }
    ];
    for (const column of columnsToAdd) {
        try {
            runQuery(`SELECT ${column.name} FROM products LIMIT 1`);
        } catch (error) {
            try {
                await runExec(`ALTER TABLE products ADD COLUMN ${column.name} ${column.type}`);
            } catch (alterError) {
                console.warn(`[Grabio] Could not add products.${column.name}:`, alterError);
            }
        }
    }
}

async function upsertLocalEventEntryProduct(event) {
    if (!event || !eventHasEntryTicketProduct(event) || typeof runExec !== 'function') {
        return null;
    }

    const fee = normalizeMoneyAmount(event.entryFeeAmount ?? event.entryTicket?.feeAmount);
    if (fee <= 0) return null;

    const eventId = String(event.eventId || event.id || '').trim();
    if (!eventId) return null;

    await ensureProductsTableColumnsForEntry();

    // products.id is INTEGER PRIMARY KEY — never insert string ids like "grabio-entry-…".
    const productId = await allocateLocalEventEntryProductId(event);
    const productName = getEventEntryProductName(event);
    const now = Date.now();

    const productPayload = {
        id: productId,
        name: productName,
        category: GRABIO_EVENT_ENTRY_CATEGORY,
        type: 'service',
        price: fee,
        cost: 0,
        icon: '🎫',
        barcode: null,
        stock: 9999,
        unit: 'pieces',
        hourlyEnabled: 0,
        firstHourRate: 0,
        additionalHourRate: 0,
        serviceDuration: 60,
        description: `Grabio event entry for ${event.eventName || event.name || 'event'}`,
        createdAt: now,
        updatedAt: now
    };

    try {
        if (typeof saveProductToDB === 'function') {
            const saved = await saveProductToDB(productPayload);
            if (saved === false) {
                throw new Error('saveProductToDB returned false');
            }
        } else {
            await runExec(
                `INSERT OR REPLACE INTO products
                    (id, name, category, type, price, cost, icon, barcode, stock, unit, hourlyEnabled, firstHourRate, additionalHourRate, serviceDuration, description, createdAt, updatedAt, synced)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
                [
                    productPayload.id,
                    productPayload.name,
                    productPayload.category,
                    productPayload.type,
                    productPayload.price,
                    productPayload.cost,
                    productPayload.icon,
                    productPayload.barcode,
                    productPayload.stock,
                    productPayload.unit,
                    productPayload.hourlyEnabled,
                    productPayload.firstHourRate,
                    productPayload.additionalHourRate,
                    productPayload.serviceDuration,
                    productPayload.description,
                    productPayload.createdAt,
                    productPayload.updatedAt
                ]
            );
            if (typeof saveDatabase === 'function') {
                await saveDatabase();
            }
        }
    } catch (error) {
        console.error('[Grabio] Entry product upsert failed:', error);
        // Fallback without optional columns that may still be missing.
        await runExec(
            `INSERT OR REPLACE INTO products
                (id, name, category, price, icon, barcode, stock, description, createdAt, updatedAt, synced)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
            [
                productId,
                productName,
                GRABIO_EVENT_ENTRY_CATEGORY,
                fee,
                '🎫',
                null,
                9999,
                productPayload.description,
                now,
                now
            ]
        );
        if (typeof saveDatabase === 'function') {
            await saveDatabase();
        }
    }

    await patchStoreEventEntryTicket(eventId, {
        productId,
        feeAmount: fee,
        includedDrinks: normalizeIncludedDrinks(
            event.includedDrinks ?? event.entryTicket?.includedDrinks
        )
    });

    return productId;
}

async function patchStoreEventEntryTicket(eventId, entryTicket) {
    const events = await loadStoreEvents();
    const index = events.findIndex(
        (event) => event.id === eventId || event.eventId === eventId
    );
    if (index === -1) return null;

    const current = events[index];
    const updated = normalizeStoreEvent({
        ...current,
        entryTicket: {
            ...(current.entryTicket || {}),
            ...entryTicket
        },
        entryFeeAmount: normalizeMoneyAmount(entryTicket.feeAmount ?? current.entryFeeAmount),
        includedDrinks: normalizeIncludedDrinks(
            entryTicket.includedDrinks ?? current.includedDrinks
        )
    });

    events[index] = updated;
    await saveStoreEvents(events);

    const cached = getActiveGrabioEvent();
    if (
        cached &&
        (cached.id === eventId || cached.eventId === eventId) &&
        updated.status === 'active'
    ) {
        await cacheGrabioActiveEvent(updated);
    }

    return updated;
}

async function removeLocalEventEntryProduct(event) {
    if (!event || typeof runExec !== 'function') return;

    const productId = getEventEntryProductId(event);
    if (!productId) return;

    await runExec('DELETE FROM products WHERE id = ?', [productId]);
}

async function syncLocalEventEntryProductsForStore() {
    const events = await loadStoreEvents();
    for (const event of events) {
        if (!eventHasEntryTicketProduct(event)) continue;
        if (event.status === 'active' || event.status === 'scheduled') {
            await upsertLocalEventEntryProduct(event);
        } else {
            await removeLocalEventEntryProduct(event);
        }
    }

    // Migrate legacy "Event Entry" category labels to "ticket".
    if (typeof runExec === 'function') {
        try {
            await runExec(
                `UPDATE products SET category = ?, updatedAt = ? WHERE lower(category) = 'event entry'`,
                [GRABIO_EVENT_ENTRY_CATEGORY, Date.now()]
            );
            if (typeof saveDatabase === 'function') {
                await saveDatabase();
            }
        } catch (error) {
            console.warn('[Grabio] Failed migrating Event Entry category to ticket:', error);
        }
    }
}

async function ensureActiveEventEntryProductOnMenu() {
    await syncLocalEventEntryProductsForStore();
    await reloadPosProductMenu();
    renderGrabioEventSaleToggle();
    const events = await loadStoreEvents();
    return events.filter(
        (event) =>
            event &&
            event.status !== 'ended' &&
            eventHasEntryTicketProduct(event)
    ).length;
}

async function applyGrabioServerEventResponse(serverPayload) {
    if (!serverPayload || typeof serverPayload !== 'object') return null;

    const serverEvent = normalizeStoreEvent(
        serverPayload.event || serverPayload.activeEvent || serverPayload
    );
    if (!serverEvent) return null;

    const events = await loadStoreEvents();
    const index = events.findIndex(
        (event) =>
            event.id === serverEvent.id ||
            event.eventId === serverEvent.eventId ||
            event.id === serverEvent.eventId ||
            event.eventId === serverEvent.id
    );

    if (index === -1) return serverEvent;

    const merged = normalizeStoreEvent({
        ...events[index],
        ...serverEvent,
        // Keep local package money fields if server omits them.
        entryFeeAmount:
            normalizeMoneyAmount(serverEvent.entryFeeAmount) > 0
                ? serverEvent.entryFeeAmount
                : events[index].entryFeeAmount,
        discountPercent:
            normalizeDiscountPercent(serverEvent.discountPercent) > 0
                ? serverEvent.discountPercent
                : events[index].discountPercent,
        entryTicket: {
            ...(events[index].entryTicket || {}),
            ...(serverEvent.entryTicket || {})
        }
    });

    events[index] = merged;
    await saveStoreEvents(events);

    if (merged.status === 'active') {
        await cacheGrabioActiveEvent(merged);
    }

    return merged;
}

async function pushStoreEventAndMerge(event) {
    try {
        const result = await pushStoreEventToGrabio(event);
        if (result?.success && result.data) {
            await applyGrabioServerEventResponse(result.data.event || result.data);
        }
        return result;
    } catch (error) {
        console.warn('[Grabio] Event push failed:', error);
        return { success: false, error: error.message || String(error) };
    }
}

function installGrabioEntryProductHooks() {
    if (typeof window === 'undefined' || typeof window.addToCart !== 'function') return;
    if (window.addToCart.__grabioEntryWrapped) return;

    const originalAddToCart = window.addToCart;
    window.addToCart = function grabioWrappedAddToCart(product) {
        const isEntryProduct = isGrabioEventEntryProduct(product);
        const activeEvent = getActiveGrabioEvent();

        // Event ON → every menu tap is tagged to the event account.
        if (activeEvent && grabioCurrentSaleEventLinked) {
            // keep linked
        } else if (isEntryProduct && activeEvent) {
            setCurrentSaleEventLinked(true);
        }

        originalAddToCart(product);

        if (typeof cart === 'undefined' || !Array.isArray(cart)) return;

        if (isEntryProduct) {
            const event = resolveGrabioEventForEntryProduct(product) || activeEvent;
            const cartItem = cart.find((item) => String(item.id) === String(product.id));
            if (cartItem) {
                cartItem._grabioEventEntryProduct = true;
                if (event) {
                    cartItem._grabioEventId = event.eventId || event.id;
                }
            }
            setGrabioEventSaleType('entry_ticket');
            if (typeof showNotification === 'function') {
                showNotification('Entry added — guest name on payment screen', 'info');
            }
        } else if (activeEvent && grabioCurrentSaleEventLinked) {
            const cartItem = cart.find((item) => String(item.id) === String(product.id));
            if (cartItem) {
                cartItem._grabioEventId = activeEvent.eventId || activeEvent.id;
            }
        }

        renderGrabioEventSaleToggle();
        if (typeof saveCartToStorage === 'function') {
            saveCartToStorage();
        }
    };
    window.addToCart.__grabioEntryWrapped = true;
}

function buildGrabioEntryProductSaleMetadata(saleData) {
    const entryItem = (saleData?.items || []).find(
        (item) => item._grabioEventEntryProduct || isGrabioEventEntryProduct(item)
    );
    if (!entryItem) return null;

    const event = resolveGrabioEventForEntryProduct(entryItem);
    if (!event) return null;

    const customerInfo =
        saleData && saleData.customerInfo && typeof saleData.customerInfo === 'object'
            ? saleData.customerInfo
            : {};
    const customerName = String(customerInfo.name || '').trim();
    const customerPhone = String(customerInfo.phone || '').trim();

    return {
        _grabioEventSale: 1,
        isEventSale: true,
        eventId: event.eventId || event.id,
        eventName: event.eventName || event.name,
        eventSaleType: 'entry_fee',
        isEventEntryFee: true,
        entryCustomerName: customerName,
        entryCustomerPhone: customerPhone || null,
        entryProductId: entryItem.id,
        eventSnapshot: {
            eventId: event.eventId || event.id,
            eventName: event.eventName || event.name,
            status: event.status,
            saleMode: event.saleMode || 'entry_fee',
            includedDrinks: normalizeIncludedDrinks(
                event.entryTicket?.includedDrinks ?? event.includedDrinks
            ),
            entryFeeAmount: normalizeMoneyAmount(
                event.entryTicket?.feeAmount ?? event.entryFeeAmount
            ),
            linkTicketsToSales: event.linkTicketsToSales !== false,
            startAt: event.startAt || null,
            endAt: event.endAt || null,
            updatedAt: event.updatedAt || null
        }
    };
}

function applyGrabioOrderTicketToSale(saleData, grabioResult) {
    if (!saleData || !grabioResult) return saleData;

    const ticket =
        grabioResult.eventTicket && typeof grabioResult.eventTicket === 'object'
            ? grabioResult.eventTicket
            : null;
    const ticketNumber = String(
        grabioResult.ticketNumber || ticket?.ticketNumber || ticket?.ticket_number || ''
    ).trim();
    const eventTicketId = String(
        grabioResult.eventTicketId || ticket?.eventTicketId || ticket?.id || ''
    ).trim();

    if (!ticketNumber && !eventTicketId) return saleData;

    saleData.eventTicketId = eventTicketId || saleData.eventTicketId || null;
    saleData.eventTicketNumber = ticketNumber || saleData.eventTicketNumber || null;
    saleData.ticketNumber = saleData.eventTicketNumber;

    const existingNotes =
        typeof saleData.notes === 'string'
            ? parseGrabioJson(saleData.notes, {})
            : saleData.notes && typeof saleData.notes === 'object'
                ? saleData.notes
                : {};

    const grabioEvent =
        existingNotes.grabioEvent && typeof existingNotes.grabioEvent === 'object'
            ? existingNotes.grabioEvent
            : {};

    saleData.notes = JSON.stringify({
        ...existingNotes,
        _grabioEventSale: 1,
        grabioEvent: {
            ...grabioEvent,
            eventTicketId: saleData.eventTicketId,
            ticketNumber: saleData.eventTicketNumber
        }
    });

    return saleData;
}

function saleHasGrabioEventEntryProduct(saleData) {
    return cartHasGrabioEventEntryProduct(saleData?.items || []);
}

function getActiveEventDiscountPercent() {
    const event = getActiveGrabioEvent();
    if (!event) return 0;
    // Discount stacks with entry fee — not exclusive to percent_discount mode.
    return normalizeDiscountPercent(event.discountPercent);
}

function getActiveEventEntryFeeAmount() {
    const event = getActiveGrabioEvent();
    if (!event) return 0;
    return normalizeMoneyAmount(event.entryFeeAmount);
}

function getGrabioEventSaleType() {
    return grabioCurrentEventSaleType || 'cash';
}

function getActiveEventDrinkBenefit() {
    const event = getActiveGrabioEvent();
    if (!event) return 'none';
    return normalizeDrinkBenefit(event.drinkBenefit, {
        entryFeeAmount: event.entryFeeAmount,
        openBar: event.openBar
    });
}

function getActiveEventIncludedScope() {
    const event = getActiveGrabioEvent();
    return normalizeIncludedScope(event?.includedScope);
}

function getActiveEventIncludedDrinks() {
    const event = getActiveGrabioEvent();
    if (!event) return 0;
    if (getActiveEventDrinkBenefit() === 'open_bar') return 999;
    if (getActiveEventDrinkBenefit() !== 'included') return 0;
    return normalizeIncludedDrinks(event.includedDrinks);
}

function isProductInGrabioEventIncludedScope(product, scope = getActiveEventIncludedScope()) {
    if (!product) return false;
    if (scope === 'all') return true;

    const category = String(product.category || '').trim().toLowerCase();
    const name = String(product.name || '').trim().toLowerCase();
    const type = String(product.type || '').trim().toLowerCase();
    const isDrink =
        /drink|beverage|beer|wine|cocktail|bar|alcohol|soft|juice|water|soda/.test(category) ||
        /drink|beer|wine|cocktail|soda|juice/.test(name);
    const isFood =
        /food|meal|kitchen|snack|pizza|burger|sandwich|dessert|appetizer/.test(category) ||
        type === 'product';

    if (scope === 'drinks') return isDrink;
    if (scope === 'food') return isFood || (!isDrink && type !== 'service');
    return true;
}

function countSaleScopedQuantity(items, scope = getActiveEventIncludedScope()) {
    if (!Array.isArray(items)) return 0;
    return items.reduce((sum, item) => {
        if (item?._eventEntryLine || item?._grabioEventEntryProduct || isGrabioEventEntryProduct(item)) {
            return sum;
        }
        if (!isProductInGrabioEventIncludedScope(item, scope)) return sum;
        return sum + Math.max(0, parseInt(item.quantity, 10) || 0);
    }, 0);
}

function getEventEntriesSettingKey(eventId) {
    return `${GRABIO_EVENT_SETTING_KEYS.eventEntriesPrefix}${String(eventId || '').trim()}`;
}

async function loadEventEntriesRegistry(eventId) {
    if (!eventId || typeof getAppSetting !== 'function') return [];
    const raw = getAppSetting(getEventEntriesSettingKey(eventId));
    const parsed = parseGrabioJson(raw, []);
    return Array.isArray(parsed) ? parsed : [];
}

async function saveEventEntriesRegistry(eventId, entries) {
    if (!eventId || typeof setAppSetting !== 'function') return;
    await setAppSetting(
        getEventEntriesSettingKey(eventId),
        JSON.stringify(Array.isArray(entries) ? entries : []),
        GRABIO_EVENT_SETTINGS_CATEGORY
    );
}

async function getActiveEventEntries() {
    const event = getActiveGrabioEvent();
    if (!event) return [];
    return loadEventEntriesRegistry(event.eventId || event.id);
}

function countSaleDrinkQuantity(items) {
    if (!Array.isArray(items)) return 0;
    return items.reduce((sum, item) => sum + Math.max(0, parseInt(item.quantity, 10) || 0), 0);
}

function buildEventEntryId(receiptNumber, eventId) {
    const receipt = String(receiptNumber || '').trim();
    const eventPart = String(eventId || 'event').trim();
    return receipt ? `entry-${eventPart}-${receipt}` : `entry-${eventPart}-${Date.now()}`;
}

async function loadStoreEvents() {
    if (typeof getAppSetting !== 'function') {
        grabioStoreEventsCache = [];
        return [];
    }
    const parsed = parseGrabioJson(getAppSetting(GRABIO_EVENT_SETTING_KEYS.storeEvents), []);
    const events = Array.isArray(parsed)
        ? parsed.map((event) => normalizeStoreEvent(event)).filter(Boolean)
        : [];
    grabioStoreEventsCache = events;
    return events;
}

async function saveStoreEvents(events) {
    const next = Array.isArray(events) ? events : [];
    grabioStoreEventsCache = next.slice();
    if (typeof setAppSetting !== 'function') return;
    await setAppSetting(
        GRABIO_EVENT_SETTING_KEYS.storeEvents,
        JSON.stringify(next),
        GRABIO_EVENT_SETTINGS_CATEGORY
    );
}

function normalizeStoreEvent(rawEvent) {
    const normalized = normalizeGrabioEvent(rawEvent);
    if (!normalized) return null;
    return finalizeEventSaleSettings({
        ...normalized,
        includedDrinks: normalizeIncludedDrinks(
            rawEvent?.includedDrinks ?? rawEvent?.settings?.includedDrinks ?? normalized.includedDrinks
        ),
        discountPercent: normalizeDiscountPercent(
            rawEvent?.discountPercent ?? rawEvent?.settings?.discountPercent ?? normalized.discountPercent
        ),
        entryFeeAmount: normalizeMoneyAmount(
            rawEvent?.entryFeeAmount ?? rawEvent?.settings?.entryFeeAmount ?? normalized.entryFeeAmount
        ),
        drinkBenefit: normalizeDrinkBenefit(
            rawEvent?.drinkBenefit ?? rawEvent?.settings?.drinkBenefit ?? normalized.drinkBenefit,
            {
                entryFeeAmount: normalizeMoneyAmount(
                    rawEvent?.entryFeeAmount ?? rawEvent?.settings?.entryFeeAmount ?? normalized.entryFeeAmount
                ),
                openBar: rawEvent?.openBar ?? rawEvent?.settings?.openBar ?? normalized.openBar
            }
        ),
        includedScope: normalizeIncludedScope(
            rawEvent?.includedScope ??
                rawEvent?.settings?.includedScope ??
                normalized.includedScope
        ),
        notes: String(rawEvent?.notes || '').trim()
    });
}

async function repairGrabioStoreEventsAndMenu() {
    const events = await loadStoreEvents();
    const repaired = events.map((event) => normalizeStoreEvent(event)).filter(Boolean);

    let active = repaired.find((event) => event.status === 'active') || null;
    if (!active) {
        // Recover events that were deactivated by a null /pos/active-event pull.
        const recoverable = repaired.find(
            (event) =>
                event.status !== 'ended' &&
                (eventHasEntryTicketProduct(event) || event.saleMode === 'entry_fee')
        );
        if (recoverable) {
            repaired.forEach((event) => {
                if (event.id === recoverable.id || event.eventId === recoverable.eventId) {
                    event.status = 'active';
                } else if (event.status === 'active') {
                    event.status = 'scheduled';
                }
            });
            active = recoverable;
            active.status = 'active';
        }
    }

    await saveStoreEvents(repaired);
    if (active) {
        await cacheGrabioActiveEvent(active);
    } else {
        await syncActiveEventFromStoreEvents();
    }
    await syncLocalEventEntryProductsForStore();
    await reloadPosProductMenu();
    renderGrabioEventSaleToggle();
    return repaired;
}

async function syncActiveEventFromStoreEvents() {
    const events = await loadStoreEvents();
    const active = events.find((event) => event.status === 'active') || null;
    if (active) {
        await cacheGrabioActiveEvent(active);
    } else if (grabioActiveEvent) {
        // Local store no longer has an active event — clear cache.
        await cacheGrabioActiveEvent(null);
    }
    renderGrabioEventSaleToggle();
    return active;
}

async function createStoreEvent(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Event name is required');

    const events = await loadStoreEvents();
    const now = new Date().toISOString();
    const eventKey = `evt-${Date.now()}`;
    const entryFeeAmount = normalizeMoneyAmount(input.entryFeeAmount);
    // Default ON: activate unless the admin explicitly unchecked "Set as active".
    const setActive = input.setActive !== false && input.setActive !== 0 && input.setActive !== '0';
    const event = normalizeStoreEvent(
        finalizeEventSaleSettings({
            id: eventKey,
            eventId: eventKey,
            name,
            eventName: name,
            startAt: input.startAt || now,
            endAt: input.endAt || null,
            status: setActive ? 'active' : 'scheduled',
            includedDrinks: input.includedDrinks,
            discountPercent: input.discountPercent,
            entryFeeAmount,
            drinkBenefit: input.drinkBenefit,
            includedScope: input.includedScope,
            openBar: input.openBar,
            notes: String(input.notes || '').trim(),
            updatedAt: now,
            createdAt: now
        })
    );

    if (setActive) {
        events.forEach((item) => {
            if (item.status === 'active') item.status = 'scheduled';
        });
        await cacheGrabioActiveEvent(event);
    }

    events.unshift(event);
    await saveStoreEvents(events);
    renderGrabioEventSaleToggle();

    let entryProductId = null;
    if (eventHasEntryTicketProduct(event)) {
        entryProductId = await upsertLocalEventEntryProduct(event);
    }

    await pushStoreEventAndMerge(event);
    await syncActiveEventFromStoreEvents();
    // Prefer local Entry product first; catalog pull must not leave us without a ticket.
    await refreshGrabioCatalogAfterEventChange({ skipPull: true });
    if (eventHasEntryTicketProduct(event) && !entryProductId) {
        entryProductId = await upsertLocalEventEntryProduct(
            (await getStoreEventById(eventKey)) || event
        );
        await reloadPosProductMenu();
    }

    // Background catalog refresh — then re-assert local Entry products.
    refreshGrabioCatalogAfterEventChange({ silent: true }).catch((error) => {
        console.warn('[Grabio] Background catalog refresh failed:', error);
    });

    return (await getStoreEventById(eventKey)) || event;
}

async function updateStoreEvent(eventId, input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Event name is required');

    const events = await loadStoreEvents();
    const index = events.findIndex(
        (event) => event.id === eventId || event.eventId === eventId
    );
    if (index === -1) throw new Error('Event not found');

    const existing = events[index];
    const now = new Date().toISOString();
    const wasEnded = existing.status === 'ended';

    const updated = normalizeStoreEvent({
        ...existing,
        id: existing.id || existing.eventId,
        eventId: existing.eventId || existing.id,
        name,
        eventName: name,
        startAt: input.startAt !== undefined ? input.startAt : existing.startAt,
        endAt: input.endAt !== undefined ? input.endAt : existing.endAt,
        includedDrinks:
            input.includedDrinks !== undefined ? input.includedDrinks : existing.includedDrinks,
        discountPercent:
            input.discountPercent !== undefined ? input.discountPercent : existing.discountPercent,
        entryFeeAmount:
            input.entryFeeAmount !== undefined ? input.entryFeeAmount : existing.entryFeeAmount,
        drinkBenefit:
            input.drinkBenefit !== undefined ? input.drinkBenefit : existing.drinkBenefit,
        includedScope:
            input.includedScope !== undefined ? input.includedScope : existing.includedScope,
        openBar: input.openBar !== undefined ? input.openBar : existing.openBar,
        notes: input.notes !== undefined ? String(input.notes || '').trim() : existing.notes,
        status: existing.status,
        updatedAt: now,
        createdAt: existing.createdAt || now
    });

    if (wasEnded) {
        updated.status = 'ended';
    } else if (input.setActive) {
        events.forEach((item, itemIndex) => {
            if (itemIndex !== index && item.status === 'active') {
                item.status = 'scheduled';
                item.updatedAt = now;
            }
        });
        updated.status = 'active';
        await cacheGrabioActiveEvent(updated);
    } else if (existing.status === 'active') {
        updated.status = 'scheduled';
        const cached = getActiveGrabioEvent();
        if (cached && (cached.id === eventId || cached.eventId === eventId)) {
            await cacheGrabioActiveEvent(null);
        }
    }

    events[index] = updated;
    await saveStoreEvents(events);
    renderGrabioEventSaleToggle();

    if (eventHasEntryTicketProduct(updated) && updated.status !== 'ended') {
        await upsertLocalEventEntryProduct(updated);
    } else if (!eventHasEntryTicketProduct(updated) || updated.status === 'ended') {
        await removeLocalEventEntryProduct(updated);
    }

    await pushStoreEventAndMerge(updated);
    await syncActiveEventFromStoreEvents();
    await refreshGrabioCatalogAfterEventChange();
    return (await getStoreEventById(eventId)) || updated;
}

async function getStoreEventById(eventId) {
    const events = await loadStoreEvents();
    return (
        events.find((event) => event.id === eventId || event.eventId === eventId) || null
    );
}

async function activateStoreEvent(eventId) {
    const events = await loadStoreEvents();
    let activeEvent = null;
    events.forEach((event) => {
        if (event.id === eventId || event.eventId === eventId) {
            event.status = 'active';
            event.updatedAt = new Date().toISOString();
            activeEvent = event;
        } else if (event.status === 'active') {
            event.status = 'scheduled';
            event.updatedAt = new Date().toISOString();
        }
    });
    if (!activeEvent) throw new Error('Event not found');
    await saveStoreEvents(events);
    await cacheGrabioActiveEvent(activeEvent);
    renderGrabioEventSaleToggle();
    await pushStoreEventAndMerge(activeEvent);
    await refreshGrabioCatalogAfterEventChange();
    return activeEvent;
}

async function endStoreEvent(eventId) {
    const events = await loadStoreEvents();
    let ended = null;
    events.forEach((event) => {
        if (event.id === eventId || event.eventId === eventId) {
            event.status = 'ended';
            event.updatedAt = new Date().toISOString();
            ended = event;
        }
    });
    if (!ended) throw new Error('Event not found');

    // Update memory + UI first so Close works even if disk save is slow/fails.
    grabioStoreEventsCache = events.slice();
    grabioActiveEvent = null;
    setCurrentSaleEventLinked(false);
    if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(GRABIO_EVENT_EXPIRED_NOTIFY_KEY);
    }
    renderGrabioEventSaleToggle();
    updateGrabioExpiredEventAlert();

    await saveStoreEvents(events);
    await removeLocalEventEntryProduct(ended);
    await cacheGrabioActiveEvent(null);

    if (typeof requestDatabaseSave === 'function') {
        requestDatabaseSave(150);
    } else if (typeof saveDatabase === 'function') {
        saveDatabase().catch((error) => {
            console.warn('[Grabio] Deferred event-close save failed:', error);
        });
    }

    reloadPosProductMenu().catch((error) => {
        console.warn('[Grabio] Menu reload after event close failed:', error);
    });
    pushStoreEventAndMerge(ended).catch((error) => {
        console.warn('[Grabio] Event end sync failed (local close kept):', error);
    });
    return ended;
}

async function deleteStoreEvent(eventId) {
    const events = await loadStoreEvents();
    const removed = events.find((event) => event.id === eventId || event.eventId === eventId);
    const next = events.filter((event) => event.id !== eventId && event.eventId !== eventId);
    if (next.length === events.length) throw new Error('Event not found');
    if (removed) {
        await removeLocalEventEntryProduct(removed);
    }
    await saveStoreEvents(next);
    const cached = getActiveGrabioEvent();
    if (cached && (cached.id === eventId || cached.eventId === eventId)) {
        await cacheGrabioActiveEvent(null);
    }
    renderGrabioEventSaleToggle();
    await reloadPosProductMenu();
}

async function pushStoreEventToGrabio(event) {
    if (
        !event ||
        typeof fetch !== 'function' ||
        typeof getGrabioApiUrl !== 'function' ||
        typeof isGrabioPaired !== 'function' ||
        !isGrabioPaired()
    ) {
        return { success: false, skipped: true };
    }

    const authQuery = getGrabioEventAuthQuery();
    if (!authQuery) return { success: false, skipped: true };

    const response = await fetch(getGrabioApiUrl('/pos/events'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            storeId: authQuery.get('storeId'),
            deviceId: authQuery.get('deviceId'),
            deviceToken: authQuery.get('deviceToken'),
            event
        })
    });

    if (response.status === 404) {
        return { success: false, skipped: true, reason: 'endpoint_unavailable' };
    }

    let data = {};
    try {
        data = await response.json();
    } catch (error) {
        data = {};
    }

    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Event sync failed (HTTP ${response.status})`);
    }

    return { success: true, data };
}

function extractActiveGrabioEvent(data) {
    if (!data || typeof data !== 'object') return null;
    return normalizeGrabioEvent(
        data.activeEvent ||
            data.event ||
            data.currentEvent ||
            data.active ||
            (Array.isArray(data.events) ? data.events.find((event) => event && event.active) : null)
    );
}

async function cacheGrabioActiveEvent(event) {
    grabioActiveEvent = event || null;
    if (typeof setAppSetting !== 'function') return;
    await setAppSetting(
        GRABIO_EVENT_SETTING_KEYS.activeEvent,
        event ? JSON.stringify(event) : '',
        GRABIO_EVENT_SETTINGS_CATEGORY
    );
    await setAppSetting(
        GRABIO_EVENT_SETTING_KEYS.activeEventUpdatedAt,
        event ? String(event.updatedAt || new Date().toISOString()) : '',
        GRABIO_EVENT_SETTINGS_CATEGORY
    );
}

async function loadCachedGrabioActiveEvent() {
    if (typeof getAppSetting !== 'function') return null;
    const cached = normalizeGrabioEvent(
        parseGrabioJson(getAppSetting(GRABIO_EVENT_SETTING_KEYS.activeEvent), null)
    );
    grabioActiveEvent = cached;
    return cached;
}

function loadGrabioSaleEventLinkState() {
    try {
        const raw = sessionStorage.getItem(GRABIO_EVENT_SALE_SESSION_KEY);
        grabioCurrentSaleEventLinked = raw === '1';
        const storedType = sessionStorage.getItem(GRABIO_EVENT_SALE_TYPE_SESSION_KEY) || 'cash';
        if (storedType === 'entry_fee' || storedType === 'entry_ticket') {
            grabioCurrentEventSaleType = 'entry_ticket';
        } else if (storedType === 'drinks_ticket') {
            grabioCurrentEventSaleType = 'drinks_ticket';
        } else {
            grabioCurrentEventSaleType = 'cash';
        }
        grabioLinkedEntryId = sessionStorage.getItem(GRABIO_EVENT_LINKED_ENTRY_SESSION_KEY) || '';
        grabioLinkedTicket = parseGrabioJson(
            sessionStorage.getItem(GRABIO_EVENT_LINKED_TICKET_SESSION_KEY),
            null
        );
    } catch (error) {
        grabioCurrentSaleEventLinked = false;
        grabioCurrentEventSaleType = 'cash';
        grabioLinkedEntryId = '';
        grabioLinkedTicket = null;
    }
}

function saveGrabioLinkedTicketState() {
    try {
        if (grabioLinkedTicket && grabioLinkedTicket.eventTicketId) {
            sessionStorage.setItem(
                GRABIO_EVENT_LINKED_TICKET_SESSION_KEY,
                JSON.stringify(grabioLinkedTicket)
            );
        } else {
            sessionStorage.removeItem(GRABIO_EVENT_LINKED_TICKET_SESSION_KEY);
        }
    } catch (error) {
        // Session storage is only a UX convenience.
    }
}

function saveGrabioSaleEventLinkState() {
    try {
        if (grabioCurrentSaleEventLinked) {
            sessionStorage.setItem(GRABIO_EVENT_SALE_SESSION_KEY, '1');
        } else {
            sessionStorage.removeItem(GRABIO_EVENT_SALE_SESSION_KEY);
        }
        sessionStorage.setItem(GRABIO_EVENT_SALE_TYPE_SESSION_KEY, grabioCurrentEventSaleType || 'cash');
        if (grabioLinkedEntryId) {
            sessionStorage.setItem(GRABIO_EVENT_LINKED_ENTRY_SESSION_KEY, grabioLinkedEntryId);
        } else {
            sessionStorage.removeItem(GRABIO_EVENT_LINKED_ENTRY_SESSION_KEY);
        }
        saveGrabioLinkedTicketState();
    } catch (error) {
        // Session storage is only a UX convenience; sale metadata is persisted on checkout.
    }
}

function getActiveGrabioEvent() {
    return grabioActiveEvent ? { ...grabioActiveEvent } : null;
}

function isCurrentSaleEventLinked() {
    return Boolean(grabioCurrentSaleEventLinked && grabioActiveEvent);
}

function setCurrentSaleEventLinked(linked) {
    grabioCurrentSaleEventLinked = Boolean(linked && grabioActiveEvent);
    saveGrabioSaleEventLinkState();
    renderGrabioEventSaleToggle();
    updateGrabioCheckoutButtons();
    return grabioCurrentSaleEventLinked;
}

function clearGrabioCurrentSaleEventLink() {
    grabioCurrentSaleEventLinked = false;
    grabioCurrentEventSaleType = 'cash';
    grabioLinkedEntryId = '';
    grabioLinkedTicket = null;
    saveGrabioSaleEventLinkState();
    renderGrabioEventSaleToggle();
}

function clearGrabioLinkedTicket() {
    grabioLinkedTicket = null;
    saveGrabioLinkedTicketState();
    renderGrabioEventTicketSummary();
}

function setGrabioLinkedTicket(ticket) {
    grabioLinkedTicket = ticket && ticket.eventTicketId ? { ...ticket } : null;
    saveGrabioLinkedTicketState();
    renderGrabioEventTicketSummary();
}

function normalizeGrabioEventTicket(rawTicket, eventId) {
    if (!rawTicket || typeof rawTicket !== 'object') return null;
    const eventTicketId = String(
        rawTicket.eventTicketId || rawTicket.id || rawTicket.ticketId || ''
    ).trim();
    if (!eventTicketId) return null;

    const includedDrinks = normalizeIncludedDrinks(
        rawTicket.includedDrinks ?? rawTicket.included_drinks
    );
    const drinksUsed = Math.max(0, parseInt(rawTicket.drinksUsed ?? rawTicket.drinks_used, 10) || 0);
    const drinksRemaining =
        rawTicket.drinksRemaining ?? rawTicket.drinks_remaining ?? Math.max(0, includedDrinks - drinksUsed);

    return {
        eventTicketId,
        eventId: String(rawTicket.eventId || eventId || '').trim(),
        ticketNumber: String(rawTicket.ticketNumber || rawTicket.ticket_number || '').trim(),
        guestName: String(rawTicket.guestName || rawTicket.guest_name || rawTicket.customerName || '').trim(),
        paid: rawTicket.paid !== false && rawTicket.isPaid !== false,
        includedDrinks,
        drinksUsed,
        drinksRemaining: Math.max(0, parseInt(drinksRemaining, 10) || 0),
        updatedAt: rawTicket.updatedAt || rawTicket.updated_at || new Date().toISOString()
    };
}

function isGrabioEntryTicketSale() {
    return isCurrentSaleEventLinked() && getGrabioEventSaleType() === 'entry_ticket';
}

function isGrabioDrinksTicketSale() {
    return isCurrentSaleEventLinked() && getGrabioEventSaleType() === 'drinks_ticket';
}

function getGrabioLinkedTicket() {
    return grabioLinkedTicket ? { ...grabioLinkedTicket } : null;
}

function validateGrabioEventSaleBeforeCheckout(options = {}) {
    if (!isCurrentSaleEventLinked()) {
        return { ok: true };
    }

    syncGrabioEventSaleTypeFromCart();
    const saleType = getGrabioEventSaleType();
    const guestName = String(
        options.guestName ??
            document.getElementById('customer-name')?.value ??
            ''
    ).trim();

    // Guest name is collected on the payment screen (second step).
    if (options.requireGuestName !== false && options.stage === 'complete') {
        if (!guestName || /^walk-?in/i.test(guestName)) {
            return {
                ok: false,
                message: 'Guest name is required for event sales.'
            };
        }
    }

    if (saleType === 'entry_ticket') {
        const fee = getActiveEventEntryFeeAmount();
        const hasEntryLine = cartHasGrabioEventEntryProduct();
        if (!hasEntryLine && fee <= 0) {
            return {
                ok: false,
                message: 'Add the Entry product from the menu, or set an entry fee in Admin → Events.'
            };
        }
    }

    if (saleType === 'drinks_ticket' && options.stage === 'complete') {
        if (!grabioLinkedTicket || !grabioLinkedTicket.eventTicketId) {
            return {
                ok: false,
                message: 'Enter ticket # on the payment screen and tap Lookup before redeeming.'
            };
        }
        if (!grabioLinkedTicket.paid) {
            return {
                ok: false,
                message: 'This ticket is not paid yet.'
            };
        }
    }

    return { ok: true };
}

function setGrabioEventSaleType(saleType) {
    const allowed = ['cash', 'entry_ticket', 'drinks_ticket'];
    grabioCurrentEventSaleType = allowed.includes(saleType)
        ? saleType
        : saleType === 'entry_fee'
            ? 'entry_ticket'
            : 'cash';
    if (grabioCurrentEventSaleType === 'entry_ticket') {
        grabioLinkedEntryId = '';
        clearGrabioLinkedTicket();
    } else if (grabioCurrentEventSaleType === 'drinks_ticket') {
        grabioLinkedEntryId = '';
    } else {
        clearGrabioLinkedTicket();
    }
    saveGrabioSaleEventLinkState();
    renderGrabioEventSaleToggle();
    updateGrabioCheckoutButtons();
}

function setGrabioLinkedEntryId(entryId) {
    grabioLinkedEntryId = String(entryId || '').trim();
    saveGrabioSaleEventLinkState();
    renderGrabioEventEntryLinkSummary();
}

async function resolveLinkedEventEntry() {
    if (!grabioLinkedEntryId) return null;
    const entries = await getActiveEventEntries();
    return entries.find((entry) => entry.entryId === grabioLinkedEntryId) || null;
}

function buildGrabioEventSaleMetadata(saleData) {
    if (!isCurrentSaleEventLinked()) return null;
    const event = getActiveGrabioEvent();
    if (!event) return null;

    const customerInfo =
        saleData && saleData.customerInfo && typeof saleData.customerInfo === 'object'
            ? saleData.customerInfo
            : {};
    const customerName = String(customerInfo.name || '').trim();
    const customerPhone = String(customerInfo.phone || '').trim();
    const includedDrinks = getActiveEventIncludedDrinks();
    const saleType = getGrabioEventSaleType();
    const isEntryTicket = saleType === 'entry_ticket';
    const isDrinksTicket = saleType === 'drinks_ticket';
    const eventEntryId = isEntryTicket
        ? buildEventEntryId(saleData && saleData.receiptNumber, event.eventId || event.id)
        : null;

    const metadata = {
        _grabioEventSale: 1,
        isEventSale: true,
        eventId: event.eventId || event.id,
        eventName: event.eventName || event.name,
        eventSaleType: isEntryTicket
            ? 'entry_fee'
            : isDrinksTicket
                ? 'linked_cash'
                : grabioLinkedEntryId
                    ? 'linked_cash'
                    : 'cash',
        eventSnapshot: {
            eventId: event.eventId || event.id,
            eventName: event.eventName || event.name,
            status: event.status,
            saleMode: event.saleMode || 'mark_only',
            includedDrinks,
            discountPercent: getActiveEventDiscountPercent(),
            entryFeeAmount: getActiveEventEntryFeeAmount(),
            startAt: event.startAt || null,
            endAt: event.endAt || null,
            updatedAt: event.updatedAt || null
        }
    };

    if (isEntryTicket) {
        metadata.isEventEntryFee = true;
        metadata.eventEntryId = eventEntryId;
        metadata.includedDrinks = includedDrinks;
        metadata.entryCustomerName = customerName;
        metadata.entryCustomerPhone = customerPhone || null;
    } else if (isDrinksTicket && grabioLinkedTicket) {
        metadata.eventTicketId = grabioLinkedTicket.eventTicketId;
        metadata.ticketNumber = grabioLinkedTicket.ticketNumber || null;
        metadata.linkedEntryCustomerName = grabioLinkedTicket.guestName || null;
        metadata.linkedDrinkQuantity = countSaleDrinkQuantity(saleData && saleData.items);
    }

    return metadata;
}

async function applyGrabioEventSaleMetadataAsync(saleData) {
    if (!saleData || typeof saleData !== 'object') return saleData;
    let eventMetadata = buildGrabioEventSaleMetadata(saleData);
    if (!eventMetadata) {
        eventMetadata = buildGrabioEntryProductSaleMetadata(saleData);
    }
    if (!eventMetadata) return saleData;

    const existingNotes =
        typeof saleData.notes === 'string'
            ? parseGrabioJson(saleData.notes, {})
            : saleData.notes && typeof saleData.notes === 'object'
                ? saleData.notes
                : {};

    saleData.isEventSale = true;
    saleData.eventId = eventMetadata.eventId;
    saleData.eventName = eventMetadata.eventName;
    saleData.eventSnapshot = eventMetadata.eventSnapshot;
    saleData.eventSaleType = eventMetadata.eventSaleType;

    if (eventMetadata.isEventEntryFee) {
        saleData.isEventEntryFee = true;
        saleData.eventEntryId = eventMetadata.eventEntryId;
        saleData.includedDrinks = eventMetadata.includedDrinks;
        saleData.entryCustomerName = eventMetadata.entryCustomerName;
        saleData.entryCustomerPhone = eventMetadata.entryCustomerPhone;
    } else if (eventMetadata.eventTicketId) {
        saleData.eventTicketId = eventMetadata.eventTicketId;
        saleData.ticketNumber = eventMetadata.ticketNumber || null;
        saleData.linkedEntryCustomerName = eventMetadata.linkedEntryCustomerName || null;
        saleData.linkedDrinkQuantity = eventMetadata.linkedDrinkQuantity || 0;
        eventMetadata.linkedEventEntryId = eventMetadata.eventTicketId;
    } else if (grabioLinkedEntryId) {
        const linkedEntry = await resolveLinkedEventEntry();
        if (linkedEntry) {
            saleData.linkedEventEntryId = linkedEntry.entryId;
            saleData.linkedEntryCustomerName = linkedEntry.customerName;
            saleData.linkedEntryCustomerPhone = linkedEntry.customerPhone || null;
            saleData.linkedEntryIncludedDrinks = linkedEntry.includedDrinks;
            saleData.linkedEntryDrinksUsedBefore = linkedEntry.drinksUsed || 0;
            eventMetadata.linkedEventEntryId = linkedEntry.entryId;
            eventMetadata.linkedEntryCustomerName = linkedEntry.customerName;
            eventMetadata.linkedEntryCustomerPhone = linkedEntry.customerPhone || null;
            eventMetadata.linkedDrinkQuantity = countSaleDrinkQuantity(saleData.items);
        }
    }

    saleData.notes = JSON.stringify({
        ...existingNotes,
        _grabioEventSale: 1,
        grabioEvent: eventMetadata
    });

    return saleData;
}

function applyGrabioEventSaleMetadata(saleData) {
    return applyGrabioEventSaleMetadataAsync(saleData);
}

async function finalizeGrabioEventSale(saleData, saleId) {
    if (!saleData || !saleData.isEventSale) return;

    const event = getActiveGrabioEvent();
    if (!event) return;
    const eventId = event.eventId || event.id;

    if (saleData.isEventEntryFee && saleData.eventEntryId) {
        const entries = await loadEventEntriesRegistry(eventId);
        const customerName =
            String(saleData.entryCustomerName || saleData.customerInfo?.name || '').trim() ||
            'Walk-in Customer';
        entries.push({
            entryId: saleData.eventEntryId,
            eventTicketId: saleData.eventTicketId || null,
            saleId: saleId,
            receiptNumber: saleData.receiptNumber || null,
            customerName,
            customerPhone: saleData.entryCustomerPhone || saleData.customerInfo?.phone || null,
            includedDrinks: normalizeIncludedDrinks(saleData.includedDrinks),
            drinksUsed: 0,
            paid: true,
            createdAt: saleData.timestamp || new Date().toISOString()
        });
        await saveEventEntriesRegistry(eventId, entries);
        renderGrabioEventEntryLinkOptions();
        return;
    }

    if (saleData.eventTicketId) {
        const drinkQty = countSaleDrinkQuantity(saleData.items);
        if (drinkQty > 0 && grabioLinkedTicket && grabioLinkedTicket.eventTicketId === saleData.eventTicketId) {
            grabioLinkedTicket.drinksUsed = (grabioLinkedTicket.drinksUsed || 0) + drinkQty;
            grabioLinkedTicket.drinksRemaining = Math.max(
                0,
                normalizeIncludedDrinks(grabioLinkedTicket.includedDrinks) - grabioLinkedTicket.drinksUsed
            );
            saveGrabioLinkedTicketState();
            renderGrabioEventTicketSummary();
        }
    }

    if (saleData.linkedEventEntryId && !saleData.eventTicketId) {
        const drinkQty = countSaleDrinkQuantity(saleData.items);
        if (drinkQty <= 0) return;
        const entries = await loadEventEntriesRegistry(eventId);
        const index = entries.findIndex((entry) => entry.entryId === saleData.linkedEventEntryId);
        if (index === -1) return;
        entries[index].drinksUsed = (entries[index].drinksUsed || 0) + drinkQty;
        entries[index].lastLinkedSaleId = saleId;
        entries[index].lastLinkedAt = saleData.timestamp || new Date().toISOString();
        await saveEventEntriesRegistry(eventId, entries);
        renderGrabioEventEntryLinkOptions();
    }
}

function getGrabioAdjustedCartTotals() {
    const base = typeof getCartTotals === 'function' ? getCartTotals() : null;
    if (!base) {
        return { subtotal: 0, tax: 0, total: 0, discount: 0, discountPercent: 0, taxEnabled: true };
    }
    if (!isCurrentSaleEventLinked()) return base;

    let subtotal = base.subtotal;
    let discount = base.discount || 0;
    let eventDiscount = 0;
    let eventDiscountPercent = 0;
    const saleType = getGrabioEventSaleType();

    if (saleType === 'entry_ticket') {
        subtotal += getActiveEventEntryFeeAmount();
    }

    // Discount can stack with entry — applies to sellable cart lines (not free drink redemptions).
    if (saleType !== 'drinks_ticket') {
        eventDiscountPercent = getActiveEventDiscountPercent();
        if (eventDiscountPercent > 0) {
            const entryFeeAdded = saleType === 'entry_ticket' ? getActiveEventEntryFeeAmount() : 0;
            const discountableSubtotal = Math.max(0, subtotal - entryFeeAdded);
            eventDiscount = discountableSubtotal * (eventDiscountPercent / 100);
            discount += eventDiscount;
        }
    }

    const afterDiscount = Math.max(0, subtotal - discount);
    const taxRate = typeof TAX_RATE === 'number' ? TAX_RATE : 0.11;
    const tax = base.taxEnabled ? afterDiscount * taxRate : 0;
    const total = afterDiscount + tax;

    return {
        ...base,
        subtotal,
        discount,
        eventDiscount,
        eventDiscountPercent,
        discountPercent: base.discountPercent + eventDiscountPercent,
        tax,
        total
    };
}

function prepareGrabioEventSaleItems(items) {
    const list = Array.isArray(items) ? items.map((item) => ({ ...item })) : [];
    if (!isGrabioEntryTicketSale()) return list;

    const event = getActiveGrabioEvent();
    const fee = getActiveEventEntryFeeAmount();
    if (fee <= 0 || list.some((item) => item._eventEntryLine)) return list;

    list.push({
        id: 'grabio-event-entry-ticket',
        name: `Event ticket — ${event?.eventName || event?.name || 'Event'}`,
        price: fee,
        quantity: 1,
        total: fee,
        _eventEntryLine: true
    });
    return list;
}

function updateGrabioCheckoutButtons() {
    if (typeof cart === 'undefined' || !Array.isArray(cart) || cart.length > 0) return;
    const checkoutBtn = document.getElementById('checkout-btn');
    if (!checkoutBtn) return;
    checkoutBtn.disabled = !isGrabioEntryTicketSale() || getActiveEventEntryFeeAmount() <= 0;
}

function renderGrabioEventTicketSummary() {
    const summary = document.getElementById('grabio-event-ticket-summary');
    if (!summary) return;

    if (!grabioLinkedTicket) {
        summary.textContent = '';
        summary.className = 'grabio-event-ticket-summary';
        return;
    }

    const remaining = Math.max(0, grabioLinkedTicket.drinksRemaining ?? 0);
    const included = normalizeIncludedDrinks(grabioLinkedTicket.includedDrinks);
    const paidLabel = grabioLinkedTicket.paid ? 'Paid' : 'Unpaid';
    const openBar = getActiveEventDrinkBenefit() === 'open_bar' || included >= 999;
    summary.className = `grabio-event-ticket-summary ${grabioLinkedTicket.paid ? 'is-paid' : 'is-unpaid'}`;
    summary.textContent = openBar
        ? `${grabioLinkedTicket.guestName || 'Guest'} · #${grabioLinkedTicket.ticketNumber || grabioLinkedTicket.eventTicketId.slice(-6)} · ${paidLabel} · Open bar`
        : `${grabioLinkedTicket.guestName || 'Guest'} · #${grabioLinkedTicket.ticketNumber || grabioLinkedTicket.eventTicketId.slice(-6)} · ${paidLabel} · ${remaining}/${included} left`;
}

function isGrabioEventPastEnd(event) {
    if (!event || typeof event !== 'object') return false;
    const status = String(event.status || '').trim().toLowerCase();
    if (status === 'ended' || status === 'cancelled' || status === 'canceled') return false;
    const endRaw = event.endAt || event.end_at || event.endsAt || null;
    if (!endRaw) return false;
    const endMs = new Date(endRaw).getTime();
    if (!Number.isFinite(endMs)) return false;
    return Date.now() > endMs;
}

function getGrabioExpiredActiveEvent() {
    const active = getActiveGrabioEvent();
    if (active && isGrabioEventPastEnd(active)) return active;

    const cached = Array.isArray(grabioStoreEventsCache) ? grabioStoreEventsCache : [];
    return (
        cached.find((event) => {
            if (!event) return false;
            const status = String(event.status || '').trim().toLowerCase();
            if (status !== 'active' && status !== 'scheduled') return false;
            return isGrabioEventPastEnd(event);
        }) || null
    );
}

function updateGrabioExpiredEventMenuBadge(show) {
    const adminBadge = document.getElementById('grabio-event-expired-menu-badge');
    if (adminBadge) {
        adminBadge.classList.toggle('d-none', !show);
        adminBadge.textContent = show ? '!' : '';
    }

    const menuBadge = document.getElementById('menu-total-badge');
    if (!menuBadge) return;

    const unpaidBadge = document.getElementById('unpaid-orders-badge');
    const billsBadge = document.getElementById('bills-badge');
    const debtBadge = document.getElementById('purchases-debt-badge');
    let totalCount = show ? 1 : 0;
    [unpaidBadge, billsBadge, debtBadge].forEach((badge) => {
        if (!badge || !badge.textContent) return;
        const count = parseInt(badge.textContent, 10);
        if (!Number.isNaN(count)) totalCount += count;
    });

    if (totalCount > 0) {
        menuBadge.textContent = String(totalCount);
        menuBadge.classList.remove('d-none');
        menuBadge.style.display = 'inline';
    } else {
        menuBadge.classList.add('d-none');
        menuBadge.style.display = 'none';
    }
}

function notifyGrabioExpiredEventOnce(event) {
    if (!event) return;
    const eventId = String(event.id || event.eventId || '').trim();
    if (!eventId || typeof sessionStorage === 'undefined') return;

    const already = String(sessionStorage.getItem(GRABIO_EVENT_EXPIRED_NOTIFY_KEY) || '').trim();
    if (already === eventId) return;

    sessionStorage.setItem(GRABIO_EVENT_EXPIRED_NOTIFY_KEY, eventId);
    const name = event.eventName || event.name || 'Event';
    if (typeof showNotification === 'function') {
        showNotification(`${name}: event time passed — close this event`, 'error');
    }
}

async function closeGrabioExpiredEventFromAlert() {
    const expired = getGrabioExpiredActiveEvent();
    if (!expired) {
        updateGrabioExpiredEventAlert();
        return;
    }
    const eventId = expired.id || expired.eventId;
    const name = expired.eventName || expired.name || 'Event';
    const closeBtn = document.getElementById('grabio-event-close-expired-btn');
    if (closeBtn?.disabled) return;
    if (closeBtn) closeBtn.disabled = true;
    try {
        await endStoreEvent(eventId);
        if (typeof showNotification === 'function') {
            showNotification(`Event "${name}" closed`, 'success');
        }
    } catch (error) {
        if (typeof showNotification === 'function') {
            showNotification(error.message || 'Failed to close event', 'error');
        }
    } finally {
        if (closeBtn) closeBtn.disabled = false;
        updateGrabioExpiredEventAlert();
    }
}

function updateGrabioExpiredEventAlert() {
    const expired = getGrabioExpiredActiveEvent();
    const alertEl = document.getElementById('grabio-event-expired-alert');
    const textEl = document.getElementById('grabio-event-expired-alert-text');
    const show = Boolean(expired);

    if (alertEl) {
        alertEl.classList.toggle('d-none', !show);
    }
    if (textEl && show) {
        const name = expired.eventName || expired.name || 'Event';
        textEl.textContent = `${name}: time passed — close this event`;
    }

    updateGrabioExpiredEventMenuBadge(show);
    if (show) {
        notifyGrabioExpiredEventOnce(expired);
    } else if (typeof sessionStorage !== 'undefined') {
        const active = getActiveGrabioEvent();
        const activeId = String(active?.id || active?.eventId || '').trim();
        const notified = String(sessionStorage.getItem(GRABIO_EVENT_EXPIRED_NOTIFY_KEY) || '').trim();
        if (notified && activeId && notified !== activeId) {
            sessionStorage.removeItem(GRABIO_EVENT_EXPIRED_NOTIFY_KEY);
        }
        if (!active) {
            sessionStorage.removeItem(GRABIO_EVENT_EXPIRED_NOTIFY_KEY);
        }
    }
}

function startGrabioExpiredEventWatch() {
    if (grabioExpiredEventWatchTimer || typeof setInterval !== 'function') return;
    grabioExpiredEventWatchTimer = setInterval(() => {
        updateGrabioExpiredEventAlert();
    }, 30000);
}

function createGrabioEventToggleMarkup() {
    return `
        <div id="grabio-event-sale-panel" class="grabio-event-sale-panel disabled" style="background:transparent!important;border:1px solid var(--grabio-border,#dcefe9);box-shadow:none;">
            <div class="grabio-event-sale-row">
                <div class="grabio-event-sale-copy">
                    <span class="grabio-event-sale-label">Grabio event</span>
                    <span id="grabio-event-sale-name" class="grabio-event-sale-name">No active event</span>
                    <span id="grabio-event-package-summary" class="grabio-event-package-line"></span>
                </div>
                <select id="grabio-event-sale-toggle" class="grabio-event-sale-toggle" disabled aria-label="Use Grabio event for this sale">
                    <option value="off">● OFF</option>
                    <option value="on">● ON</option>
                </select>
            </div>
            <div id="grabio-event-expired-alert" class="grabio-event-expired-alert d-none" role="alert">
                <span id="grabio-event-expired-alert-text">Event time passed — close this event</span>
                <button type="button" id="grabio-event-close-expired-btn" class="grabio-event-close-expired-btn">Close event</button>
            </div>
        </div>
    `;
}

function syncGrabioEventSaleTypeFromCart() {
    if (cartHasGrabioEventEntryProduct()) {
        grabioCurrentEventSaleType = 'entry_ticket';
        return;
    }
    if (grabioLinkedTicket && grabioLinkedTicket.eventTicketId) {
        grabioCurrentEventSaleType = 'drinks_ticket';
        return;
    }
    if (grabioCurrentEventSaleType === 'entry_ticket' || grabioCurrentEventSaleType === 'drinks_ticket') {
        grabioCurrentEventSaleType = 'cash';
    }
}

function bindGrabioEventUiHandlers() {
    if (grabioEventUiBound || typeof document === 'undefined') return;
    grabioEventUiBound = true;

    const toggle = document.getElementById('grabio-event-sale-toggle');
    toggle?.addEventListener('change', () => {
        setCurrentSaleEventLinked(toggle.value === 'on');
    });

    const closeBtn = document.getElementById('grabio-event-close-expired-btn');
    closeBtn?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        closeGrabioExpiredEventFromAlert();
    });
}

function bindGrabioPaymentEventUiHandlers() {
    if (typeof document === 'undefined') return;
    if (document.body?.dataset?.grabioPaymentUiBound === '1') return;
    if (document.body) document.body.dataset.grabioPaymentUiBound = '1';

    document.getElementById('grabio-payment-ticket-lookup')?.addEventListener('click', () => {
        const ticketNumber = document.getElementById('grabio-payment-ticket-number')?.value || '';
        const guestName = document.getElementById('customer-name')?.value || '';
        lookupGrabioEventTicket({ ticketNumber, guestName })
            .then(() => {
                renderGrabioPaymentEventFields();
                if (typeof showNotification === 'function' && grabioLinkedTicket) {
                    showNotification('Ticket linked — included items can be redeemed', 'success');
                }
            })
            .catch((error) => {
                if (typeof showNotification === 'function') {
                    showNotification(error.message || 'Ticket lookup failed', 'error');
                }
            });
    });

    document.getElementById('grabio-payment-ticket-number')?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            document.getElementById('grabio-payment-ticket-lookup')?.click();
        }
    });
}

function renderGrabioPaymentEventFields() {
    bindGrabioPaymentEventUiHandlers();
    syncGrabioEventSaleTypeFromCart();

    const box = document.getElementById('grabio-payment-event-box');
    const nameEl = document.getElementById('grabio-payment-event-name');
    const hintEl = document.getElementById('grabio-payment-event-hint');
    const ticketBlock = document.getElementById('grabio-payment-ticket-block');
    const summaryEl = document.getElementById('grabio-payment-ticket-summary');
    const nameLabel = document.getElementById('customer-name-label');
    const nameInput = document.getElementById('customer-name');
    const linked = isCurrentSaleEventLinked();
    const event = getActiveGrabioEvent();
    const showTicket =
        linked &&
        (getActiveEventDrinkBenefit() === 'included' || getActiveEventDrinkBenefit() === 'open_bar');

    if (box) box.classList.toggle('d-none', !linked);
    if (nameEl) {
        nameEl.textContent = event ? event.eventName || event.name : '—';
    }
    if (hintEl) {
        if (cartHasGrabioEventEntryProduct()) {
            hintEl.textContent = 'Entry sale — guest name is required (printed on the ticket).';
        } else if (grabioLinkedTicket) {
            hintEl.textContent = 'Ticket linked — confirm guest name, then complete the sale.';
        } else {
            hintEl.textContent = 'This sale is tagged to the event — guest name is required.';
        }
    }
    if (ticketBlock) ticketBlock.classList.toggle('d-none', !showTicket);
    if (nameLabel) {
        nameLabel.textContent = linked ? 'Guest name *' : 'Name:';
    }
    if (nameInput) {
        nameInput.placeholder = linked ? 'Guest name (required)' : 'Walk-in or customer name';
        nameInput.required = linked;
        if (grabioLinkedTicket?.guestName && !nameInput.value.trim()) {
            nameInput.value = grabioLinkedTicket.guestName;
        }
    }
    if (summaryEl) {
        if (!grabioLinkedTicket) {
            summaryEl.textContent = '';
            summaryEl.className = 'grabio-event-ticket-summary';
        } else {
            const remaining = Math.max(0, grabioLinkedTicket.drinksRemaining ?? 0);
            const included = normalizeIncludedDrinks(grabioLinkedTicket.includedDrinks);
            const openBar = getActiveEventDrinkBenefit() === 'open_bar' || included >= 999;
            summaryEl.className = `grabio-event-ticket-summary ${
                grabioLinkedTicket.paid ? 'is-paid' : 'is-unpaid'
            }`;
            summaryEl.textContent = openBar
                ? `${grabioLinkedTicket.guestName || 'Guest'} · #${
                      grabioLinkedTicket.ticketNumber || grabioLinkedTicket.eventTicketId.slice(-6)
                  } · Open bar`
                : `${grabioLinkedTicket.guestName || 'Guest'} · #${
                      grabioLinkedTicket.ticketNumber || grabioLinkedTicket.eventTicketId.slice(-6)
                  } · ${remaining}/${included} left`;
        }
    }
}

function ensureGrabioEventSaleToggle() {
    if (typeof document === 'undefined') return null;
    let panel = document.getElementById('grabio-event-sale-panel');
    if (!panel) {
        const cartTotals = document.querySelector('.cart-totals');
        if (!cartTotals) return null;
        cartTotals.insertAdjacentHTML('afterend', createGrabioEventToggleMarkup());
        panel = document.getElementById('grabio-event-sale-panel');
        grabioEventUiBound = false;
    }
    bindGrabioEventUiHandlers();
    return panel;
}

async function renderGrabioEventEntryLinkOptions() {
    const select = document.getElementById('grabio-event-entry-link');
    if (!select) return;

    const previous = grabioLinkedEntryId;
    const entries = await getActiveEventEntries();
    select.innerHTML = '<option value="">No link</option>';
    entries.forEach((entry) => {
        const used = entry.drinksUsed || 0;
        const included = normalizeIncludedDrinks(entry.includedDrinks);
        const remaining = Math.max(0, included - used);
        const option = document.createElement('option');
        option.value = entry.entryId;
        option.textContent = `${entry.customerName} (${remaining}/${included} drinks left)`;
        select.appendChild(option);
    });

    if (previous && entries.some((entry) => entry.entryId === previous)) {
        select.value = previous;
        grabioLinkedEntryId = previous;
    } else {
        select.value = '';
        grabioLinkedEntryId = '';
    }
    renderGrabioEventEntryLinkSummary();
}

function renderGrabioEventEntryLinkSummary() {
    const summary = document.getElementById('grabio-event-entry-link-summary');
    if (!summary) return;
    if (!grabioLinkedEntryId) {
        summary.textContent = '';
        return;
    }
    const select = document.getElementById('grabio-event-entry-link');
    const label =
        select && select.selectedIndex >= 0 ? select.options[select.selectedIndex].textContent : '';
    summary.textContent = label ? `Linked drinks will count against ${label}.` : '';
}

function renderGrabioEventSaleToggle() {
    const panel = ensureGrabioEventSaleToggle();
    if (!panel) return;

    syncGrabioEventSaleTypeFromCart();

    const event = getActiveGrabioEvent();
    const nameEl = document.getElementById('grabio-event-sale-name');
    const packageEl = document.getElementById('grabio-event-package-summary');
    const toggle = document.getElementById('grabio-event-sale-toggle');
    const hasActiveEvent = Boolean(event);

    if (!hasActiveEvent) {
        grabioCurrentSaleEventLinked = false;
        grabioCurrentEventSaleType = 'cash';
        grabioLinkedEntryId = '';
        clearGrabioLinkedTicket();
        saveGrabioSaleEventLinkState();
    }

    panel.classList.toggle('disabled', !hasActiveEvent);
    panel.classList.toggle('active', hasActiveEvent && grabioCurrentSaleEventLinked);
    panel.style.setProperty('background', 'transparent', 'important');
    panel.style.setProperty('background-color', 'transparent', 'important');
    panel.style.setProperty('background-image', 'none', 'important');
    panel.style.setProperty('box-shadow', 'none', 'important');

    if (nameEl) {
        nameEl.textContent = hasActiveEvent ? event.eventName || event.name : 'No active event';
    }
    if (packageEl) {
        packageEl.textContent =
            hasActiveEvent && typeof formatGrabioEventPackageSummary === 'function'
                ? formatGrabioEventPackageSummary(event)
                : '';
    }
    if (toggle) {
        toggle.disabled = !hasActiveEvent;
        toggle.value = hasActiveEvent && grabioCurrentSaleEventLinked ? 'on' : 'off';
        toggle.setAttribute(
            'aria-pressed',
            hasActiveEvent && grabioCurrentSaleEventLinked ? 'true' : 'false'
        );
        toggle.dataset.state = hasActiveEvent && grabioCurrentSaleEventLinked ? 'on' : 'off';
        toggle.title = hasActiveEvent
            ? 'ON = menu sales go to this event. Guest name is asked on payment.'
            : 'No active Grabio event';
    }

    updateGrabioCheckoutButtons();
    updateGrabioExpiredEventAlert();
}

async function getGrabioEventsSyncCursor() {
    if (typeof getAppSetting !== 'function') return '';
    return String(getAppSetting(GRABIO_EVENT_SETTING_KEYS.eventsSyncCursor) || '').trim();
}

async function setGrabioEventsSyncCursor(cursor) {
    if (!cursor || typeof setAppSetting !== 'function') return;
    await setAppSetting(
        GRABIO_EVENT_SETTING_KEYS.eventsSyncCursor,
        String(cursor),
        GRABIO_EVENT_SETTINGS_CATEGORY
    );
}

async function mergeStoreEventsFromApi(events) {
    if (!Array.isArray(events) || events.length === 0) return;
    const existing = await loadStoreEvents();
    const byId = new Map(existing.map((event) => [event.id || event.eventId, event]));
    events.forEach((rawEvent) => {
        const normalized = normalizeStoreEvent(rawEvent);
        if (!normalized) return;
        const id = normalized.id || normalized.eventId;
        byId.set(id, { ...byId.get(id), ...normalized });
    });
    const merged = Array.from(byId.values()).sort(
        (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    );
    await saveStoreEvents(merged);
    await syncActiveEventFromStoreEvents();
    await syncLocalEventEntryProductsForStore();
    await reloadPosProductMenu();
}

async function fetchGrabioEventsSince(options = {}) {
    if (
        typeof fetch !== 'function' ||
        typeof getGrabioApiUrl !== 'function' ||
        typeof isGrabioPaired !== 'function' ||
        !isGrabioPaired() ||
        isGrabioEventEndpointCoolingDown('events-list')
    ) {
        return { success: false, skipped: true };
    }

    const since = options.since || (await getGrabioEventsSyncCursor());
    const query = getGrabioEventAuthQuery(since ? { since } : {});
    if (!query) return { success: false, skipped: true };

    const response = await fetch(`${getGrabioApiUrl('/pos/events')}?${query.toString()}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
    });

    if (response.status === 404) {
        markGrabioEventEndpointUnavailable('events-list');
        return { success: false, skipped: true, reason: 'endpoint_unavailable' };
    }

    let data = {};
    try {
        data = await response.json();
    } catch (error) {
        data = {};
    }

    if (response.status === 401) {
        if (typeof stopGrabioHeartbeat === 'function') stopGrabioHeartbeat();
        if (typeof openGrabioPairingModal === 'function') openGrabioPairingModal();
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }

    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Events pull failed (HTTP ${response.status})`);
    }

    const events = Array.isArray(data.events) ? data.events : [];
    if (events.length > 0) {
        await mergeStoreEventsFromApi(events);
    }
    const nextCursor = data.nextCursor || data.cursor || since;
    if (nextCursor) {
        await setGrabioEventsSyncCursor(nextCursor);
    }
    renderGrabioEventSaleToggle();
    return { success: true, events, nextCursor };
}

async function fetchEventTicketFromGrabio({ eventId, ticketNumber, guestName }) {
    if (
        typeof fetch !== 'function' ||
        typeof getGrabioApiUrl !== 'function' ||
        typeof isGrabioPaired !== 'function' ||
        !isGrabioPaired()
    ) {
        return { success: false, skipped: true, reason: 'not_paired' };
    }

    const event = getActiveGrabioEvent();
    const resolvedEventId = String(eventId || event?.eventId || event?.id || '').trim();
    const number = String(ticketNumber || '').trim();
    const name = String(guestName || '').trim();
    if (!resolvedEventId || (!number && !name)) {
        return { success: false, error: 'Enter ticket number or guest name.' };
    }

    if (isGrabioEventEndpointCoolingDown('event-tickets')) {
        return { success: false, skipped: true, reason: 'endpoint_unavailable' };
    }

    const query = getGrabioEventAuthQuery({
        eventId: resolvedEventId,
        ...(number ? { ticketNumber: number } : {}),
        ...(name ? { guestName: name } : {})
    });
    if (!query) return { success: false, skipped: true };

    const response = await fetch(`${getGrabioApiUrl('/pos/event-tickets')}?${query.toString()}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
    });

    if (response.status === 404) {
        markGrabioEventEndpointUnavailable('event-tickets');
        return { success: false, skipped: true, reason: 'endpoint_unavailable' };
    }

    let data = {};
    try {
        data = await response.json();
    } catch (error) {
        data = {};
    }

    if (response.status === 401) {
        if (typeof stopGrabioHeartbeat === 'function') stopGrabioHeartbeat();
        if (typeof openGrabioPairingModal === 'function') openGrabioPairingModal();
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }

    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Ticket lookup failed (HTTP ${response.status})`);
    }

    const ticket = normalizeGrabioEventTicket(data.ticket || data.eventTicket, resolvedEventId);
    if (!ticket) {
        throw new Error('Ticket not found.');
    }
    return { success: true, ticket };
}

async function lookupGrabioEventTicket({ ticketNumber, guestName }) {
    const apiResult = await fetchEventTicketFromGrabio({ ticketNumber, guestName });
    if (apiResult.success && apiResult.ticket) {
        if (!apiResult.ticket.paid) {
            clearGrabioLinkedTicket();
            throw new Error('Ticket found but not paid. Mark it paid in Grabio admin first.');
        }
        setGrabioLinkedTicket(apiResult.ticket);
        if (typeof showNotification === 'function') {
            showNotification(`Linked ticket for ${apiResult.ticket.guestName || 'guest'}`, 'success');
        }
        return apiResult.ticket;
    }

    if (apiResult.skipped && apiResult.reason === 'endpoint_unavailable') {
        throw new Error('Ticket lookup API not available yet. Use Grabio admin to mark tickets paid.');
    }

    if (apiResult.skipped) {
        throw new Error('Pair this POS with Grabio to look up tickets online.');
    }

    throw new Error(apiResult.error || 'Ticket lookup failed.');
}

async function fetchGrabioActiveEvent() {
    if (
        typeof fetch !== 'function' ||
        typeof getGrabioApiUrl !== 'function' ||
        typeof isGrabioPaired !== 'function' ||
        !isGrabioPaired() ||
        isGrabioEventEndpointCoolingDown('active-event')
    ) {
        return { success: false, skipped: true };
    }

    const query = getGrabioEventAuthQuery();
    if (!query) return { success: false, skipped: true };

    const response = await fetch(`${getGrabioApiUrl('/pos/active-event')}?${query.toString()}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
    });

    if (response.status === 404) {
        markGrabioEventEndpointUnavailable('active-event');
        return { success: false, skipped: true, reason: 'endpoint_unavailable' };
    }

    let data = {};
    try {
        data = await response.json();
    } catch (error) {
        data = {};
    }

    if (response.status === 401) {
        if (typeof stopGrabioHeartbeat === 'function') stopGrabioHeartbeat();
        if (typeof openGrabioPairingModal === 'function') openGrabioPairingModal();
        throw new Error('Grabio session expired. Re-pair this POS device.');
    }

    if (!response.ok || data.success === false) {
        throw new Error(data.message || data.error || `Active event pull failed (HTTP ${response.status})`);
    }

    const event = extractActiveGrabioEvent(data);
    if (event) {
        await cacheGrabioActiveEvent(event);
        // Keep local store list aligned with server active event.
        try {
            const events = await loadStoreEvents();
            const index = events.findIndex(
                (item) =>
                    item.id === event.id ||
                    item.eventId === event.eventId ||
                    item.id === event.eventId ||
                    item.eventId === event.id
            );
            if (index === -1) {
                events.unshift({ ...event, status: 'active' });
            } else {
                events.forEach((item, itemIndex) => {
                    if (itemIndex === index) {
                        events[itemIndex] = normalizeStoreEvent({
                            ...item,
                            ...event,
                            status: 'active'
                        });
                    } else if (item.status === 'active') {
                        item.status = 'scheduled';
                    }
                });
            }
            await saveStoreEvents(events);
            if (eventHasEntryTicketProduct(event)) {
                await upsertLocalEventEntryProduct(
                    events.find(
                        (item) =>
                            item.id === event.id ||
                            item.eventId === event.eventId ||
                            item.id === event.eventId ||
                            item.eventId === event.id
                    ) || event
                );
                await reloadPosProductMenu();
            }
        } catch (error) {
            console.warn('[Grabio] Failed to merge active event into store list:', error);
        }
    } else {
        // Do NOT wipe a locally-created active event when Grabio has none yet.
        const localActive = await syncActiveEventFromStoreEvents();
        renderGrabioEventSaleToggle();
        return { success: true, activeEvent: localActive, source: 'local' };
    }
    renderGrabioEventSaleToggle();
    return { success: true, activeEvent: event, source: 'server' };
}

async function refreshGrabioEventState(options = {}) {
    if (grabioActiveEventPollInFlight) {
        return { success: false, skipped: true, reason: 'in_flight' };
    }
    grabioActiveEventPollInFlight = true;
    try {
        if (!grabioActiveEvent) {
            await loadCachedGrabioActiveEvent();
            renderGrabioEventSaleToggle();
        }
        return await fetchGrabioActiveEvent();
    } catch (error) {
        if (!options.silent) {
            console.warn('[Grabio] Active event sync failed:', error);
        }
        renderGrabioEventSaleToggle();
        return { success: false, error: error.message || String(error) };
    } finally {
        grabioActiveEventPollInFlight = false;
    }
}

async function getGrabioOnlineOrdersCursor() {
    if (typeof getAppSetting !== 'function') return '';
    return String(getAppSetting(GRABIO_EVENT_SETTING_KEYS.onlineOrdersCursor) || '').trim();
}

async function setGrabioOnlineOrdersCursor(cursor) {
    if (!cursor || typeof setAppSetting !== 'function') return;
    await setAppSetting(
        GRABIO_EVENT_SETTING_KEYS.onlineOrdersCursor,
        String(cursor),
        GRABIO_EVENT_SETTINGS_CATEGORY
    );
}

function getGrabioOrderCursor(order) {
    if (!order || typeof order !== 'object') return '';
    return String(order.updatedAt || order.createdAt || order.id || order.orderId || '').trim();
}

function notifyGrabioOnlineOrders(orders) {
    if (!Array.isArray(orders) || orders.length === 0) return;
    const count = orders.length;
    const message =
        count === 1
            ? 'New Grabio online order needs preparation.'
            : `${count} new Grabio online orders need preparation.`;
    if (typeof showNotification === 'function') {
        showNotification(message, 'info');
    }
    try {
        const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextCtor) return;
        const audioContext = new AudioContextCtor();
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.frequency.value = 880;
        gain.gain.value = 0.05;
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start();
        oscillator.stop(audioContext.currentTime + 0.18);
    } catch (error) {
        // Browser audio can be blocked until user interaction; visual notification is enough.
    }
}

async function pollGrabioOnlineOrders(options = {}) {
    if (typeof pollGrabioPlatformOrders === 'function') {
        return pollGrabioPlatformOrders(options);
    }
    if (
        grabioOnlineOrderPollInFlight ||
        typeof fetch !== 'function' ||
        typeof getGrabioApiUrl !== 'function' ||
        typeof isGrabioPaired !== 'function' ||
        !isGrabioPaired() ||
        isGrabioEventEndpointCoolingDown('online-orders')
    ) {
        return { success: false, skipped: true };
    }

    const since = await getGrabioOnlineOrdersCursor();
    const query = getGrabioEventAuthQuery(since ? { since } : {});
    if (!query) return { success: false, skipped: true };

    grabioOnlineOrderPollInFlight = true;
    try {
        const response = await fetch(`${getGrabioApiUrl('/pos/online-orders')}?${query.toString()}`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' }
        });

        if (response.status === 404) {
            markGrabioEventEndpointUnavailable('online-orders');
            return { success: false, skipped: true, reason: 'endpoint_unavailable' };
        }

        let data = {};
        try {
            data = await response.json();
        } catch (error) {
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

        const orders = Array.isArray(data.orders) ? data.orders : [];
        if (orders.length > 0 && !options.silent) {
            notifyGrabioOnlineOrders(orders);
        }

        const nextCursor =
            data.nextCursor ||
            orders.map(getGrabioOrderCursor).filter(Boolean).pop() ||
            since;
        await setGrabioOnlineOrdersCursor(nextCursor);
        return { success: true, orders, nextCursor };
    } catch (error) {
        if (!options.silent) {
            console.warn('[Grabio] Online order poll failed:', error);
        }
        return { success: false, error: error.message || String(error) };
    } finally {
        grabioOnlineOrderPollInFlight = false;
    }
}

async function syncGrabioEventAndOnlineOrderState(options = {}) {
    const [eventResult, eventsListResult, onlineOrdersResult] = await Promise.all([
        refreshGrabioEventState({ silent: options.silent }),
        fetchGrabioEventsSince({ silent: options.silent }),
        pollGrabioOnlineOrders({ silent: options.silent })
    ]);
    return { eventResult, eventsListResult, onlineOrdersResult };
}

async function initGrabioEventState() {
    if (grabioEventsInitialized) {
        renderGrabioEventSaleToggle();
        return;
    }
    grabioEventsInitialized = true;
    loadGrabioSaleEventLinkState();
    await loadCachedGrabioActiveEvent();
    await loadStoreEvents();
    if (!grabioActiveEvent) {
        await syncActiveEventFromStoreEvents();
    }
    bindGrabioEventUiHandlers();
    installGrabioEntryProductHooks();
    renderGrabioEventSaleToggle();
    startGrabioExpiredEventWatch();
    try {
        await repairGrabioStoreEventsAndMenu();
        await ensureActiveEventEntryProductOnMenu();
        updateGrabioExpiredEventAlert();
    } catch (error) {
        console.warn('[Grabio] Event/menu repair failed:', error);
    }
}

if (typeof window !== 'undefined') {
    window.GRABIO_EVENT_SETTING_KEYS = GRABIO_EVENT_SETTING_KEYS;
    window.initGrabioEventState = initGrabioEventState;
    window.refreshGrabioEventState = refreshGrabioEventState;
    window.pollGrabioOnlineOrders = pollGrabioOnlineOrders;
    window.syncGrabioEventAndOnlineOrderState = syncGrabioEventAndOnlineOrderState;
    window.getActiveGrabioEvent = getActiveGrabioEvent;
    window.isCurrentSaleEventLinked = isCurrentSaleEventLinked;
    window.setCurrentSaleEventLinked = setCurrentSaleEventLinked;
    window.clearGrabioCurrentSaleEventLink = clearGrabioCurrentSaleEventLink;
    window.applyGrabioEventSaleMetadata = applyGrabioEventSaleMetadata;
    window.applyGrabioEventSaleMetadataAsync = applyGrabioEventSaleMetadataAsync;
    window.finalizeGrabioEventSale = finalizeGrabioEventSale;
    window.getActiveEventEntries = getActiveEventEntries;
    window.renderGrabioEventEntryLinkOptions = renderGrabioEventEntryLinkOptions;
    window.loadStoreEvents = loadStoreEvents;
    window.createStoreEvent = createStoreEvent;
    window.updateStoreEvent = updateStoreEvent;
    window.getStoreEventById = getStoreEventById;
    window.activateStoreEvent = activateStoreEvent;
    window.endStoreEvent = endStoreEvent;
    window.closeGrabioExpiredEventFromAlert = closeGrabioExpiredEventFromAlert;
    window.deleteStoreEvent = deleteStoreEvent;
    window.getGrabioAdjustedCartTotals = getGrabioAdjustedCartTotals;
    window.prepareGrabioEventSaleItems = prepareGrabioEventSaleItems;
    window.validateGrabioEventSaleBeforeCheckout = validateGrabioEventSaleBeforeCheckout;
    window.isGrabioEntryTicketSale = isGrabioEntryTicketSale;
    window.lookupGrabioEventTicket = lookupGrabioEventTicket;
    window.getGrabioLinkedTicket = getGrabioLinkedTicket;
    window.updateGrabioCheckoutButtons = updateGrabioCheckoutButtons;
    window.isGrabioEventEntryProduct = isGrabioEventEntryProduct;
    window.cartHasGrabioEventEntryProduct = cartHasGrabioEventEntryProduct;
    window.saleHasGrabioEventEntryProduct = saleHasGrabioEventEntryProduct;
    window.refreshGrabioCatalogAfterEventChange = refreshGrabioCatalogAfterEventChange;
    window.applyGrabioOrderTicketToSale = applyGrabioOrderTicketToSale;
    window.shouldShowGrabioEventEntryProductOnMenu = shouldShowGrabioEventEntryProductOnMenu;
    window.syncLocalEventEntryProductsForStore = syncLocalEventEntryProductsForStore;
    window.finalizeEventSaleSettings = finalizeEventSaleSettings;
    window.formatGrabioEventPackageSummary = formatGrabioEventPackageSummary;
    window.getEventEntryProductName = getEventEntryProductName;
    window.repairGrabioStoreEventsAndMenu = repairGrabioStoreEventsAndMenu;
    window.ensureActiveEventEntryProductOnMenu = ensureActiveEventEntryProductOnMenu;
    window.getActiveEventDrinkBenefit = getActiveEventDrinkBenefit;
    window.getActiveEventIncludedScope = getActiveEventIncludedScope;
    window.renderGrabioPaymentEventFields = renderGrabioPaymentEventFields;

    const bootGrabioEvents = () => {
        if (window.dbReady && typeof window.dbReady.then === 'function') {
            window.dbReady.then(initGrabioEventState).catch(() => initGrabioEventState());
        } else {
            setTimeout(initGrabioEventState, 1000);
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootGrabioEvents);
    } else {
        bootGrabioEvents();
    }
}
