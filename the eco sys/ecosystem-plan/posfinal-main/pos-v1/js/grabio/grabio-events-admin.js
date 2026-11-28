// ===================================
// GRABIO POS - EVENT ADMIN (admin only)
// ===================================

let grabioEventAdminEditingId = null;
let grabioEventAdminRenderSeq = 0;
let grabioEventAdminRootBound = false;

function normalizeGrabioEventAdminId(value) {
    return String(value || '').trim();
}

function eventIdsMatch(left, right) {
    const a = normalizeGrabioEventAdminId(left);
    const b = normalizeGrabioEventAdminId(right);
    return Boolean(a && b && a === b);
}

function clearGrabioEventAdminEditState() {
    grabioEventAdminEditingId = null;
}

function escapeGrabioEventHtml(value) {
    if (typeof escapeHtml === 'function') return escapeHtml(value);
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatGrabioEventDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString();
}

function toGrabioEventDatetimeLocalValue(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    return date.toISOString().slice(0, 16);
}

function normalizeGrabioEventAdminInput(input = {}) {
    const payload = {
        name: String(input.name || '').trim(),
        startAt: input.startAt || null,
        endAt: input.endAt || null,
        entryFeeAmount: input.entryFeeAmount,
        discountPercent: input.discountPercent,
        drinkBenefit: input.drinkBenefit || 'included',
        includedDrinks: input.includedDrinks,
        includedScope: input.includedScope || 'drinks',
        openBar: input.drinkBenefit === 'open_bar',
        notes: String(input.notes || '').trim(),
        setActive: Boolean(input.setActive)
    };
    if (typeof finalizeEventSaleSettings === 'function') {
        return finalizeEventSaleSettings(payload);
    }
    return payload;
}

function readGrabioEventFormValues() {
    const name = document.getElementById('grabio-event-name')?.value.trim();
    const startAt = document.getElementById('grabio-event-start')?.value;
    const endAt = document.getElementById('grabio-event-end')?.value;
    const discountPercent = document.getElementById('grabio-event-discount')?.value;
    const entryFeeAmount = document.getElementById('grabio-event-entry-fee')?.value;
    const drinkBenefit = document.getElementById('grabio-event-drink-benefit')?.value || 'included';
    const includedDrinks = document.getElementById('grabio-event-drinks')?.value;
    const includedScope = document.getElementById('grabio-event-included-scope')?.value || 'drinks';
    const notes = document.getElementById('grabio-event-notes')?.value.trim();
    const setActive = document.getElementById('grabio-event-set-active')?.checked;

    return normalizeGrabioEventAdminInput({
        name,
        startAt: startAt ? new Date(startAt).toISOString() : null,
        endAt: endAt ? new Date(endAt).toISOString() : null,
        discountPercent,
        entryFeeAmount,
        drinkBenefit,
        includedDrinks,
        includedScope,
        notes,
        setActive
    });
}

function updateGrabioEventAdminModeFields() {
    const benefit = document.getElementById('grabio-event-drink-benefit')?.value || 'included';
    const drinksWrap = document.getElementById('grabio-event-drinks-wrap');
    const scopeWrap = document.getElementById('grabio-event-scope-wrap');
    if (drinksWrap) {
        drinksWrap.classList.toggle('d-none', benefit !== 'included');
    }
    if (scopeWrap) {
        scopeWrap.classList.toggle('d-none', benefit === 'none');
    }
}

function setGrabioEventFormMode(mode, eventRecord = null) {
    const isEdit = mode === 'edit' && eventRecord;

    const title = document.getElementById('grabio-event-form-title');
    const submitBtn = document.getElementById('grabio-event-submit-btn');
    const cancelBtn = document.getElementById('grabio-event-cancel-edit-btn');
    const activeWrap = document.getElementById('grabio-event-set-active-wrap');
    const activeLabel = document.getElementById('grabio-event-set-active-label');
    const endedNote = document.getElementById('grabio-event-ended-note');
    const form = document.getElementById('grabio-event-create-form');

    if (title) {
        title.textContent = isEdit ? 'Edit event' : 'Create event';
    }
    if (submitBtn) {
        submitBtn.textContent = isEdit ? 'Save changes' : 'Create event';
        submitBtn.disabled = false;
    }
    if (cancelBtn) {
        cancelBtn.classList.toggle('d-none', !isEdit);
    }
    if (form) {
        form.classList.toggle('is-editing', Boolean(isEdit));
    }

    const isEnded = isEdit && eventRecord.status === 'ended';
    if (activeWrap) {
        activeWrap.classList.remove('d-none');
        activeWrap.classList.toggle('d-none', isEnded);
    }
    if (endedNote) {
        endedNote.classList.toggle('d-none', !isEnded);
    }
    if (activeLabel) {
        activeLabel.textContent = isEdit ? 'Active event' : 'Set as active event now';
    }

    document.querySelectorAll('#grabio-event-create-form input, #grabio-event-create-form select').forEach((field) => {
        field.disabled = false;
        field.readOnly = false;
    });
}

