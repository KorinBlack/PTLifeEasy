/**
 * PTLifeEasy - Reverse Shell Handler Dashboard
 * Listeners, sessions, terminal I/O, payload generation and shortcuts.
 */

const API = '/revshell/api';

const RS = {
    activeSessionId: null,
    outputIndex: 0,
    polling: false,
    listeners: [],
    sessions: [],
    shortcuts: [],
    payloads: [],
    currentPayload: null,
    pendingShortcut: null,
    files: {},
    cmdHistory: [],
    historyPos: -1,
    deadNotified: false,
    hashRestored: false,
    listenerSignature: '',
    sessionSignature: '',
};

const $ = (id) => document.getElementById(id);

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[ch]));
}

async function api(path, options = {}) {
    const res = await fetch(path, options);
    let data = null;
    try {
        data = await res.json();
    } catch (e) {
        data = null;
    }
    if (!res.ok) {
        const err = new Error((data && data.error) || `Request failed (${res.status})`);
        err.data = data;
        throw err;
    }
    return data || {};
}

function postJson(path, body) {
    return api(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
    });
}

// ─── Toasts ─────────────────────────────────────────────────────

function toast(message, type = 'info') {
    const host = $('rs-toasts');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'rs-toast' + (type === 'success' ? ' is-success' : type === 'error' ? ' is-error' : '');
    el.textContent = message;
    host.appendChild(el);
    window.setTimeout(() => el.remove(), 3400);
}

// ─── Modals (focus handling, Escape, backdrop) ─────────────────

let modalReturnFocus = null;
let confirmResolver = null;

function getFocusable(root) {
    return Array.from(root.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), ' +
        'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function openModal(overlay, initialFocus) {
    modalReturnFocus = document.activeElement;
    overlay.hidden = false;
    const target = initialFocus || getFocusable(overlay)[0] || overlay;
    target.focus();
}

function closeModal(overlay) {
    if (overlay.hidden) return;
    overlay.hidden = true;
    if (modalReturnFocus && document.contains(modalReturnFocus)) {
        modalReturnFocus.focus();
    }
    modalReturnFocus = null;
}

function openOverlay() {
    return Array.from(document.querySelectorAll('.rs-modal-overlay')).find((m) => !m.hidden) || null;
}

function dismissModal(overlay) {
    if (overlay.id === 'confirm-modal') {
        resolveConfirm(false);
    } else if (overlay.id === 'payload-modal') {
        closePayloadModal();
    } else if (overlay.id === 'shortcut-modal') {
        closeShortcutModal();
    } else {
        closeModal(overlay);
    }
}

