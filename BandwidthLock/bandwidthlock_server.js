// Bandwidth Lock (server part): the IF bandwidth control (the F/W commands) becomes available only
// to logged-in users (tuner password or admin). Public listeners keep tuning, but they can't change
// the bandwidth - so nobody can park the tuner on a narrow filter (e.g. 72 kHz) during an opening.
//
// It needs the same small "plugin command filter" line in server/index.js that Fair Tuner Sharing
// uses (install.js adds it; the "Fix it now" button in Setup -> Fair Tuner Sharing adds it too).
// Settings: plugins_configs/bandwidthlock.json
// Public: GET /bandwidthlock/status   Admin: GET /bandwidthlock/admin, POST /bandwidthlock/settings
const fs = require('fs');
const path = require('path');
const router = require('../../server/endpoints');
const { logInfo } = require('../../server/console');
let getServerConfig = () => ({});
try { getServerConfig = require('../../server/plugins_api').getServerConfig; } catch (_) { /* older server */ }

const CONF = path.join(__dirname, '../../plugins_configs/bandwidthlock.json');
const DEFAULTS = { enabled: true };
let conf = { ...DEFAULTS };
try { conf = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONF, 'utf8')) }; } catch (_) { saveConf(); }
function saveConf() { try { fs.mkdirSync(path.dirname(CONF), { recursive: true }); fs.writeFileSync(CONF, JSON.stringify(conf, null, 2)); } catch (_) { /* ignore */ } }

const stats = { since: Date.now(), blocked: 0 };

// A session may change the bandwidth if it is tuner- or admin-authenticated.
const mayChange = request => !!(request && request.session && (request.session.isAdminAuthenticated || request.session.isTuneAuthenticated));

// Command filter: drop bandwidth commands (F = auto/preset, W = manual kHz) from sessions that are
// not logged in. 'w' lock toggles are lower-case, so they are not matched. Everything else passes.
function filter({ request, command }) {
    if (!conf.enabled) return true;
    if (typeof command !== 'string' || !/^[FW]/.test(command)) return true;   // not a bandwidth command
    if (mayChange(request)) return true;                                       // logged in: allowed
    stats.blocked++;
    return false;                                                             // public: dropped
}
global.fmdxCommandFilters = global.fmdxCommandFilters || [];
global.fmdxCommandFilters.push(filter);

// The command-filter line (shared with Fair Tuner Sharing) must exist in server/index.js, otherwise
// filters are never consulted and this plugin does nothing.
function hookInstalled() {
    try { return fs.readFileSync(path.join(__dirname, '../../server/index.js'), 'utf8').includes('global.fmdxCommandFilters'); } catch (_) { return false; }
}

router.get('/bandwidthlock/status', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ enabled: conf.enabled, locked: conf.enabled && !mayChange(req) });
});

function admin(req, res, next) {
    if (req.session && req.session.isAdminAuthenticated) return next();
    res.status(403).json({ error: 'admin login required' });
}

router.get('/bandwidthlock/admin', admin, (req, res) => {
    const cfg = getServerConfig() || {};
    res.json({ settings: conf, stats, hookInstalled: hookInstalled(), bwSwitch: cfg.bwSwitch !== false });
});

router.post('/bandwidthlock/settings', admin, (req, res) => {
    if (req.query.enabled !== undefined) { conf.enabled = req.query.enabled === 'true'; saveConf(); }
    res.json({ settings: conf });
});

logInfo(`[Bandwidth Lock] active: ${conf.enabled ? 'on - bandwidth is login-only' : 'off'}${hookInstalled() ? '' : ' - WARNING: the plugin command filter line is missing in server/index.js; run install.js (or press "Fix it now" in Setup -> Fair Tuner Sharing), then restart'}`);

module.exports = { _test: { filter, setConf: c => { conf = { ...conf, ...c }; }, stats } };