function populateGrabioEventForm(eventRecord) {
    if (!eventRecord) return;

    const finalized =
        typeof finalizeEventSaleSettings === 'function'
            ? finalizeEventSaleSettings({ ...eventRecord })
            : eventRecord;

    const nameInput = document.getElementById('grabio-event-name');
    const startInput = document.getElementById('grabio-event-start');
    const endInput = document.getElementById('grabio-event-end');
    const discountInput = document.getElementById('grabio-event-discount');
    const entryFeeInput = document.getElementById('grabio-event-entry-fee');
    const benefitSelect = document.getElementById('grabio-event-drink-benefit');
    const drinksInput = document.getElementById('grabio-event-drinks');
    const scopeSelect = document.getElementById('grabio-event-included-scope');
    const notesInput = document.getElementById('grabio-event-notes');
    const setActiveInput = document.getElementById('grabio-event-set-active');

    if (nameInput) nameInput.value = finalized.eventName || finalized.name || '';
    if (startInput) startInput.value = toGrabioEventDatetimeLocalValue(finalized.startAt);
    if (endInput) endInput.value = toGrabioEventDatetimeLocalValue(finalized.endAt);
    if (discountInput) discountInput.value = String(finalized.discountPercent || 0);
    if (entryFeeInput) {
        entryFeeInput.value = String(
            finalized.entryFeeAmount ?? finalized.entryTicket?.feeAmount ?? 0
        );
    }
    if (benefitSelect) {
        benefitSelect.value = finalized.drinkBenefit || 'included';
    }
    if (drinksInput) {
        drinksInput.value = String(
            finalized.drinkBenefit === 'open_bar'
                ? 3
                : finalized.includedDrinks ?? finalized.entryTicket?.includedDrinks ?? 3
        );
    }
    if (scopeSelect) {
        scopeSelect.value = finalized.includedScope || 'drinks';
    }
    if (notesInput) notesInput.value = finalized.notes || '';
    if (setActiveInput) setActiveInput.checked = finalized.status === 'active';

    updateGrabioEventAdminModeFields();
    setGrabioEventFormMode('edit', finalized);
}

function initializeGrabioEventCreateForm(options = {}) {
    clearGrabioEventAdminEditState();

    const form = document.getElementById('grabio-event-create-form');
    if (form) {
        form.reset();
    }

    const startInput = document.getElementById('grabio-event-start');
    if (startInput) {
        const now = new Date();
        now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
        startInput.value = now.toISOString().slice(0, 16);
    }

    const entryFeeInput = document.getElementById('grabio-event-entry-fee');
    if (entryFeeInput) entryFeeInput.value = '50';

    const discountInput = document.getElementById('grabio-event-discount');
    if (discountInput) discountInput.value = '0';

    const benefitSelect = document.getElementById('grabio-event-drink-benefit');
    if (benefitSelect) benefitSelect.value = 'included';

    const drinksInput = document.getElementById('grabio-event-drinks');
    if (drinksInput) drinksInput.value = '3';

    const scopeSelect = document.getElementById('grabio-event-included-scope');
    if (scopeSelect) scopeSelect.value = 'drinks';

    const setActiveInput = document.getElementById('grabio-event-set-active');
    if (setActiveInput) setActiveInput.checked = true;

    setGrabioEventFormMode('create');
    updateGrabioEventAdminModeFields();

    if (options.focus !== false) {
        requestAnimationFrame(() => {
            document.getElementById('grabio-event-name')?.focus();
        });
    }
}

