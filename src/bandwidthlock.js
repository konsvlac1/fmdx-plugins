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