document.addEventListener('keydown', (event) => {
    const open = openOverlay();
    if (!open) return;

    if (event.key === 'Escape') {
        event.preventDefault();
        dismissModal(open);
        return;
    }

    if (event.key === 'Tab') {
        const items = getFocusable(open);
        if (!items.length) {
            event.preventDefault();
            open.focus();
            return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }
});

function resolveConfirm(value) {
    const overlay = $('confirm-modal');
    if (overlay.hidden) return;
    overlay.hidden = true;
    if (modalReturnFocus && document.contains(modalReturnFocus)) {
        modalReturnFocus.focus();
    }
    modalReturnFocus = null;
    const resolver = confirmResolver;
    confirmResolver = null;
    if (resolver) resolver(value);
}

function rsConfirm({ title, message, confirmLabel = 'CONFIRM', danger = true }) {
    return new Promise((resolve) => {
        confirmResolver = resolve;
        $('confirm-title').textContent = title;
        $('confirm-desc').textContent = message;
        const ok = $('btn-confirm-ok');
        ok.textContent = confirmLabel;
        ok.className = 'rs-btn ' + (danger ? 'rs-btn-danger' : 'rs-btn-primary');
        // Destructive dialogs land on Cancel so Enter never confirms by accident.
        openModal($('confirm-modal'), $('btn-confirm-cancel'));
    });
}

// ─── Field validation helpers ───────────────────────────────────

function showFieldError(input, errorEl, message) {
    errorEl.textContent = message;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
}

function clearFieldError(input, errorEl) {
    errorEl.textContent = '';
    input.removeAttribute('aria-invalid');
}

function parsePort(raw) {
    const value = String(raw ?? '').trim();
    if (!/^\d+$/.test(value)) return null;
    const port = Number(value);
    return port >= 1 && port <= 65535 ? port : null;
}

// ─── Terminal helpers ───────────────────────────────────────────

function terminalEmptyMarkup() {
    return `
        <div class="rs-terminal-empty" id="terminal-empty">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor"
                 stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="4 17 10 11 4 5"></polyline>
                <line x1="12" y1="19" x2="20" y2="19"></line>
            </svg>
            <p class="rs-terminal-empty-title">No session selected</p>
            <p class="rs-terminal-empty-hint">Start a listener, wait for a connection, then pick the session tab above.</p>
        </div>`;
}

function isPinnedToBottom(terminal) {
    return terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 48;
}

function appendTerminalLine(text, cls) {
    const terminal = $('terminal-output');
    const pinned = isPinnedToBottom(terminal);
    const empty = terminal.querySelector('.rs-terminal-empty');
    if (empty) empty.remove();

    const div = document.createElement('div');
    if (cls) div.className = `rs-line-${cls}`;
    div.textContent = text;
    terminal.appendChild(div);

    if (pinned) terminal.scrollTop = terminal.scrollHeight;
}

function appendTerminalOutput(lines) {
    const terminal = $('terminal-output');
    const pinned = isPinnedToBottom(terminal);
    const empty = terminal.querySelector('.rs-terminal-empty');
    if (empty) empty.remove();

    const fragment = document.createDocumentFragment();
    for (const line of lines) {
        const div = document.createElement('div');
        div.textContent = line;
        fragment.appendChild(div);
    }
    terminal.appendChild(fragment);

    if (pinned) terminal.scrollTop = terminal.scrollHeight;
}

// ─── Status ──────────────────────────────────────────────────────

function updateStatus() {
    const liveListeners = RS.listeners.filter((l) => l.running).length;
    const activeSessions = RS.sessions.filter((s) => s.active).length;
    const state = $('rs-state');

    let text = 'IDLE';
    let mode = 'idle';
    if (activeSessions > 0) {
        mode = 'connected';
        text = activeSessions === 1 ? '1 SESSION' : `${activeSessions} SESSIONS`;
    } else if (liveListeners > 0) {
        mode = 'listening';
        text = liveListeners === 1 ? 'LISTENING' : `LISTENING · ${liveListeners}`;
    }
    state.dataset.state = mode;
    if (state.textContent !== text) state.textContent = text;

    $('btn-stop-all').disabled = liveListeners === 0 && RS.sessions.length === 0;
}

// ─── Listeners ───────────────────────────────────────────────────

async function loadListeners() {
    try {
        const data = await api(`${API}/listeners`);
        RS.listeners = data.listeners || [];
        renderListeners();
        updateStatus();
    } catch (e) {
        console.error('Failed to load listeners:', e);
    }
}

function renderListeners() {
    const list = $('listeners-list');
    const count = RS.listeners.length;
    const countEl = $('listener-count');
    countEl.textContent = String(count);
    countEl.setAttribute('aria-label', `${count} active listener${count === 1 ? '' : 's'}`);

    // Skip re-rendering when nothing changed, so polling never steals keyboard focus.
    const signature = RS.listeners.map((l) => `${l.port}|${l.running}|${l.session_count}`).join(';');
    if (signature === RS.listenerSignature) return;
    RS.listenerSignature = signature;

    const focusedPort = document.activeElement && document.activeElement.dataset
        ? document.activeElement.dataset.stopListener
        : null;

    if (!count) {
        list.innerHTML = '<p class="rs-empty">No active listeners.<br>Start one on a port below.</p>';
        return;
    }

    list.innerHTML = RS.listeners.map((l) => {
        const running = Boolean(l.running);
        const sessions = Number(l.session_count) || 0;
        return `
            <div class="rs-listener">
                <span class="rs-dot ${running ? 'is-live' : 'is-dead'}" aria-hidden="true"></span>
                <span class="rs-listener-port">:${esc(l.port)}</span>
                <span class="rs-pill ${running ? 'is-live' : 'is-dead'}">${running ? 'LIVE' : 'DEAD'}</span>
                <span class="rs-listener-sessions">${sessions} sess</span>
                <button type="button" class="rs-btn rs-btn-danger rs-btn-xs" data-stop-listener="${esc(l.port)}"
                        aria-label="Stop listener on port ${esc(l.port)}">STOP</button>
            </div>`;
    }).join('');

    if (focusedPort) {
        const again = list.querySelector(`[data-stop-listener="${CSS.escape(focusedPort)}"]`);
        if (again) again.focus();
    }
}

async function startListener() {
    const input = $('new-port');
    const errorEl = $('listener-error');
    const port = parsePort(input.value);
    if (port === null) {
        showFieldError(input, errorEl, 'Enter a port between 1 and 65535.');
        return;
    }
    clearFieldError(input, errorEl);

    const btn = $('btn-start-listener');
    btn.disabled = true;
    try {
        const data = await postJson(`${API}/listeners/start`, { port });
        if (data.success) {
            input.value = '';
            $('payload-port').value = String(port);
            toast(`Listener started on port ${port}.`, 'success');
            await loadListeners();
        } else {
            showFieldError(input, errorEl, data.error || 'Could not start the listener.');
        }
    } catch (e) {
        showFieldError(input, errorEl, e.message || 'Could not start the listener.');
    } finally {
        btn.disabled = false;
    }
}

async function stopListener(port) {
    const ok = await rsConfirm({
        title: 'STOP LISTENER',
        message: `Stop the listener on port ${port}? All sessions on that port will be closed.`,
        confirmLabel: 'STOP LISTENER',
    });
    if (!ok) return;

    try {
        const data = await postJson(`${API}/listeners/stop`, { port });
        if (data.success) {
            const active = RS.sessions.find((s) => s.id === RS.activeSessionId);
            if (active && Number(active.listener_port) === port) clearActiveSession();
            toast(`Listener on port ${port} stopped.`, 'success');
            await Promise.all([loadListeners(), loadSessions()]);
        } else {
            toast(data.error || 'Could not stop the listener.', 'error');
        }
    } catch (e) {
        toast(e.message || 'Could not stop the listener.', 'error');
    }
}

async function shutdownAll() {
    const ok = await rsConfirm({
        title: 'STOP EVERYTHING',
        message: 'Stop all listeners and close every session?',
        confirmLabel: 'STOP ALL',
    });
    if (!ok) return;

    try {
        await postJson(`${API}/shutdown_all`, {});
        clearActiveSession();
        toast('All listeners stopped and sessions closed.', 'success');
        await Promise.all([loadListeners(), loadSessions()]);
    } catch (e) {
        toast(e.message || 'Could not shut down listeners.', 'error');
    }
}

// ─── Sessions & tabs ─────────────────────────────────────────────

async function loadSessions() {
    try {
        const data = await api(`${API}/sessions`);
        RS.sessions = data.sessions || [];
        const signature = RS.sessions.map((s) => `${s.id}|${s.address}|${s.listener_port}|${s.os_type}|${s.active ? 1 : 0}`).join(';');
        if (signature !== RS.sessionSignature) {
            RS.sessionSignature = signature;
            renderSessionTabs();
        }
        if (RS.activeSessionId && !RS.sessions.some((s) => s.id === RS.activeSessionId)) {
            clearActiveSession();
        } else if (!RS.activeSessionId && !RS.hashRestored) {
            RS.hashRestored = true;
            const wanted = readSessionHash();
            if (wanted && RS.sessions.some((s) => s.id === wanted)) {
                selectSession(wanted);
                updateStatus();
                return;
            }
        }
        renderSessionTabs();
        updateSessionControls();
        updateStatus();
    } catch (e) {
        console.error('Failed to load sessions:', e);
    }
}

function renderSessionTabs() {
    const container = $('session-tabs');
    if (!RS.sessions.length) {
        container.innerHTML = '';
        return;
    }

    const focusedId = document.activeElement && document.activeElement.dataset
        ? document.activeElement.dataset.session
        : null;
    const tabbableId = RS.activeSessionId || RS.sessions[0].id;
    container.innerHTML = RS.sessions.map((s) => {
        const selected = s.id === RS.activeSessionId;
        const osClass = ['windows', 'linux'].includes(s.os_type) ? s.os_type : 'unknown';
        return `
            <button type="button" role="tab" class="rs-tab${s.active ? '' : ' is-dead'}"
                    aria-selected="${selected}" tabindex="${s.id === tabbableId ? '0' : '-1'}"
                    data-session="${esc(s.id)}"
                    title="${esc(s.address)} · listener :${esc(s.listener_port)} · ${esc(s.os_type || 'unknown')}">
                <span class="rs-os-dot ${osClass}" aria-hidden="true"></span>
                <span>${esc(s.address)}</span>
                <span>· :${esc(s.listener_port)}</span>
                ${s.active ? '' : '<span class="rs-tab-dead">DEAD</span>'}
            </button>`;
    }).join('');

    if (focusedId) {
        const again = container.querySelector(`[data-session="${CSS.escape(focusedId)}"]`);
        if (again) again.focus();
    }
}

function onTabKeydown(event) {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const tabs = Array.from($('session-tabs').querySelectorAll('.rs-tab'));
    const current = tabs.indexOf(document.activeElement);
    if (current === -1) return;

    let next = current;
    if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;

    event.preventDefault();
    tabs[next].focus();
    selectSession(tabs[next].dataset.session);
}

function updateSessionControls() {
    const session = RS.sessions.find((s) => s.id === RS.activeSessionId) || null;
    const hasSession = Boolean(session);
    const canSend = hasSession && Boolean(session.active);

    $('terminal-input').disabled = !canSend;
    $('btn-send').disabled = !canSend;
    $('btn-close-session').disabled = !hasSession;
    $('active-session-label').textContent = session
        ? `${session.address} · ${session.os_type || 'unknown'}`
        : 'no session';

    updateShortcutState();
}

function selectSession(sessionId) {
    const session = RS.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    if (RS.activeSessionId === sessionId) {
        $('terminal-input').focus();
        return;
    }

    RS.activeSessionId = sessionId;
    RS.outputIndex = 0;
    RS.deadNotified = !session.active;
    writeSessionHash(sessionId);

    const terminal = $('terminal-output');
    terminal.innerHTML = '';
    if (!session.active) appendTerminalLine('Session is no longer active.', 'sys');

    renderSessionTabs();
    updateSessionControls();

    if (session.active && window.matchMedia('(pointer: fine)').matches) {
        $('terminal-input').focus();
    }
    pollSessionOutput();
}

function writeSessionHash(sessionId) {
    const base = window.location.pathname + window.location.search;
    const url = sessionId ? `${base}#session=${encodeURIComponent(sessionId)}` : base;
    window.history.replaceState(null, '', url);
}

function readSessionHash() {
    const match = window.location.hash.match(/^#session=(.+)$/);
    return match ? decodeURIComponent(match[1]) : null;
}

function clearActiveSession() {
    RS.activeSessionId = null;
    RS.outputIndex = 0;
    RS.deadNotified = false;
    writeSessionHash(null);
    $('terminal-output').innerHTML = terminalEmptyMarkup();
    $('terminal-input').value = '';
    updateSessionControls();
    renderSessionTabs();
}

async function closeActiveSession() {
    const sessionId = RS.activeSessionId;
    if (!sessionId) return;

    const ok = await rsConfirm({
        title: 'CLOSE SESSION',
        message: 'Close this session? The target connection will be dropped.',
        confirmLabel: 'CLOSE SESSION',
    });
    if (!ok) return;

    try {
        const data = await postJson(`${API}/sessions/${encodeURIComponent(sessionId)}/close`, {});
        if (data.success) {
            clearActiveSession();
            toast('Session closed.', 'success');
            await loadSessions();
        } else {
            toast(data.error || 'Could not close the session.', 'error');
        }
    } catch (e) {
        toast(e.message || 'Could not close the session.', 'error');
    }
}

// ─── Terminal I/O ─────────────────────────────────────────────────

async function pollSessionOutput() {
    const sessionId = RS.activeSessionId;
    if (!sessionId || RS.polling) return;
    RS.polling = true;

    try {
        const data = await api(`${API}/sessions/${encodeURIComponent(sessionId)}/output?since=${RS.outputIndex}`);
        if (RS.activeSessionId !== sessionId) return;

        if (data.lines && data.lines.length) appendTerminalOutput(data.lines);
        if (typeof data.index === 'number') RS.outputIndex = data.index;

        if (data.active === false) {
            const session = RS.sessions.find((s) => s.id === sessionId);
            if (session && session.active) {
                session.active = false;
                renderSessionTabs();
                updateSessionControls();
            }
            if (!RS.deadNotified) {
                RS.deadNotified = true;
                appendTerminalLine('[!] Session disconnected.', 'sys');
            }
        }
    } catch (e) {
        console.error('Failed to poll output:', e);
    } finally {
        RS.polling = false;
    }
}

function handleHistoryKeys(event) {
    if (!RS.cmdHistory.length) return;

    if (event.key === 'ArrowUp') {
        event.preventDefault();
        RS.historyPos = Math.max(0, (RS.historyPos < 0 ? RS.cmdHistory.length : RS.historyPos) - 1);
        event.target.value = RS.cmdHistory[RS.historyPos] || '';
        const len = event.target.value.length;
        window.requestAnimationFrame(() => event.target.setSelectionRange(len, len));
    } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        RS.historyPos = Math.min(RS.cmdHistory.length, RS.historyPos + 1);
        event.target.value = RS.cmdHistory[RS.historyPos] || '';
    }
}

async function sendCommand() {
    const session = RS.sessions.find((s) => s.id === RS.activeSessionId);
    if (!session || !session.active) return;

    const input = $('terminal-input');
    const command = input.value.trim();
    if (!command) return;

    if (RS.cmdHistory[RS.cmdHistory.length - 1] !== command) RS.cmdHistory.push(command);
    if (RS.cmdHistory.length > 100) RS.cmdHistory.shift();
    RS.historyPos = RS.cmdHistory.length;

    input.value = '';
    appendTerminalLine(command, 'cmd');

    try {
        const data = await postJson(`${API}/sessions/${encodeURIComponent(session.id)}/send`, { command });
        if (!data.success) appendTerminalLine('[!] Failed to send command.', 'err');
    } catch (e) {
        appendTerminalLine(`[!] ${e.message || 'Failed to send command.'}`, 'err');
    }
}

async function clearTerminal() {
    const terminal = $('terminal-output');
    const sessionId = RS.activeSessionId;
    terminal.innerHTML = '';

    if (!sessionId) {
        terminal.innerHTML = terminalEmptyMarkup();
        return;
    }

    // Ask for the current buffer length with an impossible index so the next poll
    // does not replay lines that were just cleared on screen.
    try {
        const data = await api(`${API}/sessions/${encodeURIComponent(sessionId)}/output?since=2147483647`);
        if (RS.activeSessionId === sessionId && typeof data.index === 'number') {
            RS.outputIndex = data.index;
        }
    } catch (e) {
        console.error('Failed to sync output index:', e);
    }
}

// ─── Payload generator ───────────────────────────────────────────

async function generatePayloads() {
    const hostInput = $('payload-host');
    const portInput = $('payload-port');
    const errorEl = $('payload-error');

    clearFieldError(hostInput, errorEl);
    clearFieldError(portInput, errorEl);

    const host = hostInput.value.trim();
    const port = parsePort(portInput.value);
    if (!host) {
        showFieldError(hostInput, errorEl, 'Enter the LHOST address to embed in the payloads.');
        return;
    }
    if (port === null) {
        showFieldError(portInput, errorEl, 'Enter a port between 1 and 65535.');
        return;
    }

    const btn = $('btn-generate');
    btn.disabled = true;
    btn.textContent = 'GENERATING…';

    try {
        const data = await api(`${API}/payloads?host=${encodeURIComponent(host)}&port=${port}`);
        RS.payloads = data.payloads || [];
        renderPayloads();
        const errors = RS.payloads.filter((p) => p.error).length;
        if (errors) toast(`${errors} payload(s) could not be generated.`, 'error');
    } catch (e) {
        showFieldError(hostInput, errorEl, e.message || 'Could not generate payloads.');
    } finally {
        btn.disabled = false;
        btn.textContent = 'GENERATE';
    }
}

function renderPayloads() {
    const container = $('payload-list');
    if (!RS.payloads.length) {
        container.innerHTML = '<p class="rs-empty">No payloads returned.</p>';
        return;
    }

    container.innerHTML = RS.payloads.map((p, index) => {
        if (p.error) {
            return `
                <div class="rs-payload rs-payload-error" role="note">
                    <span class="rs-payload-head"><span class="rs-payload-lang">${esc(p.language || 'ERROR')}</span></span>
                    <span class="rs-payload-desc">${esc(p.error)}</span>
                </div>`;
        }
        return `
            <button type="button" class="rs-payload" data-payload-index="${index}">
                <span class="rs-payload-head">
                    <span class="rs-payload-lang">${esc(p.language)}</span>
                    <span class="rs-payload-platform">${esc(p.platform)}</span>
                </span>
                <span class="rs-payload-desc">${esc(p.description)}</span>
            </button>`;
    }).join('');
}

function showPayload(index) {
    const payload = RS.payloads[index];
    if (!payload || payload.error) return;

    RS.currentPayload = payload;
    $('payload-modal-title').textContent = `PAYLOAD · ${payload.language || ''}`;
    $('payload-modal-meta').textContent = [payload.platform, payload.name].filter(Boolean).join(' · ');
    $('payload-modal-code').textContent = payload.code || '';
    $('payload-modal-usage').textContent = payload.usage ? `Usage: ${payload.usage}` : '';
    $('btn-copy-payload').textContent = 'COPY';
    openModal($('payload-modal'), $('btn-copy-payload'));
}

function closePayloadModal() {
    closeModal($('payload-modal'));
    RS.currentPayload = null;
}

async function copyPayload() {
    if (!RS.currentPayload) return;
    const code = RS.currentPayload.code || '';
    let copied = false;

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(code);
            copied = true;
        }
    } catch (e) {
        copied = false;
    }

    if (!copied) {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
            copied = document.execCommand('copy');
        } catch (e) {
            copied = false;
        }
        ta.remove();
    }

    if (copied) {
        const btn = $('btn-copy-payload');
        btn.textContent = 'COPIED';
        window.setTimeout(() => { btn.textContent = 'COPY'; }, 1400);
        toast('Payload copied to clipboard.', 'success');
    } else {
        toast('Could not copy the payload — select the code and copy it manually.', 'error');
    }
}