function bindGrabioEventsAdminRootEvents(root) {
    if (!root || grabioEventAdminRootBound) return;
    grabioEventAdminRootBound = true;

    root.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action]');
        if (!button || !root.contains(button)) return;
        handleGrabioEventAdminAction(event, button);
    });

    root.addEventListener('click', (event) => {
        if (event.target.id === 'grabio-event-cancel-edit-btn') {
            event.preventDefault();
            clearGrabioEventAdminEditState();
            renderGrabioEventsAdminTab({ focusCreateForm: true });
        }
    });

    root.addEventListener('change', (event) => {
        if (event.target.id === 'grabio-event-drink-benefit') {
            updateGrabioEventAdminModeFields();
        }
    });

    root.addEventListener('submit', (event) => {
        const form = event.target.closest('#grabio-event-create-form');
        if (!form || !root.contains(form)) return;
        handleGrabioEventFormSubmit(event);
    });
}

async function renderGrabioEventsAdminTab(options = {}) {
    const root = document.getElementById('grabio-events-admin-root');
    if (!root) return;

    const renderSeq = ++grabioEventAdminRenderSeq;

    const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
    if (!user || user.role !== 'admin') {
        root.innerHTML = '<p class="grabio-event-admin-error">Admin access required to manage Grabio events.</p>';
        return;
    }

    const events = typeof loadStoreEvents === 'function' ? await loadStoreEvents() : [];
    if (renderSeq !== grabioEventAdminRenderSeq) return;

    // Existing events like "test 3" must get Entry · ticket on the POS menu automatically.
    if (typeof ensureActiveEventEntryProductOnMenu === 'function') {
        try {
            await ensureActiveEventEntryProductOnMenu();
        } catch (error) {
            console.warn('[Grabio] Failed syncing entry tickets while opening Events admin:', error);
        }
    }
    if (renderSeq !== grabioEventAdminRenderSeq) return;

    const editingId = normalizeGrabioEventAdminId(grabioEventAdminEditingId);
    const activeEvent =
        typeof getActiveGrabioEvent === 'function' ? getActiveGrabioEvent() : null;

    root.innerHTML = `
        <div class="grabio-events-admin">
            <div class="grabio-event-admin-card grabio-event-active-card">
                <div class="grabio-event-admin-card-title">Active event</div>
                <div class="grabio-event-active-name">
                    ${activeEvent ? escapeGrabioEventHtml(activeEvent.eventName || activeEvent.name) : 'None'}
                </div>
                ${
                    activeEvent
                        ? `<div class="grabio-event-admin-row-meta">${escapeGrabioEventHtml(
                              typeof formatGrabioEventPackageSummary === 'function'
                                  ? formatGrabioEventPackageSummary(activeEvent)
                                  : ''
                          )}</div>`
                        : ''
                }
            </div>

            <form id="grabio-event-create-form" class="grabio-event-admin-card">
                <div class="grabio-event-admin-card-title" id="grabio-event-form-title">Create event</div>
                <p class="grabio-event-package-hint">
                    Combine any package options below — entry, discount, included items, and open bar are not exclusive.
                </p>

                <div class="form-group">
                    <label for="grabio-event-name">Event name *</label>
                    <input type="text" id="grabio-event-name" class="grabio-event-input" required placeholder="Saturday Night" autocomplete="off">
                </div>

                <div class="grabio-event-form-grid">
                    <div class="form-group">
                        <label for="grabio-event-start">Start</label>
                        <input type="datetime-local" id="grabio-event-start" class="grabio-event-input">
                    </div>
                    <div class="form-group">
                        <label for="grabio-event-end">End</label>
                        <input type="datetime-local" id="grabio-event-end" class="grabio-event-input">
                    </div>
                </div>

                <div class="grabio-event-form-grid grabio-event-form-grid-compact">
                    <div class="form-group" id="grabio-event-entry-fee-wrap">
                        <label for="grabio-event-entry-fee">Entry fee amount</label>
                        <input type="number" id="grabio-event-entry-fee" class="grabio-event-input" min="0" step="0.01" value="50">
                    </div>
                    <div class="form-group" id="grabio-event-discount-wrap">
                        <label for="grabio-event-discount">Discount % (optional)</label>
                        <input type="number" id="grabio-event-discount" class="grabio-event-input" min="0" max="100" step="1" value="0">
                    </div>
                </div>

                <div class="grabio-event-form-grid grabio-event-form-grid-compact">
                    <div class="form-group">
                        <label for="grabio-event-drink-benefit">Ticket includes</label>
                        <select id="grabio-event-drink-benefit" class="grabio-event-input">
                            <option value="none">Entry only (no included items)</option>
                            <option value="included" selected>Included count (e.g. 3 or 4)</option>
                            <option value="open_bar">Open bar</option>
                        </select>
                    </div>
                    <div class="form-group" id="grabio-event-drinks-wrap">
                        <label for="grabio-event-drinks">Included count per ticket</label>
                        <input type="number" id="grabio-event-drinks" class="grabio-event-input" min="1" max="99" value="3">
                    </div>
                    <div class="form-group" id="grabio-event-scope-wrap">
                        <label for="grabio-event-included-scope">Included products</label>
                        <select id="grabio-event-included-scope" class="grabio-event-input">
                            <option value="drinks" selected>Drinks only</option>
                            <option value="food">Food only</option>
                            <option value="all">Any product (food + drinks + other)</option>
                        </select>
                    </div>
                </div>

                <div class="form-group">
                    <label for="grabio-event-notes">Notes (optional)</label>
                    <input type="text" id="grabio-event-notes" class="grabio-event-input" placeholder="Door opens 9 PM" autocomplete="off">
                </div>

                <p id="grabio-event-ended-note" class="grabio-event-ended-note d-none">
                    This event has ended. You can update its details, but it stays ended until you create a new event.
                </p>

                <div class="grabio-event-checkbox-row" id="grabio-event-set-active-wrap">
                    <label for="grabio-event-set-active">
                        <input type="checkbox" id="grabio-event-set-active" checked>
                        <span id="grabio-event-set-active-label">Set as active event now</span>
                    </label>
                </div>

                <div class="grabio-event-form-actions">
                    <button type="submit" id="grabio-event-submit-btn" class="btn btn-primary grabio-event-submit-btn">Create event</button>
                    <button type="button" id="grabio-event-cancel-edit-btn" class="btn btn-secondary d-none">Cancel edit</button>
                </div>
            </form>

            <div class="grabio-event-admin-card">
                <div class="grabio-event-admin-card-title">Events</div>
                <div id="grabio-events-admin-list" class="grabio-events-admin-list">
                    ${
                        events.length === 0
                            ? '<p class="grabio-events-empty">No events yet.</p>'
                            : events
                                  .map((event) => {
                                      const id = event.id || event.eventId;
                                      const status = event.status || 'scheduled';
                                      const packageLabel =
                                          typeof formatGrabioEventPackageSummary === 'function'
                                              ? formatGrabioEventPackageSummary(event)
                                              : '';
                                      const isEditing = editingId && eventIdsMatch(editingId, id);
                                      return `
                                        <div class="grabio-event-admin-row ${isEditing ? 'is-editing' : ''}">
                                            <div class="grabio-event-admin-row-main">
                                                <strong>${escapeGrabioEventHtml(event.eventName || event.name)}</strong>
                                                <div class="grabio-event-admin-row-meta">
                                                    ${escapeGrabioEventHtml(status)} · ${escapeGrabioEventHtml(packageLabel)} · ${formatGrabioEventDate(event.startAt)}
                                                </div>
                                            </div>
                                            <div class="grabio-event-admin-actions">
                                                <button type="button" class="btn btn-secondary" data-action="edit" data-id="${escapeGrabioEventHtml(id)}">Edit</button>
                                                ${
                                                    status !== 'active' && status !== 'ended'
                                                        ? `<button type="button" class="btn btn-secondary" data-action="activate" data-id="${escapeGrabioEventHtml(id)}">Activate</button>`
                                                        : ''
                                                }
                                                ${
                                                    status === 'active'
                                                        ? `<button type="button" class="btn btn-secondary" data-action="end" data-id="${escapeGrabioEventHtml(id)}">End</button>`
                                                        : ''
                                                }
                                                <button type="button" class="btn btn-secondary" data-action="delete" data-id="${escapeGrabioEventHtml(id)}">Delete</button>
                                            </div>
                                        </div>`;
                                  })
                                  .join('')
                    }
                </div>
            </div>
        </div>
    `;

    bindGrabioEventsAdminRootEvents(root);

    if (renderSeq !== grabioEventAdminRenderSeq) return;

    if (editingId && typeof getStoreEventById === 'function') {
        const editingEvent = await getStoreEventById(editingId);
        if (renderSeq !== grabioEventAdminRenderSeq) return;

        if (editingEvent) {
            grabioEventAdminEditingId = editingEvent.id || editingEvent.eventId;
            populateGrabioEventForm(editingEvent);
        } else {
            initializeGrabioEventCreateForm({ focus: options.focusCreateForm !== false });
        }
    } else {
        initializeGrabioEventCreateForm({ focus: options.focusCreateForm !== false });
    }
}

