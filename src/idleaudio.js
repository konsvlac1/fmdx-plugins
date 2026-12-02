// Idle Audio (page part): adds an "Idle Audio" tab to the FM-DX Setup page (admins only)
// showing whether the audio encoder is running or paused, the current listener count, an
// On/Off switch and the idle delay. There is nothing on the main page — the plugin works
// entirely on the server; this is just its control panel.
(function () {
    'use strict';
    const esc = window.fmdxEsc, api = window.fmdxApi;
    if (!document.getElementById('plugins-tab')) return;          // only on the Setup page

    const IDLE_CHOICES = [10, 30, 60, 120, 300];

    async function load(box) {
        let a;
        try { a = await api('GET', '/idleaudio/admin'); }
        catch (e) { box.innerHTML = `<div class="kv-empty">Could not load Idle Audio (${esc(e.message)}).</div>`; return; }
        const s = a.settings, st = a.state || {};
        const unsupported = !a.supported
            ? `<p style="color:#fc6"><b>Not active here:</b> Idle Audio needs Linux and the FM-DX audio stream. It is staying dormant on <code>${esc(st.platform || '?')}</code> and changes nothing.</p>`
            : '';
        const stateLine = !a.supported ? '—'
            : st.paused ? '<b style="color:#fc6">PAUSED</b> (no listeners — encoder stopped, CPU freed)'
            : '<b style="color:#6c6">RUNNING</b>';
        box.innerHTML = unsupported + `
            <p class="kv-sub">Pauses the FFmpeg audio encoder when no one is listening and resumes it instantly when someone connects.
               Only the audio encoder is affected — tuning, RDS and the website keep working. The sound card stays open, so resume is glitch-free.</p>
            <div class="kv-cards">
              <div class="kv-card"><span>Encoder</span><b style="font-size:16px">${stateLine}</b></div>
              <div class="kv-card"><span>Listeners now</span><b>${st.listeners == null ? '?' : esc(st.listeners)}</b></div>
              <div class="kv-card"><span>Idle delay</span><b>${esc(s.idleSeconds)}s</b></div>
            </div>
            <h3>Switch</h3>
            <button data-act="toggle" class="${s.enabled ? 'kv-on' : ''}">${s.enabled ? 'On' : 'Off'}</button>
            <span class="kv-sub">${s.enabled ? 'Audio will pause after the idle delay with no listeners.' : 'Encoder always runs (never paused).'}</span>
            <h3>Idle delay before pausing</h3>
            <div>${IDLE_CHOICES.map(n => `<button data-idle="${n}" class="${Number(s.idleSeconds) === n ? 'kv-on' : ''}">${n}s</button>`).join('')}</div>
            <p class="kv-sub">How long the stream must have zero listeners before the encoder is paused.</p>`;

        box.querySelector('[data-act="toggle"]').onclick = async () => { try { await api('POST', '/idleaudio/toggle'); } catch (e) { alert(e.message); } load(box); };
        box.querySelectorAll('[data-idle]').forEach(b => b.onclick = async () => { try { await api('POST', '/idleaudio/idle?seconds=' + b.getAttribute('data-idle')); } catch (e) { alert(e.message); } load(box); });
    }

    function init() { window.fmdxSetupTab && window.fmdxSetupTab({ id: 'idleaudio-setup', title: 'Idle Audio', icon: 'fa-pause', onShow: load }); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