function downloadPayload() {
    if (!RS.currentPayload) return;
    const blob = new Blob([RS.currentPayload.code || ''], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = RS.currentPayload.name || 'payload.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast(`Downloaded ${a.download}.`, 'success');
}

// ─── Shortcuts ───────────────────────────────────────────────────

const ICONS = {
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    'plus-circle': '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    key: '<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
    default: '<polygon points="5 3 19 12 5 21 5 3"/>',
};

function iconSvg(name) {
    const body = ICONS[name] || ICONS.default;
    return `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ` +
        `stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

async function loadShortcuts() {
    try {
        const data = await api(`${API}/shortcuts`);
        RS.shortcuts = data.shortcuts || [];
        renderShortcuts();
    } catch (e) {
        $('shortcuts-list').innerHTML = '<p class="rs-empty">Could not load shortcuts.</p>';
        console.error('Failed to load shortcuts:', e);
    }
}

function renderShortcuts() {
    const container = $('shortcuts-list');
    if (!RS.shortcuts.length) {
        container.innerHTML = '<p class="rs-empty">No shortcuts registered.</p>';
        return;
    }

    const groups = new Map();
    for (const sc of RS.shortcuts) {
        const cat = sc.category || 'general';
        if (!groups.has(cat)) groups.set(cat, []);
        groups.get(cat).push(sc);
    }

    let html = '';
    for (const [cat, shortcuts] of groups) {
        const catId = `sc-cat-${cat.replace(/[^a-z0-9_-]/gi, '-')}`;
        html += `<div class="rs-sc-group" role="group" aria-labelledby="${esc(catId)}">`;
        html += `<h3 class="rs-sc-category" id="${esc(catId)}">${esc(cat)}</h3>`;
        for (const sc of shortcuts) {
            html += `
                <button type="button" class="rs-sc-btn" data-shortcut="${esc(sc.id)}"
                        data-description="${esc(sc.description || '')}">
                    <span class="rs-sc-icon" aria-hidden="true">${iconSvg(sc.icon)}</span>
                    <span class="rs-sc-text">
                        <span class="rs-sc-name">${esc(sc.name)}</span>
                        <span class="rs-sc-desc">${esc(sc.description || '')}</span>
                    </span>
                </button>`;
        }
        html += '</div>';
    }

    container.innerHTML = html;
    updateShortcutState();
}

function updateShortcutState() {
    const session = RS.sessions.find((s) => s.id === RS.activeSessionId);
    const ready = Boolean(session && session.active);
    $('shortcuts-note').textContent = ready ? 'ready' : 'no session';

    for (const btn of $('shortcuts-list').querySelectorAll('.rs-sc-btn')) {
        btn.disabled = !ready;
        btn.title = ready ? (btn.dataset.description || '') : 'Select an active session first.';
    }
}

function triggerShortcut(shortcutId) {
    const shortcut = RS.shortcuts.find((s) => s.id === shortcutId);
    if (!shortcut) return;

    const session = RS.sessions.find((s) => s.id === RS.activeSessionId);
    if (!session || !session.active) {
        toast('Select an active session first.', 'error');
        return;
    }

    if (shortcut.params && shortcut.params.length) {
        RS.pendingShortcut = shortcut;
        openShortcutModal(shortcut);
    } else {
        executeShortcut(shortcut.id, {});
    }
}

function openShortcutModal(shortcut) {
    RS.pendingShortcut = shortcut;
    RS.files = {};

    $('shortcut-modal-title').textContent = shortcut.name;
    $('shortcut-modal-desc').textContent = shortcut.description || '';
    $('shortcut-error').textContent = '';

    const paramsEl = $('shortcut-modal-params');
    paramsEl.innerHTML = (shortcut.params || []).map((p) => {
        const id = `sc-param-${shortcut.id}-${p.name}`;
        const requiredMark = p.required ? '<span class="rs-req" aria-hidden="true">*</span>' : '';
        const requiredAttr = p.required ? ' required' : '';
        let control;

        if (p.type === 'file') {
            control = `
                <input type="file" id="${esc(id)}" name="${esc(p.name)}" data-param="${esc(p.name)}"${requiredAttr}>
                <span class="rs-param-hint" id="${esc(id)}-hint">Read locally and sent as base64.</span>`;
        } else if (p.type === 'textarea') {
            control = `<textarea id="${esc(id)}" name="${esc(p.name)}" placeholder="${esc(p.label || p.name)}…"${requiredAttr}></textarea>`;
        } else {
            const inputmode = p.type === 'number' ? ' inputmode="numeric"' : '';
            control = `<input type="text"${inputmode} id="${esc(id)}" name="${esc(p.name)}" autocomplete="off" spellcheck="false" placeholder="${esc(p.label || p.name)}…"${requiredAttr}>`;
        }

        return `
            <div class="rs-param">
                <label for="${esc(id)}">${esc(p.label || p.name)}${requiredMark}</label>
                ${control}
            </div>`;
    }).join('');

    paramsEl.querySelectorAll('input[type="file"]').forEach((input) => {
        input.addEventListener('change', () => handleFileSelect(input));
    });

    openModal($('shortcut-modal'), paramsEl.querySelector('input, textarea, button'));
}

function closeShortcutModal() {
    closeModal($('shortcut-modal'));
    RS.pendingShortcut = null;
    RS.files = {};
}

function handleFileSelect(input) {
    const file = input.files && input.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
        const result = String(reader.result || '');
        const base64 = result.split(',')[1] || '';
        RS.files[input.dataset.param] = { name: file.name, content: base64 };
        input.removeAttribute('aria-invalid');
        const hint = document.getElementById(`${input.id}-hint`);
        if (hint) hint.textContent = `${file.name} · ${Math.max(1, Math.round(file.size / 1024))} KB ready to send.`;
    };
    reader.onerror = () => {
        delete RS.files[input.dataset.param];
        toast('Could not read the selected file.', 'error');
    };
    reader.readAsDataURL(file);
}

async function executeShortcutWithParams() {
    const shortcut = RS.pendingShortcut;
    if (!shortcut) return;

    const errorEl = $('shortcut-error');
    errorEl.textContent = '';

    const params = {};
    let firstInvalid = null;

    for (const p of shortcut.params || []) {
        const input = $('shortcut-modal-params').querySelector(`[name="${CSS.escape(p.name)}"]`);
        if (!input) continue;
        input.removeAttribute('aria-invalid');

        if (p.type === 'file') {
            if (p.required && !RS.files[p.name]) {
                input.setAttribute('aria-invalid', 'true');
                firstInvalid = firstInvalid || input;
            }
            continue;
        }

        const value = input.value.trim();
        if (p.required && !value) {
            input.setAttribute('aria-invalid', 'true');
            firstInvalid = firstInvalid || input;
            continue;
        }
        params[p.name] = value;
    }

    if (firstInvalid) {
        errorEl.textContent = 'Fill in the required fields to run this shortcut.';
        firstInvalid.focus();
        return;
    }

    const body = {
        shortcut_id: shortcut.id,
        session_id: RS.activeSessionId,
        params,
    };
    const fileEntry = Object.values(RS.files).find(Boolean);
    if (fileEntry) body.file_data = fileEntry.content;

    const runBtn = $('btn-shortcut-run');
    runBtn.disabled = true;
    runBtn.textContent = 'RUNNING…';

    try {
        const data = await postJson(`${API}/shortcuts/execute`, body);
        closeShortcutModal();
        appendTerminalLine(
            `[${data.success ? '+' : '!'}] ${data.message || data.error || 'No response'}`,
            data.success ? 'ok' : 'err'
        );
        if (!data.success) toast(data.error || 'Shortcut failed.', 'error');
    } catch (e) {
        errorEl.textContent = e.message || 'Could not run the shortcut.';
        toast(errorEl.textContent, 'error');
    } finally {
        runBtn.disabled = false;
        runBtn.textContent = 'RUN';
    }
}

async function executeShortcut(shortcutId, params) {
    try {
        const data = await postJson(`${API}/shortcuts/execute`, {
            shortcut_id: shortcutId,
            session_id: RS.activeSessionId,
            params: params || {},
        });
        appendTerminalLine(
            `[${data.success ? '+' : '!'}] ${data.message || data.error || 'No response'}`,
            data.success ? 'ok' : 'err'
        );
        if (!data.success) toast(data.error || 'Shortcut failed.', 'error');
    } catch (e) {
        appendTerminalLine(`[!] ${e.message || 'Shortcut failed.'}`, 'err');
    }
}

// ─── Local IP ────────────────────────────────────────────────────

async function loadLocalIP() {
    try {
        const data = await api(`${API}/local_ip`);
        if (!data.ip) return;
        $('local-ip').textContent = data.ip;
        const hostInput = $('payload-host');
        if (!hostInput.value) hostInput.value = data.ip;
    } catch (e) {
        console.error('Failed to load local IP:', e);
    }
}

// ─── Wiring ──────────────────────────────────────────────────────

function bindEvents() {
    $('listener-form').addEventListener('submit', (event) => {
        event.preventDefault();
        startListener();
    });
    $('payload-form').addEventListener('submit', (event) => {
        event.preventDefault();
        generatePayloads();
    });
    $('terminal-form').addEventListener('submit', (event) => {
        event.preventDefault();
        sendCommand();
    });

    $('terminal-input').addEventListener('keydown', handleHistoryKeys);
    $('btn-clear-terminal').addEventListener('click', clearTerminal);
    $('btn-close-session').addEventListener('click', closeActiveSession);
    $('btn-stop-all').addEventListener('click', shutdownAll);

    $('listeners-list').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-stop-listener]');
        if (btn) stopListener(Number(btn.dataset.stopListener));
    });

    $('session-tabs').addEventListener('click', (event) => {
        const tab = event.target.closest('[data-session]');
        if (tab) selectSession(tab.dataset.session);
    });
    $('session-tabs').addEventListener('keydown', onTabKeydown);

    $('shortcuts-list').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-shortcut]');
        if (btn) triggerShortcut(btn.dataset.shortcut);
    });

    $('payload-list').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-payload-index]');
        if (btn) showPayload(Number(btn.dataset.payloadIndex));
    });

    $('btn-payload-modal-close').addEventListener('click', closePayloadModal);
    $('btn-copy-payload').addEventListener('click', copyPayload);
    $('btn-download-payload').addEventListener('click', downloadPayload);

    $('btn-shortcut-modal-close').addEventListener('click', closeShortcutModal);
    $('btn-shortcut-cancel').addEventListener('click', closeShortcutModal);
    $('shortcut-form').addEventListener('submit', (event) => {
        event.preventDefault();
        executeShortcutWithParams();
    });

    $('btn-confirm-ok').addEventListener('click', () => resolveConfirm(true));
    $('btn-confirm-cancel').addEventListener('click', () => resolveConfirm(false));

    for (const overlay of document.querySelectorAll('.rs-modal-overlay')) {
        overlay.addEventListener('mousedown', (event) => {
            if (event.target === overlay) dismissModal(overlay);
        });
    }
}

function init() {
    bindEvents();
    loadLocalIP();
    loadListeners();
    loadSessions();
    loadShortcuts();

    window.setInterval(() => {
        loadListeners();
        loadSessions();
        if (RS.activeSessionId) pollSessionOutput();
    }, 2000);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
