/**
 * ===================================
 * AYN BEIRUT POS - SETTINGS PAGE
 * Developer Level Access (Password: 6969)
 * ===================================
 */

// Settings authentication
const SETTINGS_PASSWORD = '6969';
const SETTINGS_AUTH_KEY = 'ayn_settings_auth';
const SETTINGS_SESSION_TIMEOUT = 10 * 60 * 1000; // 10 minutes

let settingsAuthTime = 0;
let settingsFailedAttempts = 0;
const MAX_FAILED_ATTEMPTS = 3;
const LOCKOUT_TIME = 5 * 60 * 1000; // 5 minutes
let lastCustomerRepairAnalysis = null;
let lastCustomerRepairDryRun = null;

/**
 * Check if settings password authentication is valid
 */
function isSettingsAuthenticated() {
    const authTime = localStorage.getItem(SETTINGS_AUTH_KEY);
    if (!authTime) return false;
    
    const elapsed = Date.now() - parseInt(authTime);
    if (elapsed > SETTINGS_SESSION_TIMEOUT) {
        localStorage.removeItem(SETTINGS_AUTH_KEY);
        return false;
    }
    
    return true;
}

/**
 * Authenticate settings access
 */
function authenticateSettings() {
    return new Promise((resolve) => {
        if (settingsFailedAttempts >= MAX_FAILED_ATTEMPTS) {
            if (typeof showNotification === 'function') {
                showNotification('Too many failed attempts. Please wait 5 minutes.', 'error');
            }
            resolve(false);
            return;
        }

        let overlay = document.getElementById('settings-auth-overlay');
        if (overlay) overlay.remove();

        overlay = document.createElement('div');
        overlay.id = 'settings-auth-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;z-index:99999;';
        overlay.innerHTML = `
            <div style="background:#1e1e2e;border-radius:12px;padding:28px;width:320px;box-shadow:0 8px 32px rgba(0,0,0,0.5);">
                <h3 style="margin:0 0 6px 0;color:#fff;">🔒 Developer Access</h3>
                <p style="margin:0 0 16px 0;font-size:0.85em;opacity:0.7;color:#ccc;">Enter password to continue</p>
                <input type="password" id="settings-auth-input" placeholder="Password" autocomplete="off"
                    style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid #444;background:#2a2a3a;color:#fff;font-size:1em;box-sizing:border-box;">
                <p id="settings-auth-error" style="color:#e74c3c;font-size:0.8em;margin:8px 0 0 0;display:none;"></p>
                <div style="display:flex;gap:10px;margin-top:16px;">
                    <button id="settings-auth-cancel" style="flex:1;padding:9px;border-radius:8px;border:1px solid #555;background:#2a2a2a;color:#fff;cursor:pointer;">Cancel</button>
                    <button id="settings-auth-submit" style="flex:1;padding:9px;border-radius:8px;border:none;background:#0d6efd;color:#fff;cursor:pointer;font-weight:600;">Unlock</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const input = document.getElementById('settings-auth-input');
        const errorEl = document.getElementById('settings-auth-error');
        input.focus();

        function cleanup() { overlay.remove(); }

        function submit() {
            const password = input.value;
            if (!password) { input.focus(); return; }

            if (password === SETTINGS_PASSWORD) {
                localStorage.setItem(SETTINGS_AUTH_KEY, Date.now().toString());
                settingsFailedAttempts = 0;
                cleanup();
                resolve(true);
            } else {
                settingsFailedAttempts++;
                const remaining = MAX_FAILED_ATTEMPTS - settingsFailedAttempts;
                if (remaining > 0) {
                    errorEl.textContent = `Incorrect. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`;
                    errorEl.style.display = 'block';
                    input.value = '';
                    input.focus();
                } else {
                    errorEl.textContent = 'Locked for 5 minutes.';
                    errorEl.style.display = 'block';
                    setTimeout(() => { settingsFailedAttempts = 0; }, LOCKOUT_TIME);
                    setTimeout(() => { cleanup(); resolve(false); }, 1500);
                }
            }
        }

        document.getElementById('settings-auth-submit').addEventListener('click', submit);
        document.getElementById('settings-auth-cancel').addEventListener('click', () => { cleanup(); resolve(false); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') { cleanup(); resolve(false); }
        });
    });
}

/**
 * Open Settings Page
 */
async function openSettingsPage() {
    if (!isSettingsAuthenticated()) {
        const ok = await authenticateSettings();
        if (!ok) return;
    }
    
    loadSettingsData();
    document.getElementById('settings-modal').classList.add('active');
}

/**
 * Close Settings Page
 */
function closeSettingsPage() {
    document.getElementById('settings-modal').classList.remove('active');
}

/**
 * Load settings data from database
 */
async function loadSettingsData() {
    try {
        // Load VPS settings
        const vpsEndpoint = getAppSetting('vps_endpoint') || '';
        const apiKey = getAppSetting('api_key') || '';
        const branchId = getAppSetting('branch_id') || '';
        const appMode = getAppSetting('app_mode') || 'sub';
        
        // Load sync settings
        const syncInterval = getAppSetting('sync_interval_minutes') || '5';
        const syncRetry = getAppSetting('sync_retry_count') || '5';
        
        // Load backup settings
        const retentionDays = getAppSetting('backup_retention_days') || '90';
        const minKeep = getAppSetting('backup_minimum_keep') || '3';
        
        // Populate form (null-safe — some fields may not exist in current UI)
        const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
        setVal('vps-endpoint', vpsEndpoint);
        setVal('api-key', apiKey);
        setVal('branch-id', branchId);
        setVal('app-mode', appMode);
        setVal('sync-interval', syncInterval);
        setVal('sync-retry', syncRetry);
        setVal('retention-days', retentionDays);
        setVal('min-backups', minKeep);
        
        // Update connection status
        updateConnectionStatus();
        
    } catch (error) {
        console.error('Error loading settings:', error);
    }
}

/**
 * Save settings to database
 */
async function saveSettings() {
    try {
        const vpsEndpoint = document.getElementById('vps-endpoint').value.trim();
        const apiKey = document.getElementById('api-key').value.trim();
        const branchId = document.getElementById('branch-id').value.trim();
        const appMode = document.getElementById('app-mode').value;
        const syncInterval = document.getElementById('sync-interval').value;
        const syncRetry = document.getElementById('sync-retry').value;
        const retentionDays = document.getElementById('retention-days').value;
        const minKeep = document.getElementById('min-backups').value;
        
        // Save to database
        setAppSetting('vps_endpoint', vpsEndpoint);
        setAppSetting('api_key', apiKey);
        setAppSetting('branch_id', branchId);
        setAppSetting('app_mode', appMode);
        setAppSetting('sync_interval_minutes', syncInterval);
        setAppSetting('sync_retry_count', syncRetry);
        setAppSetting('backup_retention_days', retentionDays);
        setAppSetting('backup_minimum_keep', minKeep);
        
        showNotification('Settings saved successfully', 'success');
        
        // Update sync manager if VPS enabled
        if (vpsEndpoint && apiKey && typeof updateSyncConfiguration === 'function') {
            updateSyncConfiguration();
        }
        
    } catch (error) {
        console.error('Error saving settings:', error);
        showNotification('Failed to save settings', 'error');
    }
}

/**
 * Test VPS connection
 */
async function testConnection() {
    const endpoint = document.getElementById('vps-endpoint').value.trim();
    const apiKey = document.getElementById('api-key').value.trim();
    
    if (!endpoint) {
        showNotification('Please enter VPS endpoint', 'error');
        return;
    }
    
    const statusEl = document.getElementById('connection-status');
    statusEl.textContent = 'Testing...';
    statusEl.className = 'connection-status testing';
    
    try {
        const startTime = Date.now();
        const response = await fetch(`${endpoint}/api/ping`, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            },
            timeout: 5000
        });
        
        const latency = Date.now() - startTime;
        
        if (response.ok) {
            statusEl.textContent = `✅ Connected (${latency}ms)`;
            statusEl.className = 'connection-status success';
            setAppSetting('last_connection_test', Date.now().toString());
        } else {
            statusEl.textContent = `❌ Failed (${response.status})`;
            statusEl.className = 'connection-status error';
        }
    } catch (error) {
        statusEl.textContent = `❌ Connection Failed`;
        statusEl.className = 'connection-status error';
        console.error('Connection test failed:', error);
    }
}

/**
 * Update connection status display
 */
function updateConnectionStatus() {
    const lastTest = getAppSetting('last_connection_test');
    const statusEl = document.getElementById('connection-status');
    
    if (lastTest) {
        const date = new Date(parseInt(lastTest));
        statusEl.textContent = `Last test: ${date.toLocaleString()}`;
        statusEl.className = 'connection-status';
    } else {
        statusEl.textContent = 'Not tested';
        statusEl.className = 'connection-status';
    }
}

/**
 * Toggle API key visibility
 */
function toggleApiKeyVisibility() {
    const input = document.getElementById('api-key');
    const btn = document.getElementById('toggle-api-key');
    
    if (input.type === 'password') {
        input.type = 'text';
        btn.textContent = '🙈';
    } else {
        input.type = 'password';
        btn.textContent = '👁️';
    }
}

/**
 * Get app setting from database
 */
function getAppSetting(key) {
    try {
        const results = runQuery('SELECT value FROM app_settings WHERE key = ?', [key]);
        return results.length > 0 ? results[0].value : null;
    } catch (error) {
        console.error('Error getting app setting:', key, error);
        return null;
    }
}

/**
 * Set app setting in database
 */
async function setAppSetting(key, value) {
    try {
        await runExec(
            `INSERT OR REPLACE INTO app_settings (key, value, category, updated_at) 
             VALUES (?, ?, 'sync', ?)`,
            [key, value, Date.now()]
        );
    } catch (error) {
        console.error('Error setting app setting:', key, error);
        throw error;
    }
}

/**
 * Initialize Settings Page
 */
function initSettingsPage() {
    // Keyboard shortcut: Ctrl+Shift+S
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.shiftKey && e.key === 'S') {
            e.preventDefault();
            openSettingsPage();
        }
    });
    
    // Show Electron-only settings if in Electron
    if (window.electronAPI) {
        const electronSettings = document.getElementById('electron-backup-settings');
        if (electronSettings) electronSettings.style.display = 'block';
        loadBackupPath();
    }
    
    // Event listeners
    document.getElementById('save-settings-btn')?.addEventListener('click', saveSettings);
    document.getElementById('test-connection-btn')?.addEventListener('click', testConnection);
    document.getElementById('toggle-api-key')?.addEventListener('click', toggleApiKeyVisibility);
    document.getElementById('close-settings-modal')?.addEventListener('click', closeSettingsPage);
    
    // Export/Import listeners
    document.getElementById('export-database-btn')?.addEventListener('click', exportDatabaseManual);
    document.getElementById('import-database-btn')?.addEventListener('click', () => {
        document.getElementById('database-import-file').click();
    });
    document.getElementById('database-import-file')?.addEventListener('change', handleDatabaseImport);
    
    // Backup path listeners (Electron only)
    document.getElementById('test-backup-path-btn')?.addEventListener('click', testBackupPath);
    
    console.log('✅ Settings page initialized (Ctrl+Shift+S to open)');
}

/**
 * Start full historical data migration to Grabio from Settings page.
 */
async function startMigrationFromSettings() {
    if (typeof isGrabioPaired !== 'function' || !isGrabioPaired()) {
        if (typeof showNotification === 'function') {
            showNotification('POS not paired with Grabio. Pair first via the main screen.', 'error');
        }
        return;
    }

    const btn = document.getElementById('grabio-settings-migrate-btn');
    const progressDiv = document.getElementById('grabio-settings-migrate-progress');
    const bar = document.getElementById('grabio-settings-migrate-bar');
    const statusEl = document.getElementById('grabio-settings-migrate-status');
    const resultDiv = document.getElementById('grabio-settings-migrate-result');
    const infoEl = document.getElementById('grabio-migrate-info');

    const counts = typeof getMigrationCounts === 'function' ? getMigrationCounts() : {};
    const total = counts.total || 0;
    if (total === 0) {
        if (infoEl) infoEl.textContent = 'No local data found to sync.';
        return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    if (progressDiv) progressDiv.style.display = 'block';
    if (resultDiv) resultDiv.style.display = 'none';

    try {
        const stats = await migrateHistoricalSales(({ phase, current, total: t, label }) => {
            const pct = Math.round((current / t) * 100);
            if (bar) bar.style.width = `${pct}%`;
            if (statusEl) statusEl.textContent = label || `Syncing ${phase}...`;
        });

        if (progressDiv) progressDiv.style.display = 'none';
        if (resultDiv) {
            resultDiv.style.display = 'block';
            const lines = [];
            const phases = ['products','customers','suppliers','purchases','expenses','staff','salaries','rawMaterials','recipes','refunds'];
            for (const p of phases) {
                const s = stats[p];
                if (s && (s.synced || s.failed)) {
                    const label = p === 'rawMaterials' ? 'Raw Materials' : p.charAt(0).toUpperCase() + p.slice(1);
                    lines.push(`${label}: ${s.synced} synced${s.failed ? `, ${s.failed} failed` : ''}`);
                }
            }
            const orderTotal = (stats.orders.posted||0) + (stats.orders.existed||0) + (stats.orders.skipped||0) + (stats.orders.failed||0);
            if (orderTotal > 0) lines.push(`Orders: ${stats.orders.posted} synced${stats.orders.existed ? `, ${stats.orders.existed} existed` : ''}${stats.orders.failed ? `, ${stats.orders.failed} failed` : ''}`);

            resultDiv.innerHTML = `
                <strong style="color: #27ae60;">Full sync complete!</strong><br>
                <span style="font-size: 0.85em; line-height: 1.6;">${lines.join('<br>')}</span>
                ${stats.errors && stats.errors.length > 0 ? `<br><br><details style="margin-top:8px;"><summary style="cursor:pointer;color:#e74c3c;font-size:0.85em;">⚠️ ${stats.errors.length} error(s) — click to view</summary><pre style="font-size:0.75em;max-height:150px;overflow:auto;margin-top:6px;padding:8px;background:rgba(0,0,0,0.3);border-radius:4px;white-space:pre-wrap;">${stats.errors.map(e => `${e.endpoint}: ${e.error}${e.saleId ? ' ('+e.saleId+')' : ''}`).join('\n')}</pre></details>` : ''}
            `;
        }
        if (btn) { btn.disabled = false; btn.textContent = '✅ Done — Sync Again'; }
    } catch (err) {
        console.error('[Grabio-Migrate] Settings migration error:', err);
        if (statusEl) statusEl.textContent = `Error: ${err.message}`;
        if (btn) { btn.disabled = false; btn.textContent = '☁️ Retry Sync'; }
    }
}

function setCustomerRepairApplyEnabled(enabled) {
    const applyBtn = document.getElementById('grabio-customer-repair-apply-btn');
    if (!applyBtn) return;
    applyBtn.disabled = !enabled;
    applyBtn.style.background = enabled ? '#0d9488' : '#64748b';
    applyBtn.style.cursor = enabled ? 'pointer' : 'not-allowed';
}

function escapeRepairHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function renderCustomerRepairResult(title, analysis, result, extraLines = []) {
    const resultDiv = document.getElementById('grabio-customer-repair-result');
    if (!resultDiv) return;

    const local = analysis?.localSummary || {};
    const skipped = result?.skipped || {};
    const invariants = result?.invariants || {};
    const lines = [
        `Local historical sales scanned: ${local.historicalSalesScanned || 0}`,
        `Recoverable local customer links: ${local.recoverableCandidates || 0}`,
        `No local customer link: ${local.noLocalCustomerLink || 0}`,
        `Patchable Grabio orders: ${result?.plannedPatchCount || 0}`,
        `Patched: ${result?.patchedCount || 0}`,
        `Already correct: ${skipped.alreadyCorrect || 0}`,
        `Missing Grabio order/idempotency: ${(skipped.missingOrder || 0) + (skipped.missingIdempotency || 0)}`,
        `No matching Grabio customer: ${skipped.noMatchingCustomer || 0}`,
        `Total mismatch skipped: ${skipped.totalMismatch || 0}`,
        `POS order count unchanged: ${invariants.posOrderCountUnchanged ? 'yes' : 'no'}`,
        `POS total unchanged: ${invariants.posTotalUnchanged ? 'yes' : 'no'}`
    ].concat(extraLines);

    const samples = Array.isArray(result?.samplePlan) ? result.samplePlan.slice(0, 5) : [];
    resultDiv.style.display = 'block';
    resultDiv.innerHTML = `
        <strong>${escapeRepairHtml(title)}</strong>
        <div style="font-size: 0.85em; line-height: 1.6; margin-top: 8px;">
            ${lines.map(line => `<div>${escapeRepairHtml(line)}</div>`).join('')}
        </div>
        ${samples.length ? `
            <details style="margin-top: 10px;">
                <summary style="cursor: pointer;">Sample repairs</summary>
                <pre style="font-size: 0.75em; max-height: 180px; overflow: auto; margin-top: 6px; padding: 8px; background: rgba(0,0,0,0.2); border-radius: 4px; white-space: pre-wrap;">${escapeRepairHtml(JSON.stringify(samples, null, 2))}</pre>
            </details>
        ` : ''}
    `;
}

async function startCustomerRepairDryRun() {
    if (typeof isGrabioPaired !== 'function' || !isGrabioPaired()) {
        if (typeof showNotification === 'function') {
            showNotification('POS not paired with Grabio. Pair first via the main screen.', 'error');
        }
        return;
    }

    if (typeof buildGrabioCustomerRepairAnalysis !== 'function' || typeof postGrabioCustomerRepair !== 'function') {
        if (typeof showNotification === 'function') {
            showNotification('Customer repair tools are not loaded yet.', 'error');
        }
        return;
    }

    const dryRunBtn = document.getElementById('grabio-customer-repair-dryrun-btn');
    const infoEl = document.getElementById('grabio-customer-repair-info');
    if (dryRunBtn) { dryRunBtn.disabled = true; dryRunBtn.textContent = 'Scanning...'; }
    setCustomerRepairApplyEnabled(false);

    try {
        const analysis = buildGrabioCustomerRepairAnalysis();
        if (!analysis.candidates.length) {
            lastCustomerRepairAnalysis = analysis;
            lastCustomerRepairDryRun = null;
            renderCustomerRepairResult('Dry-run complete: no recoverable local customer links found.', analysis, { plannedPatchCount: 0, patchedCount: 0, skipped: {}, invariants: {} });
            return;
        }

        const result = await postGrabioCustomerRepair({ dryRun: true, candidates: analysis.candidates });
        lastCustomerRepairAnalysis = analysis;
        lastCustomerRepairDryRun = result;
        const canApply = result.plannedPatchCount > 0 &&
            result.invariants?.posOrderCountUnchanged === true &&
            result.invariants?.posTotalUnchanged === true;

        renderCustomerRepairResult('Dry-run complete. Review before applying.', analysis, result);
        setCustomerRepairApplyEnabled(canApply);
        if (infoEl) {
            infoEl.textContent = canApply
                ? 'Dry-run found repairable customer metadata. Apply is now available.'
                : 'Dry-run found no safe repairs to apply.';
        }
    } catch (err) {
        console.error('[Customer Repair] Dry-run failed:', err);
        if (infoEl) infoEl.textContent = `Dry-run failed: ${err.message}`;
        if (typeof showNotification === 'function') showNotification(`Customer repair dry-run failed: ${err.message}`, 'error');
    } finally {
        if (dryRunBtn) { dryRunBtn.disabled = false; dryRunBtn.textContent = 'Scan / Dry Run'; }
    }
}

async function applyCustomerRepairFromSettings() {
    if (!lastCustomerRepairAnalysis || !lastCustomerRepairDryRun || !lastCustomerRepairDryRun.plannedPatchCount) {
        if (typeof showNotification === 'function') showNotification('Run a successful dry-run first.', 'warning');
        return;
    }

    const ok = window.confirm(`Apply customer repair to ${lastCustomerRepairDryRun.plannedPatchCount} existing Grabio order(s)? This changes customer metadata only.`);
    if (!ok) return;

    const applyBtn = document.getElementById('grabio-customer-repair-apply-btn');
    if (applyBtn) { applyBtn.disabled = true; applyBtn.textContent = 'Applying...'; }

    try {
        const applyResult = await postGrabioCustomerRepair({ dryRun: false, candidates: lastCustomerRepairAnalysis.candidates });
        const followUp = await postGrabioCustomerRepair({ dryRun: true, candidates: lastCustomerRepairAnalysis.candidates });
        lastCustomerRepairDryRun = followUp;
        renderCustomerRepairResult('Repair applied.', lastCustomerRepairAnalysis, applyResult, [
            `Follow-up dry-run patchable count: ${followUp.plannedPatchCount || 0}`
        ]);
        setCustomerRepairApplyEnabled(false);
        if (typeof showNotification === 'function') showNotification('Customer repair applied successfully.', 'success');
    } catch (err) {
        console.error('[Customer Repair] Apply failed:', err);
        if (typeof showNotification === 'function') showNotification(`Customer repair apply failed: ${err.message}`, 'error');
        setCustomerRepairApplyEnabled(true);
    } finally {
        if (applyBtn) applyBtn.textContent = 'Apply Repair';
    }
}

/**
 * Open Database Management from Settings, with a back link to Settings.
 */
function openDatabaseFromSettings() {
    closeSettingsPage();
    window._openedDbFromSettings = true;

    if (typeof openAdminDashboard === 'function') {
        openAdminDashboard();
    }
    setTimeout(() => {
        loadAdminTab('database');
        const container = document.getElementById('admin-tab-database');
        if (container && !document.getElementById('back-to-settings-btn')) {
            const backBtn = document.createElement('button');
            backBtn.id = 'back-to-settings-btn';
            backBtn.textContent = '← Back to Developer Settings';
            backBtn.style.cssText = 'margin-bottom:16px;padding:10px 16px;border-radius:8px;border:1px solid #444;background:#2a2a3a;color:#fff;cursor:pointer;font-size:0.9em;';
            backBtn.addEventListener('click', () => {
                backBtn.remove();
                window._openedDbFromSettings = false;
                if (typeof closeAdminDashboard === 'function') closeAdminDashboard();
                openSettingsPage();
            });
            container.insertBefore(backBtn, container.firstChild);
        }
    }, 300);
}

/**
 * Export database manually
 */
async function exportDatabaseManual() {
    try {
        if (!db) {
            alert('❌ Database not initialized');
            return;
        }
        
        // Get database binary data
        const data = db.export();
        const blob = new Blob([data], { type: 'application/x-sqlite3' });
        
        // Create download link
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
        a.download = `AynBeirutPOS_Manual_${timestamp}.sqlite`;
        
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        
        showNotification('✅ Database exported successfully', 'success');
        console.log('✅ Database exported:', a.download);
        
    } catch (error) {
        console.error('Export error:', error);
        alert('❌ Export failed: ' + error.message);
    }
}

/**
 * Handle database import file selection
 */
async function handleDatabaseImport(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const confirmed = confirm(
        '⚠️ WARNING: This will replace your entire database with the imported file.\n\n' +
        'Current data will be lost unless you have a backup.\n\n' +
        'Continue with import?'
    );
    
    if (!confirmed) {
        event.target.value = ''; // Clear file input
        return;
    }
    
    try {
        // Read file as ArrayBuffer
        const arrayBuffer = await file.arrayBuffer();
        const uint8Array = new Uint8Array(arrayBuffer);
        
        // Initialize database with imported data
        await initDatabase(uint8Array);
        
        alert('✅ Database imported successfully!\n\nThe app will now reload.');
        
        // Reload the page
        window.location.reload();
        
    } catch (error) {
        console.error('Import error:', error);
        alert('❌ Import failed: ' + error.message);
        event.target.value = ''; // Clear file input
    }
}

/**
 * Load backup path from settings (Electron only)
 */
async function loadBackupPath() {
    if (window.electronAPI) {
        const backupPath = getAppSetting('backup_path') || 'D:\\AynBeirutPOS-Backups';
        document.getElementById('backup-path').value = backupPath;
    }
}

/**
 * Test backup path validity (Electron only)
 */
async function testBackupPath() {
    if (!window.electronAPI) {
        document.getElementById('backup-path-status').textContent = '❌ Electron only feature';
        return;
    }
    
    if (!window.electronAPI || typeof window.electronAPI.testBackupPath !== 'function') {
        document.getElementById('backup-path-status').textContent = '❌ Not available in this environment';
        document.getElementById('backup-path-status').style.color = '#f44336';
        return;
    }

    const backupPath = document.getElementById('backup-path').value.trim();
    if (!backupPath) {
        document.getElementById('backup-path-status').textContent = '❌ Please enter a backup path';
        return;
    }
    
    try {
        const result = await window.electronAPI.testBackupPath(backupPath);
        if (result.success) {
            document.getElementById('backup-path-status').textContent = '✅ Path is valid and writable';
            document.getElementById('backup-path-status').style.color = '#4caf50';
            
            // Save the path
            setAppSetting('backup_path', backupPath);
        } else {
            document.getElementById('backup-path-status').textContent = `❌ ${result.error}`;
            document.getElementById('backup-path-status').style.color = '#f44336';
        }
    } catch (error) {
        document.getElementById('backup-path-status').textContent = '❌ Test failed: ' + error.message;
        document.getElementById('backup-path-status').style.color = '#f44336';
    }
}

// Initialize on load
if (typeof window !== 'undefined') {
    window.openSettingsPage = openSettingsPage;
    window.closeSettingsPage = closeSettingsPage;
    window.initSettingsPage = initSettingsPage;
}