async function handleGrabioEventFormSubmit(event) {
    event.preventDefault();

    const submitBtn = document.getElementById('grabio-event-submit-btn');
    if (submitBtn) submitBtn.disabled = true;

    try {
        const values = readGrabioEventFormValues();
        if (!values.name) {
            throw new Error('Event name is required');
        }

        if (grabioEventAdminEditingId && typeof updateStoreEvent === 'function') {
            const saved = await updateStoreEvent(grabioEventAdminEditingId, values);
            if (typeof showNotification === 'function') {
                const summary =
                    typeof formatGrabioEventPackageSummary === 'function'
                        ? formatGrabioEventPackageSummary(saved || values)
                        : values.name;
                const fee = Number(saved?.entryFeeAmount || values.entryFeeAmount || 0);
                showNotification(
                    fee > 0
                        ? `Event updated — Entry · ${values.name} is on the menu`
                        : `Event updated — ${summary}`,
                    'success'
                );
            }
        } else if (typeof createStoreEvent === 'function') {
            const fee = Number(values.entryFeeAmount || 0);
            if (!(fee > 0)) {
                throw new Error('Set Entry fee amount greater than 0 to create the entry ticket on the menu.');
            }
            const saved = await createStoreEvent(values);
            if (typeof showNotification === 'function') {
                const productName =
                    typeof getEventEntryProductName === 'function'
                        ? getEventEntryProductName(saved || values)
                        : `Entry · ${values.name}`;
                showNotification(
                    values.setActive
                        ? `Event activated — ${productName} is on the menu (All / ticket)`
                        : `Event created — ${productName} is on the menu (All / ticket)`,
                    'success'
                );
            }
        }

        if (typeof syncLocalEventEntryProductsForStore === 'function') {
            await syncLocalEventEntryProductsForStore();
        }
        if (typeof reloadPosProductMenu === 'function') {
            await reloadPosProductMenu();
        }

        clearGrabioEventAdminEditState();
        await renderGrabioEventsAdminTab({ focusCreateForm: true });
    } catch (error) {
        if (submitBtn) submitBtn.disabled = false;
        if (typeof showNotification === 'function') {
            showNotification(error.message || 'Failed to save event', 'error');
        }
    }
}

