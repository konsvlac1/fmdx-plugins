// Shared by the konvlachos plugins: adds a tab to the FM-DX Setup page (/setup),
// just before "User management", and shows it like the Setup page's own tabs.
// Usage: fmdxSetupTab({ id, title, icon, onShow(box) }) -> box element or null
window.fmdxSetupTab = window.fmdxSetupTab || function ({ id, title, icon, onShow }) {
    const nav = document.querySelector('ul.nav[role="tablist"]');
    if (!nav || !document.getElementById('plugins-tab') || document.getElementById(id)) return null;
    const before = nav.querySelector('li[data-panel="users"]');
    const li = document.createElement('li');
    li.setAttribute('role', 'tab');
    li.setAttribute('data-panel', id);
    li.setAttribute('tabindex', '0');
    li.innerHTML = `<a href="#" role="tab" tabindex="-1" aria-controls="${id}"><i class="fa-solid fa-fw ${icon}"></i> ${title}</a>`;
    nav.insertBefore(li, before || null);
    const tab = document.createElement('div');
    tab.className = 'panel-full m-0 tab-content no-bg';
    tab.id = id;
    tab.setAttribute('role', 'tabpanel');
    tab.style.display = 'none';
    tab.innerHTML = `<h2>${title}</h2><div class="panel-100 p-bottom-20"><div class="kv-box"></div></div>`;
    document.getElementById('plugins-tab').parentNode.appendChild(tab);
    const box = tab.querySelector('.kv-box');
    let filled = false;
    const show = () => {
        filled = true;
        nav.querySelectorAll('li').forEach(x => { x.classList.remove('active'); x.setAttribute('aria-selected', 'false'); });
        li.classList.add('active'); li.setAttribute('aria-selected', 'true');
        history.replaceState(null, '', '#' + id);
        document.querySelectorAll('.tab-content').forEach(x => { x.style.display = 'none'; });
        tab.style.display = 'block';            // the Setup stylesheet hides tabs by default
        onShow(box);
    };
    li.addEventListener('click', e => { e.preventDefault(); show(); });
    li.addEventListener('keydown', e => { if (e.key === 'Enter') show(); });
    window.addEventListener('hashchange', () => { if (location.hash === '#' + id) show(); });
    // Direct link (/setup#id): the Setup page shows its own first tab while it starts, which
    // can take a while with many plugins, so keep selecting ours until the page has settled.
    if (location.hash === '#' + id) {
        let n = 0;
        // (the Setup page may make our tab visible itself without filling it, so fill it once in any case)
        const t = setInterval(() => { if (!tab.offsetParent || !filled) show(); else if (++n > 6) clearInterval(t); }, 300);
        setTimeout(() => clearInterval(t), 20000);
        window.addEventListener('load', () => setTimeout(() => { if (location.hash === '#' + id && !tab.offsetParent) show(); }, 300));
    }
    if (!document.getElementById('kv-style')) {
        const st = document.createElement('style');
        st.id = 'kv-style';
        st.textContent = `
.kv-box { text-align: left; font-size: 14px; max-width: 980px; margin: 0 auto; }
.kv-box h3 { margin: 18px 0 8px; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; opacity: .8; }
.kv-box .kv-sub { opacity: .75; margin: 0 0 12px; }
.kv-box table { width: 100%; border-collapse: collapse; font-size: 13px; }
.kv-box th { text-align: left; font-weight: 600; opacity: .8; padding: 6px; cursor: pointer; white-space: nowrap; }
.kv-box td { padding: 5px 6px; border-top: 1px solid rgba(255,255,255,.1); vertical-align: top; }
.kv-box button { width: auto !important; height: auto !important; min-width: 0 !important; margin: 0 6px 6px 0 !important;
  padding: 7px 14px !important; border-radius: 10px !important; cursor: pointer; font-size: 13px !important;
  background: var(--color-2, #333) !important; color: var(--color-text, #fff) !important; border: 1px solid transparent !important; }
.kv-box button.kv-on { background: var(--color-4, #5a5) !important; color: var(--color-main, #000) !important; font-weight: 700; }
.kv-box input[type=search] { width: 260px; max-width: 100%; padding: 7px 12px; border-radius: 10px; border: 0; margin: 0 8px 8px 0; }
.kv-box .kv-cards { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 6px; }
.kv-box .kv-card { background: rgba(255,255,255,.06); border-radius: 12px; padding: 10px 14px; min-width: 120px; }
.kv-box .kv-card b { display: block; font-size: 22px; }
.kv-box .kv-bars { display: flex; align-items: flex-end; gap: 3px; height: 110px; padding-top: 6px; }
.kv-box .kv-bar { flex: 1; background: var(--color-4, #5a5); border-radius: 3px 3px 0 0; min-height: 2px; position: relative; }
.kv-box .kv-axis { display: flex; gap: 3px; font-size: 10px; opacity: .7; }
.kv-box .kv-axis span { flex: 1; text-align: center; }
.kv-box .kv-hbar { height: 8px; background: var(--color-4, #5a5); border-radius: 4px; }
.kv-box .kv-empty { opacity: .6; }`;
        document.head.appendChild(st);
    }
    return box;
};
window.fmdxEsc = window.fmdxEsc || (s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
window.fmdxApi = window.fmdxApi || (async (method, url) => {
    const r = await fetch(url, { method, credentials: 'same-origin' });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
    return r.json();
});
// Bandwidth Lock (page part):
//   - main page: for logged-out visitors the bandwidth control is greyed out and can't be used
//     (the server drops bandwidth commands from them too - this is the visible half)
//   - Setup page: a "Bandwidth Lock" tab with an On/Off switch
(function () {
    'use strict';
    const esc = window.fmdxEsc, api = window.fmdxApi;

    // ---------- main page ----------
    function mainPage() {
        if (document.getElementById('plugins-tab')) return;          // not on the Setup page
        let locked = false;
        if (!document.getElementById('bwlock-style')) {
            const st = document.createElement('style');
            st.id = 'bwlock-style';
            // pointer-events:none stops the dropdown from opening; the current value still shows
            st.textContent = 'html.bwlock-locked .data-bw{opacity:.4;pointer-events:none;filter:grayscale(1);cursor:not-allowed}';
            document.head.appendChild(st);
        }
        function apply() {
            document.documentElement.classList.toggle('bwlock-locked', locked);
            if (locked) document.querySelectorAll('.data-bw').forEach(el => { el.title = '🔒 Log in to change the bandwidth'; });
        }
        async function check() {
            try {
                const s = await fetch('/bandwidthlock/status', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json());
                locked = !!s.locked;
            } catch (_) { /* leave as is */ }
            apply();
        }
        check();
        // the bandwidth dropdown is in the page from the start, but give the title a few tries in case
        // the control is re-rendered just after load
        let n = 0; const t = setInterval(() => { apply(); if (++n > 6) clearInterval(t); }, 500);
        // keep bandwidth commands from even leaving the browser while locked (the server drops them anyway)
        const guard = () => {
            if (typeof socket === 'undefined' || !socket || typeof socket.send !== 'function' || socket._bwlGuarded) return;
            const orig = socket.send;
            socket.send = function (data) {
                try { if (locked && typeof data === 'string' && /^[FW]/.test(data)) return; } catch (_) { /* fail open */ }
                return orig.apply(this, arguments);
            };
            socket._bwlGuarded = true;
        };
        guard(); setInterval(guard, 3000);                           // re-attach after a socket reconnect
    }

    // ---------- Setup page ----------
    async function load(box) {
        let a;
        try { a = await api('GET', '/bandwidthlock/admin'); } catch (e) { box.innerHTML = `<div class="kv-empty">Could not load Bandwidth Lock (${esc(e.message)}).</div>`; return; }
        const s = a.settings;
        const hookNote = a.hookInstalled ? '' :
            `<p style="color:#f66"><b>One more step is needed:</b> Bandwidth Lock uses the same single line in <code>server/index.js</code> as Fair Tuner Sharing.
               Open <b>Setup → Fair Tuner Sharing</b> and press <b>🔧 Fix it now</b> (or run <code>install.js</code>), then restart FM-DX.</p>`;
        const bwNote = a.bwSwitch ? '' :
            `<p style="color:#fc6"><b>Note:</b> Bandwidth switching is currently <b>off for everyone</b> in the main FM-DX settings, so there is nothing to lock.
               Turn bandwidth switching on first; then this plugin limits it to logged-in users.</p>`;
        box.innerHTML = hookNote + bwNote + `<p class="kv-sub">When on, only logged-in users (tuner password or admin) can change the IF bandwidth.
              Public listeners keep tuning, but the bandwidth control is greyed out for them and any bandwidth command is ignored —
              so nobody can leave the tuner on a narrow filter during an opening.</p>
            <div><button data-set="enabled" data-val="true" class="${s.enabled ? 'kv-on' : ''}">🔒 On</button>
                 <button data-set="enabled" data-val="false" class="${s.enabled ? '' : 'kv-on'}">Off</button></div>
            <h3>Since the last restart</h3>
            <div class="kv-cards"><div class="kv-card"><b>${a.stats.blocked}</b>bandwidth changes blocked</div></div>`;
    }

    function setupPage() {
        let wired = false;
        window.fmdxSetupTab({ id: 'bandwidthlock', title: 'Bandwidth Lock', icon: 'fa-lock', onShow: box => {
            if (!wired) {
                wired = true;
                box.addEventListener('click', e => {
                    const b = e.target.closest('button[data-set]');
                    if (!b) return;
                    e.preventDefault();
                    api('POST', `/bandwidthlock/settings?enabled=${encodeURIComponent(b.dataset.val)}`).then(() => load(box)).catch(err => alert('Bandwidth Lock: ' + err.message));
                });
            }
            load(box);
        } });
    }

    function start() { setupPage(); mainPage(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