async function handleGrabioEventAdminAction(event, buttonOverride = null) {
    event.preventDefault?.();

    const button = buttonOverride || event.currentTarget;
    const action = button?.dataset?.action;
    const eventId = normalizeGrabioEventAdminId(button?.dataset?.id);
    if (!action || !eventId) return;

    try {
        if (action === 'edit') {
            grabioEventAdminEditingId = eventId;
            await renderGrabioEventsAdminTab({ focusCreateForm: false });
            if (grabioEventAdminRenderSeq) {
                document.getElementById('grabio-event-create-form')?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start'
                });
                document.getElementById('grabio-event-name')?.focus();
            }
            return;
        }

        if (action === 'activate' && typeof activateStoreEvent === 'function') {
            await activateStoreEvent(eventId);
            if (typeof showNotification === 'function') showNotification('Event activated', 'success');
        } else if (action === 'end' && typeof endStoreEvent === 'function') {
            await endStoreEvent(eventId);
            if (typeof showNotification === 'function') showNotification('Event ended', 'success');
        } else if (action === 'delete') {
            if (!confirm('Delete this event?')) return;
            if (typeof deleteStoreEvent === 'function') await deleteStoreEvent(eventId);
            if (eventIdsMatch(grabioEventAdminEditingId, eventId)) {
                clearGrabioEventAdminEditState();
            }
            if (typeof showNotification === 'function') showNotification('Event deleted', 'success');
            await renderGrabioEventsAdminTab({ focusCreateForm: true });
            return;
        }

        await renderGrabioEventsAdminTab({ focusCreateForm: false });
    } catch (error) {
        if (typeof showNotification === 'function') {
            showNotification(error.message || 'Event action failed', 'error');
        }
    }
}

if (typeof window !== 'undefined') {
    window.renderGrabioEventsAdminTab = renderGrabioEventsAdminTab;
}
