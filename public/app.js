import { shrinkVideo, canShrink, shrinkFast, canShrinkFast } from './shrink.js';
import { loadModel, loadVideo, analyzeVideo, keepAwake, DrawingUtils, PoseLandmarker } from './analyze.js';
const APP_BUILD = '2026-12-22.9'; // shown under the video box, so anyone can tell which version of the page they have

const app = document.getElementById('app');

// ---------- tiny helpers ----------
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
// Google Material Symbols icon (the font turns the name into a glyph)
const ic = (name, cls = '') => h('span', { class: 'ms ' + cls, 'aria-hidden': 'true' }, name);
// ---------- connection check ----------
// When requests come back slowly or fail, the lag is the person's own Wi-Fi or signal, not the app. Say so.
const netw = { times: [], fails: 0, upSlow: false, hideUntil: 0 };
function netSample(ms, ok) {
  if (ok) { netw.fails = 0; netw.times.push(ms); if (netw.times.length > 4) netw.times.shift(); if (ms < 1200) netw.upSlow = false; }
  else netw.fails++;
  netBar();
}
function netState() {
  const c = navigator.connection || {};
  if (navigator.onLine === false || netw.fails >= 2) return 'offline';
  const t = [...netw.times].sort((a, b) => a - b), med = t.length >= 2 ? t[Math.floor(t.length / 2)] : 0;
  if (med > 1800 || netw.upSlow || /^(slow-)?2g$/.test(c.effectiveType || '') || (c.rtt && c.rtt > 1500)) return 'slow';
  return 'ok';
}
function netBar() {
  const st = netState();
  let bar = document.getElementById('netbar');
  if (st === 'ok' || Date.now() < netw.hideUntil) return bar?.remove();
  const text = st === 'offline' ? 'You look offline. Check your Wi-Fi or mobile data. Nothing you do is saved until it is back.'
    : 'Your Wi-Fi or signal is weak. The lag is your connection, not the app. Move closer to the router, or switch to mobile data.';
  if (!bar) { bar = h('div', { id: 'netbar', class: 'netbar', role: 'status' }); document.body.append(bar); }
  bar.replaceChildren(ic(st === 'offline' ? 'wifi_off' : 'network_check'), h('span', {}, text), h('button', { class: 'ghost icon', 'aria-label': 'Dismiss', onclick: () => { netw.hideUntil = Date.now() + 10 * 60000; bar.remove(); } }, ic('close', 'sm')));
}
// a tiny ping every 20 seconds while the app is open, so a bad connection is noticed even when you are not tapping anything
async function netPing() {
  if (document.hidden) return;
  const t0 = performance.now();
  try { await fetch('/api/status', { cache: 'no-store' }); netSample(performance.now() - t0, true); } catch { netSample(0, false); }
}
setInterval(netPing, 20000);
addEventListener('online', () => { netw.fails = 0; netPing(); }); addEventListener('offline', netBar);
const api = async (path, opts = {}) => {
  const t0 = performance.now();
  let r;
  try { r = await fetch(path, { credentials: 'same-origin', ...opts }); } catch (e) { netSample(0, false); throw e; }
  if (!opts.method || opts.method === 'GET') netSample(performance.now() - t0, true);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const err = new Error(body.error || 'Request failed'); err.status = r.status; throw err; }
  return body;
};
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const localDay = (plus = 0) => { const d = new Date(); d.setDate(d.getDate() + plus); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const inviteToken = new URLSearchParams(location.search).get('invite');
const clearInvite = () => history.replaceState(null, '', location.pathname);
function toast(msg, icon = 'info') { const t = h('div', { class: 'toast' }, ic(icon), h('span', {}, msg)); document.body.append(t); setTimeout(() => t.remove(), 4200); }
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60); if (hr < 24) return `${hr} h ago`;
  return `${Math.round(hr / 24)} d ago`;
}

// dark / light switch. Dark is the default; the choice is remembered.
// ---------- notifications: "video to review" on the phone, even when the app is closed ----------
const isIOSDev = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
async function pushSub() { try { if (!pushSupported()) return null; const reg = await navigator.serviceWorker.getRegistration('/'); return reg ? await reg.pushManager.getSubscription() : null; } catch { return null; } }
const IOS_HOME_HINT = 'On an iPhone: tap the Share button, choose Add to Home Screen, then open One More from your Home Screen and turn notifications on there. Apple only allows notifications for apps on the Home Screen.';
async function turnOnPush() {
  if (isIOSDev() && !isStandalone()) { toast(IOS_HOME_HINT, 'ios_share'); return false; }
  if (!pushSupported()) { toast('This browser cannot show notifications.', 'notifications_off'); return false; }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Notifications are blocked. Allow them for this site in your browser or phone settings.', 'notifications_off'); return false; }
    const { key } = await api('/api/push/key');
    if (!key) { toast('Notifications are not switched on for this app yet.', 'notifications_off'); return false; }
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
    await post('/api/push/subscribe', sub.toJSON());
    toast('Notifications are on. You get a message when a friend posts a video to review.', 'notifications_active');
    return true;
  } catch (e) { toast('Could not turn notifications on: ' + (e.message || e), 'error'); return false; }
}
async function turnOffPush() {
  try { const s = await pushSub(); if (s) { await post('/api/push/unsubscribe', { endpoint: s.endpoint }); await s.unsubscribe(); } } catch { /* already gone */ }
  toast('Notifications are off.', 'notifications_off');
}
function notifyButton() {
  const b = h('button', { class: 'ghost icon', title: 'Notifications when a friend posts a video', 'aria-label': 'Notifications' }, ic('notifications', 'sm'));
  const paint = async () => { const on = !!(await pushSub()) && typeof Notification !== 'undefined' && Notification.permission === 'granted'; b.replaceChildren(ic(on ? 'notifications_active' : 'notifications', 'sm')); b.dataset.on = on ? '1' : ''; renderNotify(); };
  b.onclick = async () => { if (b.dataset.on) await turnOffPush(); else await turnOnPush(); paint(); };
  paint();
  return b;
}
// a short card on the home page until they are switched on (or they say no thanks)
async function renderNotify() {
  const box = document.getElementById('notify'); if (!box) return;
  let hidden = false; try { hidden = localStorage.getItem('om.notifyNo') === '1'; } catch { /* private mode */ }
  const on = !!(await pushSub()) && typeof Notification !== 'undefined' && Notification.permission === 'granted';
  if (on || hidden || (!pushSupported() && !isIOSDev())) return box.replaceChildren();
  box.replaceChildren(h('div', { class: 'card', style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' }, ic('notifications_active'),
    h('div', { style: 'flex:1;min-width:200px' }, h('b', {}, 'Get a message when a friend posts'), h('div', { class: 'mute' }, isIOSDev() && !isStandalone() ? 'Add One More to your Home Screen first (Share, Add to Home Screen). Then turn notifications on from there.' : 'So you can review their video quickly, even when the app is closed.')),
    h('button', { onclick: async () => { if (await turnOnPush()) renderNotify(); } }, 'Turn on'),
    h('button', { class: 'ghost', onclick: () => { try { localStorage.setItem('om.notifyNo', '1'); } catch { /* private mode */ } box.replaceChildren(); } }, 'No thanks')));
}

function themeButton() {
  const light = () => document.documentElement.dataset.theme === 'light';
  const b = h('button', { class: 'ghost icon', title: 'Switch between dark and light', 'aria-label': 'Switch between dark and light' }, ic(light() ? 'dark_mode' : 'light_mode', 'sm'));
  b.onclick = () => {
    const t = light() ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('theme', t); } catch { /* private mode */ }
    b.replaceChildren(ic(t === 'light' ? 'dark_mode' : 'light_mode', 'sm'));
  };
  return b;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const rewardText = (r) => [r.keys && `${r.keys} key${r.keys > 1 ? 's' : ''}`, r.gems && `${r.gems} gems`, r.passes && `${r.passes} rest pass${r.passes > 1 ? 'es' : ''}`, r.title && `the title "${r.title}"`].filter(Boolean).join(', ');

// ---------- your own copy of each video, on this device only ----------
const localDB = () => new Promise((ok, no) => { const q = indexedDB.open('onemore-videos', 1); q.onupgradeneeded = () => q.result.createObjectStore('v'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
async function localPut(id, blob) { try { const d = await localDB(); await new Promise((ok, no) => { const t = d.transaction('v', 'readwrite'); t.objectStore('v').put(blob, String(id)); t.oncomplete = ok; t.onerror = () => no(t.error); }); return true; } catch { return false; } }
async function localGet(id) { try { const d = await localDB(); return await new Promise((ok) => { const q = d.transaction('v').objectStore('v').get(String(id)); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); }); } catch { return null; } }

// ---------- human check for public sign-up (a small puzzle the browser solves, no third party) ----------
async function solvePuzzle({ c, bits }) {
  const te = new TextEncoder();
  const ok = (d) => { let n = 0; for (const b of d) { if (b === 0) { n += 8; continue; } n += Math.clz32(b) - 24; break; } return n >= bits; };
  for (let base = 0; ; base += 600) {
    const hashes = await Promise.all(Array.from({ length: 600 }, (_, i) => crypto.subtle.digest('SHA-256', te.encode(`${c}:${base + i}`))));
    for (let i = 0; i < hashes.length; i++) if (ok(new Uint8Array(hashes[i]))) return { c, n: base + i };
  }
}

// ---------- auth screen + landing ----------
const fact = (k, title, text) => h('div', {}, k.length > 2 ? ic(k) : h('div', { class: 'k' }, k), h('div', {}, h('h3', {}, title), h('p', {}, text)));

async function showAuth() {
  let mode = inviteToken ? 'join' : 'login';
  let inviter = null, inviteCrew = null;
  if (inviteToken) { try { const iv = await api('/api/invite/' + inviteToken); inviter = iv.inviter; inviteCrew = iv.crew; } catch (e) { inviter = null; } }
  let status = {};
  try { status = await api('/api/status'); } catch { /* older self-hosted server */ }
  const msg = h('div', { class: 'err' });
  const name = h('input', { type: 'text', autocomplete: 'username', maxlength: 20 });
  const pin = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'current-password', maxlength: 12 });
  const setup = h('input', { type: 'password', autocomplete: 'off' });
  const setupWrap = h('div', { style: 'display:none' }, h('label', {}, 'Setup code (set by whoever deployed this app)'), setup);
  const trap = h('input', { type: 'text', name: 'website', tabindex: -1, autocomplete: 'off', 'aria-hidden': 'true', style: 'position:absolute;left:-5000px;opacity:0;height:0;width:0' });
  const go = h('button', { style: 'width:100%' }, 'Log in');
  const tLogin = h('button', {}, 'Log in');
  const tJoin = h('button', {}, 'Sign up');
  const setMode = (m) => {
    mode = m; tLogin.className = m === 'login' ? 'on' : ''; tJoin.className = m === 'join' ? 'on' : '';
    setupWrap.style.display = m === 'join' && status.needsSetupCode && !inviteToken ? '' : 'none';
    go.textContent = m === 'join' ? 'Create account' : 'Log in'; msg.textContent = '';
  };
  tLogin.onclick = () => setMode('login'); tJoin.onclick = () => setMode('join');
  const submit = async () => {
    msg.textContent = ''; go.disabled = true;
    try {
      let human = {};
      if (mode === 'join' && !inviteToken && !status.firstRun && status.open) {
        go.textContent = 'Checking that you are human...';
        const t0 = performance.now(), puzzle = await api('/api/challenge');
        const answer = await solvePuzzle(puzzle);
        await new Promise((r) => setTimeout(r, Math.max(0, 1300 - (performance.now() - t0)))); // the server wants at least a second to pass
        human = { ...answer, website: trap.value };
      }
      await post(mode === 'join' ? '/api/signup' : '/api/login', { name: name.value, pin: pin.value, invite: mode === 'join' ? inviteToken : undefined, setup: setup.value, ...human });
      boot();
    } catch (e) { msg.textContent = e.message; } finally { go.disabled = false; go.textContent = mode === 'join' ? 'Create account' : 'Log in'; }
  };
  go.onclick = submit;
  pin.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
  const authCard = h('div', { class: 'auth', id: 'join' },
    inviteToken ? h('div', { class: 'card invite' }, ic('group_add'), h('div', {}, inviter ? (inviteCrew ? `${inviter} invited you to the group "${inviteCrew}". Sign up (or log in) and you will be friends with everyone in it.` : `${inviter} invited you. Sign up (or log in) and you will be friends.`) : 'This invite link is expired or was already used.')) : null,
    h('div', { class: 'tabs' }, tLogin, tJoin),
    h('div', { class: 'card' }, h('label', {}, 'Name'), name, h('label', {}, 'PIN (4-12 digits)'), pin, setupWrap, trap, msg, go),
    inviteToken ? null : h('p', { class: 'mute', style: 'margin-top:12px' }, status.open ? 'Free for everyone. To see a friend\'s videos and streak, connect with them through an invite link.' : 'Sign-up is by invite link from a friend.'));

  app.replaceChildren(h('div', { class: 'landing' },
    h('div', { class: 'lnav' }, h('div', { class: 'brand' }, h('img', { src: '/icon.svg', class: 'logo', alt: '' }), 'One More'),
      h('div', { class: 'row' }, themeButton(), h('a', { class: 'btn', href: '#join', style: 'min-height:38px;padding:7px 16px;font-size:15px' }, inviteToken ? 'Join' : 'Log in'))),
    h('section', { class: 'hero' },
      h('h1', {}, inviter ? `${inviter} is doing one more push-up than yesterday. Join in.` : 'One more push-up than yesterday. With friends.'),
      h('p', { class: 'lead' }, 'Day 1 is one push-up, day 2 is two. Film your set, the app counts the reps, and your friends see whether you showed up.'),
      h('a', { class: 'btn cta', href: '#join' }, inviter ? `Join ${inviter}` : inviteToken ? 'Join your friend' : 'Start your streak', ic('arrow_forward'))),
    authCard,

    h('h2', {}, 'How it works'),
    h('div', { class: 'facts' },
      fact('1', 'Film a set', 'Prop your phone up with your whole body in frame. From the side works best.'),
      fact('2', 'The app counts', 'A pose-detection model tracks your elbows and counts each rep on your own device.'),
      fact('3', 'Post it', 'Your friends see the video and your streak. Miss a day and it starts over.')),

    h('h2', {}, 'The target goes up by one'),
    h('p', { class: 'sec-sub' }, 'Day 30 is 30 push-ups. Day 100 is 100.'),
    h('div', { class: 'ladder' }, ...[1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30].map((n) => h('div', { class: 'rung' }, h('div', { class: 'bar-v', style: `height:${Math.max(8, Math.round((n / 30) * 120))}px` }), h('div', { class: 'nn' }, n), h('div', { class: 'd' }, 'day ' + n)))),

    h('h2', {}, 'What you earn'),
    h('div', { class: 'facts' },
      fact('key', 'A key for every finished day', 'You keep it even if you delete the video later.'),
      fact('inventory_2', 'One key opens a chest', 'The chest is a roulette. You win gems, keys, a title or a rest pass.'),
      fact('bedtime', 'Rest pass for a sick day', 'A rare slice of the wheel (4%), or buy a day off in the shop. Your streak survives and the target stays put.'),
      fact('workspace_premium', 'Titles with powers', 'Win titles from chests. Wear one and use its power once a day: an easier day, more gems from quests, a free key or a free dare for a friend.'),
      fact('emoji_events', 'Achievements with rewards', '35 of them: streaks up to a full year, total push-ups, a hundred in one day, quests, friends and groups. The hard ones pay a lot.'),
      fact('task_alt', 'Daily quests', 'Five new push-up styles every day, from easy to brutal. Film one, a friend checks it, you earn gems, and the two hardest pay keys. Do as many as you like.'),
      fact('groups', 'Groups of friends', 'Make as many groups as you want, like gym mates and work. See each group\'s streaks on its own.')),

    h('h2', {}, 'Private and free'),
    h('div', { class: 'facts' },
      fact('lock', 'Private by design', 'Anyone can sign up, but only friends you connect with by invite link can see your streak and videos. After a friend has reviewed a video, the cloud copy is deleted and the original stays on your own device.'),
      fact('how_to_reg', 'Friends keep it honest', 'The app counts your push-ups and they count at once. For 24 hours a friend can watch the video and report it, but they have to say why, and the app checks the reason. Knees on the floor? That is a good reason.'),
      fact('redeem', 'Gem shop', 'Spend gems to dare a friend with extra push-ups or a harder style on video, or to buy yourself a day off.'),
      fact('3d_rotation', 'Any camera angle', 'The count uses the 3D angle of your elbows, so the side or a slight angle both work.'),
      fact('code', 'Open source', 'No ads, no subscription. Run your own copy if you like.')),

    h('div', { class: 'final' }, h('h2', {}, 'Ready for day 1?'), h('p', { class: 'lead', style: 'margin-top:6px' }, 'It takes one push-up to start.'),
      h('a', { class: 'btn cta', href: '#join' }, 'Create your account', ic('arrow_forward'))),
    h('footer', { class: 'foot' }, 'One More · ', h('a', { href: 'https://github.com/jakubkrizan/pushup-streak', target: '_blank', rel: 'noopener' }, 'Source on GitHub'), ' · Pose detection by MediaPipe')));
  setMode(mode);
}

// ---------- main screen ----------
let state = null;
let analysis = null; // { file, result, duration, frames }

async function boot() {
  try { await api('/api/me'); } catch { return showAuth(); }
  if (inviteToken) {
    try { const r = await post('/api/invite/accept', { token: inviteToken }); setTimeout(() => toast(r.crew ? `You joined "${r.crew}" and are now friends with ${r.friend} and the group.` : `You and ${r.friend} are now friends.`, 'handshake'), 300); }
    catch (e) { if (!/already used|expired|own invite/.test(e.message) || /own invite/.test(e.message)) setTimeout(() => toast(e.message, 'error'), 300); }
    clearInvite();
  }
  await refresh(true);
}

// back from a notification (or any other app): look for new videos to review
let lastLook = Date.now();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state && state.me && Date.now() - lastLook > 15000) { lastLook = Date.now(); refresh().catch(() => {}); } });
async function refresh(first) {
  state = await api('/api/state?today=' + localDay());
  if (first) renderShell();
  renderToday(); renderQuests(); renderReview(); renderAch(); renderCrown(); renderGroups(); renderCrew(); renderBoard(); renderFeed(); renderShop(); renderTitles();
}

// A pick list in the style of the app instead of the browser's own one. options = [[value, label], ...]; read .value, listen for 'change'.
function dd(options, init, mode) {
  let value = init !== undefined ? init : options[0]?.[0];
  const label = h('span', { class: 'ddv' });
  const btn = h('button', { type: 'button', class: 'dd', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, label, ic('expand_more', 'sm'));
  const root = h('div', { class: 'ddwrap' + (mode === 'inline' ? ' inline' : '') }, btn);
  const paint = () => { label.textContent = (options.find((o) => o[0] === value) || [])[1] || 'Choose'; };
  let menu = null;
  const close = () => {
    if (!menu) return;
    menu.remove(); menu = null; btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', close);
  };
  const outside = (e) => { if (menu && !menu.contains(e.target) && !btn.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); } };
  btn.onclick = () => {
    if (menu) return close();
    menu = h('div', { class: 'ddmenu', role: 'listbox' }, ...options.map(([v, t]) => h('button', { type: 'button', class: 'ddopt' + (v === value ? ' on' : ''), role: 'option', 'aria-selected': String(v === value),
      onclick: () => { value = v; paint(); close(); root.dispatchEvent(new Event('change')); } }, h('span', {}, t), v === value ? ic('check', 'sm') : null)));
    document.body.append(menu);
    const r = btn.getBoundingClientRect(), mh = Math.min(menu.scrollHeight, 280), room = window.innerHeight - r.bottom - 12;
    menu.style.width = Math.max(r.width, 180) + 'px';
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 180) - 8)) + 'px';
    if (room >= mh || room >= r.top) { menu.style.top = r.bottom + 6 + 'px'; menu.style.maxHeight = Math.max(120, room) + 'px'; }
    else { menu.style.bottom = window.innerHeight - r.top + 6 + 'px'; menu.style.maxHeight = Math.max(120, r.top - 12) + 'px'; }
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true); window.addEventListener('resize', close);
    menu.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  Object.defineProperty(root, 'value', { get: () => value });
  paint();
  return root;
}

function renderShell() {
  app.replaceChildren(
    h('header', { class: 'top' }, h('div', { class: 'brand' }, h('img', { src: '/icon.svg', class: 'logo', alt: '' }), 'One More'),
      h('div', { class: 'row' }, h('button', { class: 'ghost', title: 'Change your name (once a day)', onclick: renameMe }, state.me, ic('edit', 'sm')), notifyButton(), themeButton(),
        h('button', { class: 'ghost icon', title: 'Log out', 'aria-label': 'Log out', onclick: async () => { await api('/api/logout', { method: 'POST' }); showAuth(); } }, ic('logout', 'sm')))),
    h('div', { class: 'shell' }, sideMenu(),
      h('main', { class: 'views' },
        h('section', { 'data-view': 'home' }, h('div', { id: 'today' }), h('div', { id: 'wallet', class: 'wallet' }), h('div', { id: 'notify' }), h('div', { id: 'review' }),
          h('h2', {}, 'Post today\'s push-ups'), h('div', { id: 'uploader' })),
        h('section', { 'data-view': 'quests' }, h('div', { id: 'quests' })),
        h('section', { 'data-view': 'friends' },
          h('div', { class: 'row between' }, h('h2', { style: 'margin:0' }, 'Friends'), h('button', { class: 'ghost', onclick: makeInvite }, ic('person_add', 'sm'), 'Invite')),
          h('div', { id: 'crown' }), h('div', { id: 'groups' }), h('div', { id: 'invite' }), h('div', { id: 'board' }), h('h3', { style: 'margin:22px 0 4px' }, 'Everyone'), h('div', { id: 'crew', class: 'list' })),
        h('section', { 'data-view': 'shop' }, h('div', { id: 'titles' }), h('h2', {}, 'Gem shop'), h('div', { id: 'shopgroups' }), h('div', { id: 'shop' })),
        h('section', { 'data-view': 'ach' }, h('h2', {}, 'Achievements'), h('div', { id: 'ach', class: 'list' }), h('div', { id: 'achmore' })),
        h('section', { 'data-view': 'feed' }, h('h2', {}, 'Feed'), h('div', { id: 'feed' })))));
  show(view);
  renderUploader();
}

// ---------- navigation: side menu on wide screens, bottom bar on phones ----------
const VIEWS = [['home', 'home', 'Home', 'Home'], ['quests', 'task_alt', 'Quests', 'Quests'], ['friends', 'group', 'Friends', 'Friends'], ['shop', 'redeem', 'Shop', 'Shop'], ['ach', 'emoji_events', 'Achievements', 'Awards'], ['feed', 'video_library', 'Feed', 'Feed']];
let view = VIEWS.some((v) => '#' + v[0] === location.hash) ? location.hash.slice(1) : 'home';
function sideMenu() {
  return h('nav', { class: 'side', 'aria-label': 'Sections' }, ...VIEWS.map(([id, icon, long, short]) =>
    h('button', { class: 'navbtn', 'data-nav': id, onclick: () => show(id) }, ic(icon), h('span', { class: 'long' }, long), h('span', { class: 'short' }, short))));
}
function show(id) {
  view = id;
  if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
  for (const el of document.querySelectorAll('[data-view]')) el.hidden = el.dataset.view !== id;
  for (const el of document.querySelectorAll('[data-nav]')) el.classList.toggle('on', el.dataset.nav === id);
  window.scrollTo(0, 0);
}

// the group tab you are looking at: 'all' or a group id
let group = 'all';
let activeQuest = null; // the quest you are about to film
const curCrew = () => (group === 'all' ? null : (state.crews || []).find((c) => c.id === group) || null);
const inGroup = (c) => !curCrew() || c.inCrews.includes(group);

async function makeInvite() {
  const box = document.getElementById('invite');
  try {
    const crew = curCrew();
    const { token, days } = await post('/api/invites', crew ? { crew_id: crew.id } : {});
    const link = `${location.origin}/?invite=${token}`;
    const field = h('input', { type: 'text', readonly: true, value: link, style: 'margin:0' });
    const copy = h('button', {}, ic('content_copy', 'sm'), 'Copy');
    copy.onclick = async () => { try { await navigator.clipboard.writeText(link); } catch { field.select(); document.execCommand('copy'); } copy.replaceChildren(ic('check', 'sm'), 'Copied'); };
    const text = `${crew ? `Join my group "${crew.name}" on One More: ` : "I'm doing One More: "}one more push-up than yesterday. Day 1 is 1 push-up, day 2 is 2, and so on. You film your set, the app counts the reps, and we check each other's videos. Free, no app to install. Join me:\n${link}`;
    const msgBtn = h('button', { class: 'ghost' }, ic('share', 'sm'), navigator.share ? 'Share message' : 'Copy message');
    msgBtn.onclick = async () => {
      if (navigator.share) { try { await navigator.share({ title: 'One More', text, url: link }); } catch { /* cancelled */ } return; }
      try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
      msgBtn.replaceChildren(ic('check', 'sm'), 'Copied');
    };
    box.replaceChildren(h('div', { class: 'card invite-card' },
      h('div', { class: 'mute', style: 'margin-bottom:10px' }, `Send this to one friend. The link works once and expires in ${days} days. ${crew ? `When they join they are in "${crew.name}" and friends with everyone in it.` : 'When they sign up you are friends.'} It shows a preview with the app name and what it is.`),
      h('div', { class: 'row' }, field, copy),
      h('p', { class: 'mute', style: 'margin:14px 0 6px' }, 'Or send a ready message that explains the app:'),
      h('div', { class: 'msgprev' }, text),
      h('div', { class: 'row', style: 'margin-top:10px' }, msgBtn)));
    field.select();
  } catch (e) { toast(e.message, 'error'); }
}

// today: the number, a progress bar, the sick-day button; and the wallet strip under it
function renderToday() {
  const me = state.crew.find((c) => c.name === state.me) || {};
  const w = state.wallet;
  const need = me.todayTarget || 1, have = me.todayCount || 0, done = !!me.doneToday, rested = !!me.restedToday;
  const frac = done ? 1 : Math.min(1, have / need);

  let title, text;
  if (rested) { title = 'Rest day'; text = `Your ${me.streak}-day streak is safe. Tomorrow you need ${need}.`; }
  else if (done) { title = `Day ${me.streak} done`; text = `Target was ${need}. Tomorrow you need ${me.streak + 1}.`; }
  else if (me.streak) { title = `Day ${need} of your streak`; text = `${have ? `${need - have} to go. ` : ''}Your streak ends tonight if you miss it.`; }
  else { title = 'Start your streak'; text = 'One push-up today is all it takes.'; }

  const fill = h('div');
  const actions = [];
  if (done) actions.push(h('span', { class: 'done-mark' }, ic('check_circle', 'fill'), 'Done for today'));
  if (!done && !rested && me.streak > 0) {
    actions.push(w.passes > 0
      ? h('button', { class: 'ghost', onclick: useRest }, ic('bedtime', 'sm'), `Sick day: use a rest pass (${w.passes})`)
      : h('button', { class: 'ghost', onclick: openShop }, ic('bedtime', 'sm'), `Skip today: ${state.shop.dayOff.price} gems`));
  }
  const notes = [];
  if (me.pendingToday) notes.push(`${me.pendingToday} push-up${me.pendingToday === 1 ? ' is' : 's are'} waiting for a friend to review. They count once a friend accepts.`);
  const bounced = state.feed.find((v) => v.name === state.me && v.review_status === 'rejected' && v.day === localDay());
  if (bounced) notes.push(`${bounced.reviewer} sent your video back: ${state.reviewReasons[bounced.review_reason] || 'not accepted'}. It does not count. Do it again and post a new one.`);
  for (const d of state.dares.incoming.filter((x) => x.status === 'open')) notes.push(`${d.other} dared you: ${d.text}${d.kind === 'challenge' ? ' (do it in your video today)' : ''}. Finish it and earn ${d.reward} gems.`);
  document.getElementById('today').replaceChildren(h('div', { class: 'today' },
    h('div', { class: 'label' }, 'Today'), h('h1', {}, title),
    h('div', { class: 'figure' }, have, h('span', {}, `of ${need} push-ups`)),
    h('div', { class: 'progress' }, fill), h('p', { class: 'mute', style: 'margin-top:10px' }, text), ...notes.map((n) => h('p', { class: 'note' }, ic('info', 'sm'), n)),
    actions.length ? h('div', { class: 'row' }, actions) : null));
  requestAnimationFrame(() => (fill.style.width = frac * 100 + '%'));

  const can = w.keys >= w.chestCost;
  document.getElementById('wallet').replaceChildren(
    h('div', { class: 'coin' }, ic('key', 'fill'), h('div', {}, h('b', {}, w.keys), h('small', {}, 'keys'))),
    h('div', { class: 'coin' }, ic('diamond', 'fill'), h('div', {}, h('b', {}, w.gems), h('small', {}, 'gems'))),
    h('div', { class: 'coin' }, ic('bedtime', 'fill'), h('div', {}, h('b', {}, w.passes), h('small', {}, 'rest passes'))),
    h('button', { class: can ? '' : 'plain', onclick: openVault }, ic('inventory_2', 'sm'), can ? 'Open a chest' : `Vault (${plural(w.chestCost, 'key')})`));
}

let achAll = false;
function renderAch() {
  const claimed = new Set(state.claimed || []);
  const list = state.achievements || [];
  const prog = state.progress || {}, unit = state.achUnits || {};
  // by default: everything you unlocked, plus the next one still locked in each kind
  const nextOf = new Set(), seenKind = new Set();
  for (const a of list) if (!claimed.has(a.id) && !seenKind.has(a.kind)) { seenKind.add(a.kind); nextOf.add(a.id); }
  const shown = achAll ? list : list.filter((a) => claimed.has(a.id) || nextOf.has(a.id));
  document.getElementById('ach').replaceChildren(...shown.map((a) => {
    const on = claimed.has(a.id), left = Math.max(1, a.at - (prog[a.kind] || 0));
    return h('div', { class: 'ach ' + (on ? 'on' : 'off') },
      h('div', { class: 'badge' }, ic(on ? a.icon : 'lock', on ? 'fill' : '')),
      h('div', {}, h('div', { class: 'nm' }, a.name), h('div', { class: 'sub' }, `${a.text} Reward: ${rewardText(a.reward)}.`)),
      h('div', { class: 'state' }, on ? 'Unlocked' : `${plural(left, unit[a.kind] || 'step')} to go`));
  }));
  document.getElementById('achmore').replaceChildren(h('button', { class: 'ghost', style: 'margin-top:12px', onclick: () => { achAll = !achAll; renderAch(); } }, achAll ? 'Show fewer' : `Show all ${list.length} (${claimed.size} unlocked)`));
  // one toast for whatever unlocked since you last looked (a friend's approval can unlock one while you are away)
  const key = 'ach2:' + state.me;
  let seen = null; try { seen = JSON.parse(localStorage.getItem(key)); } catch { /* ignore */ }
  if (!Array.isArray(seen)) { let old = 0; try { old = Number(localStorage.getItem('ach:' + state.me)) || 0; } catch { /* ignore */ } seen = list.filter((a) => a.kind === 'streak' && a.at <= old).map((a) => a.id); }
  const fresh = list.filter((a) => claimed.has(a.id) && !seen.includes(a.id));
  if (fresh.length) {
    toast(`Achievement unlocked: ${fresh.map((a) => a.name).join(', ')}. You got ${rewardText(fresh.reduce((t, a) => ({ keys: (t.keys || 0) + (a.reward.keys || 0), gems: (t.gems || 0) + (a.reward.gems || 0), passes: (t.passes || 0) + (a.reward.passes || 0), title: a.reward.title || t.title }), {}))}.`, 'emoji_events');
  }
  try { localStorage.setItem(key, JSON.stringify([...new Set([...seen, ...fresh.map((a) => a.id)])])); } catch { /* ignore */ }
}

// ---------- daily quests ----------
const questPay = (x) => (x.keys ? `${x.keys} keys` : `${x.gems} gems`);
function renderQuests() {
  const box = document.getElementById('quests'), q = state.quests;
  if (!q) return box.replaceChildren();
  if (activeQuest && !q.today.find((x) => x.id === activeQuest.id)) activeQuest = null; // a new day started
  const cards = q.today.map((x) => h('div', { class: 'quest' + (activeQuest?.id === x.id ? ' sel' : '') },
    h('div', {}, h('div', { class: 'qtier' }, x.label), h('div', { class: 'nm' }, x.name), h('div', { class: 'sub' }, x.text),
      h('div', { class: 'sub qmeta' }, h('span', {}, ic('fitness_center', 'sm'), ` ${x.reps} push-ups`), h('span', {}, ic(x.keys ? 'key' : 'diamond', 'sm fill'), ` ${questPay(x)}`), x.done ? h('span', {}, `done ${x.done}x today`) : null)),
    h('button', { class: activeQuest?.id === x.id ? '' : 'plain', disabled: q.needsFriend || q.paidToday >= q.cap, onclick: () => pickQuest(x) }, activeQuest?.id === x.id ? 'Selected' : 'Do it')));
  box.replaceChildren(h('h2', {}, 'Daily quests'),
    h('p', { class: 'mute', style: 'margin:0 0 12px' }, q.needsFriend ? 'Quests are checked by friends, so invite one to unlock them. New ones every day.'
      : `Film the style and the app counts it. Friends can report it for 24 hours, then you earn gems. Do them as often as you like: ${q.paidToday} of ${q.cap} paid quests today.`),
    h('div', { class: 'quests' }, ...cards));
}
function pickQuest(x) {
  activeQuest = activeQuest?.id === x.id ? null : x;
  renderQuests(); renderUploader();
  if (activeQuest) { show('home'); document.getElementById('uploader').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}

// ---------- groups ----------
function renderGroups() {
  const box = document.getElementById('groups');
  const crews = state.crews || [];
  if (group !== 'all' && !curCrew()) group = 'all';
  const c = curCrew();
  const newGroup = async () => {
    const name = prompt('Name your group (for example Gym mates or Work):');
    if (!name) return;
    try { const r = await post('/api/crews', { name }); group = r.id; toast(`Group "${r.name}" created. Use Invite to add people to it.`, 'groups'); await refresh(); }
    catch (e) { toast(e.message, 'error'); }
  };
  const pick = (title, note, names, action) => {
    const sel = dd(names.map((n) => [n, n]));
    const veil = h('div', { class: 'veil', onclick: (e) => e.target === veil && veil.remove() });
    const go = h('button', { onclick: async () => { go.disabled = true; try { await action(sel.value); veil.remove(); await refresh(); } catch (e) { toast(e.message, 'error'); go.disabled = false; } } }, 'Confirm');
    veil.append(h('div', { class: 'vault' }, h('button', { class: 'ghost icon x', title: 'Close', onclick: () => veil.remove() }, ic('close', 'sm')), h('h3', {}, title), h('p', { class: 'mute' }, note), sel, h('div', { class: 'row', style: 'margin-top:14px' }, go)));
    document.body.append(veil);
  };
  const addFriendToGroup = () => {
    const free = state.crew.filter((x) => x.name !== state.me && !c.members.includes(x.name)).map((x) => x.name);
    if (!free.length) return toast('All your friends are already in this group.', 'info');
    pick(`Add a friend to ${c.name}`, 'They become friends with everyone in the group.', free, async (name) => { await post(`/api/crews/${c.id}/add`, { name }); toast(`${name} is in ${c.name}.`, 'group_add'); });
  };
  const handOver = () => {
    const others = c.members.filter((n) => n !== state.me);
    if (!others.length) return toast('Nobody else is in this group yet.', 'info');
    pick(`Hand over ${c.name}`, 'The new owner can add people and hand it on. You stay in the group.', others, async (name) => { await post(`/api/crews/${c.id}/transfer`, { name }); toast(`${name} owns ${c.name} now.`, 'swap_horiz'); });
  };
  const leave = async () => {
    if (!confirm(`Leave "${c.name}"? You stay friends with everyone in it.`)) return;
    try { await post(`/api/crews/${c.id}/leave`); group = 'all'; await refresh(); } catch (e) { toast(e.message, 'error'); }
  };
  const strip = document.getElementById('shopgroups');
  if (strip) strip.replaceChildren(h('div', { class: 'mute', style: 'margin-bottom:6px' }, crews.length ? 'Dares go to friends in the group you pick.' : 'Make a group on the Friends page to shop for just that group.'),
    h('div', { class: 'friendpick', style: 'margin-top:0' }, h('button', { class: group === 'all' ? '' : 'plain', onclick: () => { group = 'all'; refresh(); } }, 'Everyone'),
      ...crews.map((g) => h('button', { class: group === g.id ? '' : 'plain', onclick: () => { group = g.id; refresh(); } }, ic('groups', 'sm'), g.name))));
  box.replaceChildren(h('div', { class: 'friendpick', style: 'margin-top:4px' },
    h('button', { class: group === 'all' ? '' : 'plain', onclick: () => { group = 'all'; refresh(); } }, 'Everyone'),
    ...crews.map((g) => h('button', { class: group === g.id ? '' : 'plain', onclick: () => { group = g.id; refresh(); } }, ic('groups', 'sm'), g.name)),
    h('button', { class: 'ghost', onclick: newGroup }, ic('add', 'sm'), 'New group')),
    ...[c ? h('div', { class: 'mute', style: 'margin:6px 0 4px' }, `${c.members.join(', ')}. Owner: ${c.owner}${c.mine ? ' (you)' : ''}. `, h('a', { href: '#', onclick: (e) => { e.preventDefault(); leave(); } }, 'Leave group')) : null,
      c && c.mine ? h('div', { class: 'row', style: 'margin:8px 0 4px;flex-wrap:wrap' }, h('button', { class: 'ghost', onclick: addFriendToGroup }, ic('person_add', 'sm'), 'Add a friend'), h('button', { class: 'ghost', onclick: handOver }, ic('swap_horiz', 'sm'), 'Hand over group')) : null].filter(Boolean));
}

// you can change your name once every 24 hours
async function renameMe() {
  const name = (prompt('New name (2-20 characters). You can change it once a day.', state.me) || '').trim();
  if (!name || name === state.me) return;
  try {
    const r = await post('/api/rename', { name });
    for (const k of ['ach2:', 'ach:']) { const v = localStorage.getItem(k + state.me); if (v != null) localStorage.setItem(k + r.name, v); }
    toast('Name changed to ' + r.name + '.', 'check_circle');
    await boot();
  } catch (e) { toast(e.message, 'error'); }
}

// ---------- friend review: accept or send back ----------
function renderReview() {
  const box = document.getElementById('review');
  const queue = state.feed.filter((v) => v.review_status === 'pending' && v.name !== state.me && !v.deleted);
  if (!queue.length) return box.replaceChildren();
  box.replaceChildren(h('h2', {}, `Waiting for your review (${queue.length})`),
    h('div', { class: 'rules' }, h('b', {}, 'What counts as a push-up'),
      h('ul', {}, h('li', {}, 'Body in one straight line, hips not sagging or piked'), h('li', {}, 'Knees off the floor'), h('li', {}, 'Chest goes down until the elbows are about 90 degrees'), h('li', {}, 'Arms fully straight at the top'))),
    ...queue.map(reviewCard));
}

function reviewCard(v) {
  const sure = v.confidence === 'high';
  let watched = false;
  const video = h('video', { src: '/media/' + v.id + '#t=0.1', controls: true, preload: 'metadata', playsinline: true });
  const hint = h('div', { class: 'mute' });
  const approve = h('button', { onclick: () => send('approve') }, ic('check', 'sm'), sure ? 'Accept' : 'Accept after watching');
  const reject = h('button', { class: 'plain', onclick: showReject }, ic('undo', 'sm'), 'Send back');
  const actions = h('div', { class: 'row', style: 'flex-wrap:wrap' }, approve, reject);
  const sync = () => {
    approve.disabled = !(sure || watched); reject.disabled = !watched;
    hint.textContent = watched ? 'Thanks for watching. Your call.' : sure ? 'The app is confident. You can accept right away, or watch it first. To send it back you have to watch it.' : 'The app was not sure about this one. Watch the video to the end before you decide.';
  };
  const mark = () => { if (!watched) { watched = true; sync(); } };
  video.addEventListener('ended', mark);
  video.addEventListener('timeupdate', () => { if (video.duration && video.currentTime / video.duration >= 0.9) mark(); });
  async function send(verdict, extra = {}) {
    try { await post(`/api/videos/${v.id}/review`, { verdict, watched, ...extra }); toast(verdict === 'approve' ? `Accepted ${v.name}'s push-ups.` : `Sent back to ${v.name}.`, verdict === 'approve' ? 'check_circle' : 'undo'); await refresh(); }
    catch (e) { toast(e.message, 'error'); }
  }
  function showReject() {
    const pick = dd(Object.entries(state.reviewReasons).filter(([k]) => (k !== 'dare' || (v.dares || []).length) && (k !== 'quest' || v.quest)).map(([k, t]) => [k, t]));
    const note = h('input', { type: 'text', maxlength: 140, placeholder: 'Optional note for your friend', style: 'margin:8px 0' });
    actions.replaceChildren(h('div', { style: 'width:100%' }, h('label', {}, 'Why does it not count?'), pick, note,
      h('div', { class: 'row' }, h('button', { onclick: () => send('reject', { reason: pick.value, note: note.value }) }, 'Send it back'), h('button', { class: 'ghost', onclick: () => actions.replaceChildren(approve, reject) }, 'Cancel'))));
  }
  sync();
  return h('div', { class: 'card post' },
    h('div', { class: 'meta' }, h('div', {}, h('b', {}, v.name), h('span', { class: 'mute' }, ' · ' + ago(v.created))), h('span', { class: 'cnt' }, ic('fitness_center', 'sm'), `${v.count} by the app`)),
    v.quest ? h('div', { class: 'chip' }, ic('task_alt', 'sm'), `Quest: ${v.quest.name}. ${v.quest.text}. Needs ${v.quest.reps} push-ups. Check that it was done this way.`) : null,
    ...(v.dares || []).map((d) => h('div', { class: 'chip' }, ic('redeem', 'sm'), `Dare from ${d.from}: ${d.text}. Check that it was done.`)),
    video, h('div', { class: 'revbody' }, hint, actions));
}

// ---------- gem shop: dare a friend ----------
let shopTarget = null;
function openShop() { show('shop'); }
function renderShop() {
  const body = document.getElementById('shop');
  if (!body) return;
  const friends = state.crew.filter((c) => c.name !== state.me && inGroup(c));
  if (!friends.some((f) => f.name === shopTarget)) shopTarget = friends[0]?.name;
  let target = shopTarget;
  const paint = () => {
    const t = state.crew.find((c) => c.name === target) || {};
    const gems = state.wallet.gems;
    const me = state.crew.find((c) => c.name === state.me) || {};
    const canSkip = me.streak > 0 && !me.doneToday && !me.restedToday;
    const price = state.shop.dayOff.price;
    const skip = async () => {
      if (!confirm(`Skip today's push-ups for ${price} gems? Your streak stays alive and tomorrow's target does not go up.`)) return;
      try { await post('/api/dayoff', { day: localDay() }); toast('Day off bought. Your streak is safe.', 'bedtime'); await refresh(); paint(); }
      catch (e) { toast(e.message, 'error'); }
    };
    const blocked = t.doneToday ? `${t.name} already finished today.` : t.restedToday ? `${t.name} is resting today.` : null;
    const buy = async (payload, label) => {
      if (!confirm(`${label} for ${payload.cost} gems? ${t.name} earns ${Math.floor(payload.cost / 2)} gems if they finish it.`)) return;
      try { await post('/api/dares', { to: target, day: localDay(), ...payload.req }); toast(`Dare sent to ${target}.`, 'redeem'); await refresh(); paint(); }
      catch (e) { toast(e.message, 'error'); }
    };
    const opt = (label, sub, cost, req) => h('button', { class: 'opt', disabled: !!blocked || gems < cost, onclick: () => buy({ cost, req }, label) }, h('div', {}, h('div', { class: 'nm' }, label), sub ? h('div', { class: 'sub' }, sub) : null), h('span', { class: 'price' }, ic('diamond', 'sm fill'), cost));
    const offBtn = h('button', { class: 'opt', disabled: !canSkip || gems < price, onclick: skip }, h('div', {}, h('div', { class: 'nm' }, 'A day off: skip today'), h('div', { class: 'sub' }, canSkip ? 'No push-ups today, your streak stays. Gets pricier the more days off you take in a week.' : me.doneToday ? 'You already finished today.' : me.restedToday ? 'Today is already a rest day.' : 'You need a streak to protect.')), h('span', { class: 'price' }, ic('diamond', 'sm fill'), price));
    if (!friends.length) return body.replaceChildren(h('h3', { style: 'margin:16px 0 6px' }, 'For you'), h('div', { class: 'optlist' }, offBtn), h('div', { class: 'mute', style: 'margin-top:14px' }, `You have ${gems} gems. ${curCrew() ? 'Nobody else is in this group yet, so there is nobody to dare.' : 'Invite a friend to unlock dares.'}`));
    body.replaceChildren(...[
      h('div', { class: 'mute' }, 'Pick a friend, then spend gems on a dare.'),
      h('div', { class: 'friendpick' }, ...friends.map((f) => h('button', { class: f.name === target ? '' : 'plain', onclick: () => { shopTarget = target = f.name; paint(); } }, f.name))),
      blocked ? h('p', { class: 'note' }, ic('info', 'sm'), blocked) : null,
      h('h3', { style: 'margin:16px 0 6px' }, 'More push-ups today'),
      h('div', { class: 'optlist' }, ...state.shop.extras.map((e) => opt(`${e.n} more push-ups`, `${t.name} needs ${t.todayTarget + e.n} today instead of ${t.todayTarget}`, e.cost, { kind: 'extra', n: e.n }))),
      h('h3', { style: 'margin:16px 0 6px' }, 'Make them do it on video'),
      h('div', { class: 'optlist' }, ...state.shop.challenges.map((c) => opt(c.text, 'Friends can see the dare on the video', c.cost, { kind: 'challenge', id: c.id }))),
      h('h3', { style: 'margin:16px 0 6px' }, 'For you'), h('div', { class: 'optlist' }, offBtn),
      h('div', { class: 'mute', style: 'margin-top:14px' }, `You have ${gems} gems. Dares only last for today. If your friend finishes, they earn half the price back. A rest pass is their way out.`)].filter(Boolean));
  };
  paint();
}

// ---------- titles: wear one, use its power once a day ----------
function renderTitles() {
  const box = document.getElementById('titles'), t = state.titles;
  if (!box) return;
  if (!t) return box.replaceChildren();
  const head = h('h2', {}, 'Titles');
  if (!t.owned.length) return box.replaceChildren(head, h('p', { class: 'mute' }, 'No titles yet. Chests and achievements give them. Every title has a power you can use once a day.'));
  const cur = t.equipped, info = t.catalog[cur] || {};
  const friends = state.crew.filter((c) => c.name !== state.me && !c.doneToday && !c.restedToday);
  const sel = dd(friends.map((f) => [f.name, f.name]), undefined, 'inline');
  const used = !!t.usedToday;
  const needFriend = info.kind === 'dare' && !friends.length;
  const use = h('button', { disabled: used || needFriend, onclick: async () => {
    use.disabled = true;
    try { const r = await post('/api/power', { day: localDay(), to: sel.value }); toast(r.said, 'workspace_premium'); await refresh(); }
    catch (e) { toast(e.message, 'error'); use.disabled = false; }
  } }, ic('bolt', 'sm'), used ? 'Used today' : 'Use power');
  const rows = t.owned.map((name) => h('button', { class: 'opt', onclick: async () => {
    try { await post('/api/title', { title: name }); await refresh(); } catch (e) { toast(e.message, 'error'); }
  } }, h('div', {}, h('div', { class: 'nm' }, name), h('div', { class: 'sub' }, (t.catalog[name] || {}).text || '')), h('span', { class: 'price' }, name === cur ? 'Wearing' : 'Wear')));
  box.replaceChildren(head,
    h('div', { class: 'card' }, h('div', { class: 'label' }, 'Your power today'), h('div', { class: 'nm' }, cur), h('div', { class: 'sub', style: 'margin:4px 0 12px' }, info.text || ''),
      h('div', { class: 'row', style: 'align-items:center' }, info.kind === 'dare' ? sel : null, use),
      needFriend ? h('div', { class: 'mute', style: 'margin-top:8px' }, 'Everyone is done or resting today, so there is nobody to dare.') : used ? h('div', { class: 'mute', style: 'margin-top:8px' }, `You used ${t.usedToday} today. A new power is ready tomorrow.`) : null),
    h('h3', { style: 'margin:16px 0 6px' }, 'Your titles'), h('div', { class: 'optlist' }, ...rows),
    h('div', { class: 'mute', style: 'margin:8px 0 18px' }, 'One power a day, whichever title you wear. More titles come from chests and achievements.'));
}

async function useRest() {
  if (!confirm('Use one rest pass for today? Your streak stays alive and tomorrow\'s target does not go up.')) return;
  try { await post('/api/rest', { day: localDay() }); toast('Rest day set. Get well soon, your streak is safe.', 'bedtime'); await refresh(); }
  catch (e) { toast(e.message, 'error'); }
}

// ---------- vault: roulette wheel ----------
const SEG = ['#2a2a2a', '#1c1c1c', '#333333', '#222222', '#3a3a3a'];
function drawWheel(canvas, prizes) {
  const S = 640, c = canvas.getContext('2d'), R = S / 2;
  canvas.width = canvas.height = S;
  let a = 0;
  prizes.forEach((p, i) => {
    const sweep = (p.weight / 100) * Math.PI * 2;
    c.beginPath(); c.moveTo(R, R); c.arc(R, R, R - 8, a - Math.PI / 2, a + sweep - Math.PI / 2); c.closePath();
    c.fillStyle = p.kind === 'pass' ? '#22d3ee' : SEG[i % SEG.length]; c.fill();
    c.lineWidth = 4; c.strokeStyle = '#0a0a0a'; c.stroke();
    c.save(); c.translate(R, R); c.rotate(a + sweep / 2); c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = p.kind === 'pass' ? '#04181c' : '#fff';
    const glyph = p.kind === 'gems' ? 'diamond' : p.kind === 'keys' ? 'key' : p.kind === 'title' ? 'workspace_premium' : 'bedtime';
    if (p.kind === 'gems' || (p.kind === 'keys' && p.n > 1)) { c.font = "600 54px 'IBM Plex Sans'"; c.fillText(p.n, 0, -R * 0.74); }
    c.font = "400 52px 'Material Symbols Rounded'"; c.fillText(glyph, 0, p.kind === 'gems' || (p.kind === 'keys' && p.n > 1) ? -R * 0.56 : -R * 0.66);
    c.restore();
    a += sweep;
  });
  c.beginPath(); c.arc(R, R, R - 8, 0, 7); c.lineWidth = 8; c.strokeStyle = '#2b2b2b'; c.stroke();
}

// every title, what it does and where it comes from
function openTitleList() {
  const t = state.titles || { owned: [], catalog: {} }, names = Object.keys(t.catalog);
  const veil = h('div', { class: 'veil', style: 'z-index:30', onclick: (e) => e.target === veil && veil.remove() });
  const row = (n) => h('div', { class: 'trow' }, h('div', {}, h('div', { class: 'nm' }, n), h('div', { class: 'sub' }, t.catalog[n].text)), h('span', { class: 'tag' + (t.owned.includes(n) ? ' on' : '') }, t.owned.includes(n) ? 'Yours' : 'Not yet'));
  const wheel = names.filter((n) => !t.catalog[n].ach), ach = names.filter((n) => t.catalog[n].ach);
  veil.append(h('div', { class: 'vault' }, h('button', { class: 'ghost icon x', title: 'Close', 'aria-label': 'Close', onclick: () => veil.remove() }, ic('close', 'sm')),
    h('h3', {}, 'All titles'), h('p', { class: 'mute', style: 'margin:6px 0 12px' }, `${t.owned.length} of ${names.length} collected. A title slice on the wheel gives one you do not own yet, picked evenly. Wear one and use its power once a day.`),
    h('h4', { class: 'tgroup' }, `From chests (${wheel.length})`), ...wheel.map(row),
    h('h4', { class: 'tgroup' }, `From achievements (${ach.length})`), ...ach.map(row)));
  document.body.append(veil);
}

async function openVault() {
  await document.fonts.load("400 52px 'Material Symbols Rounded'").catch(() => {});
  await document.fonts.load("600 54px 'IBM Plex Sans'").catch(() => {});
  let w = state.wallet, rot = 0, busy = false;
  const prizes = w.prizes;
  const canvas = h('canvas', { class: 'wheel' });
  const win = h('div', { class: 'win' }, 'Spin to see what is inside.');
  const spin = h('button', { style: 'width:100%;font-size:18px;padding:15px' });
  const stats = h('div', { class: 'row', style: 'justify-content:center;gap:18px;color:var(--mute)' });
  const veil = h('div', { class: 'veil', onclick: (e) => e.target === veil && close() });
  const close = () => { if (!busy) { veil.remove(); refresh(); } };
  const paint = () => {
    stats.replaceChildren(h('span', {}, ic('key', 'sm fill'), ` ${w.keys} keys`), h('span', {}, ic('diamond', 'sm fill'), ` ${w.gems} gems`), h('span', {}, ic('bedtime', 'sm fill'), ` ${w.passes} passes`));
    spin.replaceChildren(ic('inventory_2'), `Open chest, ${plural(w.chestCost, 'key')}`);
    spin.disabled = busy || w.keys < w.chestCost;
  };
  spin.onclick = async () => {
    busy = true; paint(); win.textContent = '';
    try {
      const r = await post('/api/spin');
      // find a random point inside the winning slice, then turn the wheel so it stops under the pointer
      const landed = r.prize.converted ? (r.prize.note && /title/.test(r.prize.note) ? 'title' : 'pass') : r.prize.id;
      let from = 0; for (const p of prizes) { if (p.id === landed) break; from += p.weight; }
      const slice = prizes.find((p) => p.id === landed);
      const theta = ((from + slice.weight * (0.15 + Math.random() * 0.7)) / 100) * 360;
      rot += 360 * 6 + ((((-theta - rot) % 360) + 360) % 360);
      canvas.style.transform = `rotate(${rot}deg)`;
      await new Promise((ok) => setTimeout(ok, 5200));
      w = r.wallet; state.wallet = w;
      const pz = r.prize;
      win.replaceChildren(ic(pz.kind === 'pass' ? 'bedtime' : pz.kind === 'keys' ? 'key' : pz.kind === 'title' ? 'workspace_premium' : 'diamond', 'fill'),
        pz.kind === 'pass' ? ' A rest pass' : pz.kind === 'keys' ? ` ${pz.n} key${pz.n > 1 ? 's' : ''}` : pz.kind === 'title' ? ` New title: ${pz.title}` : ` ${pz.n} gems`);
      if (pz.info) win.append(h('div', { class: 'mute', style: 'width:100%;font-weight:400;font-size:14px' }, pz.info));
      if (pz.note) win.append(h('div', { class: 'mute', style: 'width:100%;font-weight:400;font-size:14px' }, pz.note));
    } catch (e) { win.textContent = e.message; }
    busy = false; paint();
  };
  veil.append(h('div', { class: 'vault' },
    h('button', { class: 'ghost icon x', onclick: close, title: 'Close' }, ic('close', 'sm')),
    h('h3', {}, 'Your vault'), h('div', { class: 'mute' }, 'One key per finished day. Every chest is a spin.'),
    h('div', { class: 'wheel-wrap' }, canvas, h('div', { class: 'wheel-hub' }, ic('inventory_2', 'lg'))),
    h('div', { class: 'odds' }, ...prizes.map((p) => (p.kind === 'title' ? h('button', { class: 'oddbtn', title: 'See every title', onclick: openTitleList }, `${p.label} ${p.weight}%`, ic('list', 'sm')) : h('span', {}, `${p.label} ${p.weight}%`)))),
    win, h('div', { style: 'margin:12px 0' }, stats), spin,
    h('div', { class: 'craft' }, h('div', {}, h('b', {}, 'Rest pass'), h('div', { class: 'mute' }, 'Rare on the wheel. For a sick day. Holds up to ' + w.maxPasses + '. You can also buy a day off in the shop.')))));
  document.body.append(veil);
  drawWheel(canvas, prizes);
  paint();
}

// ---------- the weekly winner: Monday to Sunday, the one with most push-ups in a group may dare anyone in it, for free ----------
function renderCrown() {
  const box = document.getElementById('crown');
  const list = state.crowns || [];
  if (!box) return;
  box.replaceChildren(...list.map((k) => {
    const days = k.endsIn <= 1 ? 'today' : `in ${k.endsIn} days`;
    const head = h('div', { class: 'row', style: 'gap:10px;align-items:flex-start' }, ic('emoji_events'), h('div', {},
      h('div', { class: 'nm' }, k.mine ? `You won last week in ${k.crewName}` : `${k.winner} won last week in ${k.crewName}`),
      h('div', { class: 'sub' }, `${k.pushups} push-ups.${k.mine ? ` Prize: ${k.reward.keys} key and ${k.reward.gems} gems.` : ''} ${k.used ? `The winner's free dare went to ${k.used}.` : k.mine ? `Dare anyone in the group for free. The crown runs out ${days}.` : `${k.winner} can dare anyone in this group for free until ${days === 'today' ? 'tonight' : 'the week ends'}.`}`)));
    if (k.paidNow) toast(`You won last week in ${k.crewName}: +${k.reward.keys} key and +${k.reward.gems} gems.`, 'emoji_events');
    const card = h('div', { class: 'card', style: 'margin-top:14px' }, head);
    if (k.mine && !k.used) {
      const crew = (state.crews || []).find((c) => c.id === k.crew);
      const who = dd((crew?.members || []).filter((n) => n !== state.me).map((n) => [n, n]));
      const what = dd([...(state.crownDares?.extras || [5, 10, 25]).map((n) => ['x' + n, `${n} extra push-ups`]), ...(state.shop?.challenges || []).map((c) => ['c' + c.id, c.text])]);
      const when = dd([['0', 'Today'], ['1', 'Tomorrow']]);
      const go = h('button', { onclick: async () => {
        go.disabled = true;
        try {
          const v = what.value;
          const body = { crew: k.crew, to: who.value, day: localDay(Number(when.value)), ...(v[0] === 'x' ? { kind: 'extra', n: Number(v.slice(1)) } : { kind: 'challenge', id: v.slice(1) }) };
          const r = await post('/api/crown', body); toast(r.said, 'emoji_events'); await refresh();
        } catch (e) { toast(e.message, 'error'); go.disabled = false; }
      } }, ic('emoji_events', 'sm'), 'Dare for free');
      card.append(h('label', { style: 'margin-top:12px' }, 'Who'), who, h('label', { style: 'margin-top:10px' }, 'The dare'), what, h('label', { style: 'margin-top:10px' }, 'When'), when, h('div', { class: 'row', style: 'margin-top:14px' }, go));
    }
    return card;
  }));
}

// ---------- crew + feed ----------
function renderCrew() {
  document.getElementById('crew').replaceChildren(...state.crew.filter(inGroup).map((c) => h('div', {},
    h('div', {}, h('div', { class: 'nm' }, h('a', { href: '#', class: 'who', onclick: (e) => { e.preventDefault(); openProfile(c.name); } }, c.name), c.name === state.me ? ' (you)' : '', c.title ? h('span', { class: 'ttl' }, ' ' + c.title) : null,
      c.restedToday ? h('span', { class: 'tag-rest' }, 'resting') : c.doneToday ? h('span', { class: 'tag-done' }, 'done') : h('span', { class: 'tag-rest' }, `${c.todayPushups}/${c.todayTarget} today`)),
      h('div', { class: 'sub' }, `best ${c.best} · ${c.totalPushups} push-ups · ${c.ach}/${(state.achievements || []).length} achievements${c.questsToday ? ` · ${plural(c.questsToday, 'quest')} today` : ''}`)),
    h('div', { class: 'num' }, c.streak, h('small', {}, c.streak === 1 ? 'day' : 'days')))));
}

// ---------- leaderboard: most push-ups, in the group you picked or among all your friends ----------
let boardMode = 'total';
function renderBoard() {
  const box = document.getElementById('board');
  if (!box) return;
  const key = boardMode === 'total' ? 'totalPushups' : 'todayPushups';
  const rows = state.crew.filter(inGroup).slice().sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name));
  let rank = 0, last = null;
  const ranked = rows.map((c, i) => { if (c[key] !== last) { rank = i + 1; last = c[key]; } return { c, rank }; });
  const mine = ranked.find((r) => r.c.name === state.me);
  box.replaceChildren(
    h('div', { class: 'row between', style: 'margin:22px 0 8px' }, h('h3', { style: 'margin:0' }, 'Leaderboard'),
      h('div', { class: 'seg' }, ...[['total', 'Total'], ['today', 'Today']].map(([k, t]) => h('button', { class: boardMode === k ? 'on' : '', onclick: () => { boardMode = k; renderBoard(); } }, t)))),
    mine ? h('div', { class: 'mute', style: 'margin-bottom:8px' }, `You are #${mine.rank} of ${rows.length}${curCrew() ? ` in ${curCrew().name}` : ' among your friends'}.`) : null,
    h('div', { class: 'list board' }, ...ranked.map(({ c, rank: r }) => h('div', { class: c.name === state.me ? 'me' : '' },
      h('div', { class: 'rk' }, '#' + r),
      h('div', { class: 'nm' }, h('a', { href: '#', class: 'who', onclick: (e) => { e.preventDefault(); openProfile(c.name); } }, c.name), c.name === state.me ? ' (you)' : ''),
      h('div', { class: 'num' }, c[key], h('small', {}, 'push-ups'))))));
}

// ---------- a friend's profile ----------
async function openProfile(name) {
  const veil = h('div', { class: 'veil', onclick: (e) => e.target === veil && veil.remove() });
  const body = h('div', {}, h('div', { class: 'mute' }, 'Loading...'));
  veil.append(h('div', { class: 'vault profile' }, h('button', { class: 'ghost icon x', title: 'Close', 'aria-label': 'Close', onclick: () => veil.remove() }, ic('close', 'sm')), body));
  document.body.append(veil);
  try {
    const p = await api(`/api/profile/${encodeURIComponent(name)}?today=${localDay()}`);
    const stat = (n, label) => h('div', { class: 'stat' }, h('div', { class: 'big2' }, n), h('div', { class: 'mute' }, label));
    body.replaceChildren(
      h('h3', {}, p.name, p.name === state.me ? ' (you)' : '', p.title ? h('span', { class: 'ttl' }, ' ' + p.title) : null),
      h('div', { class: 'mute' }, `Joined ${new Date(p.joined).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}${p.groups.length ? ' · ' + p.groups.join(', ') : ''}`),
      h('div', { class: 'stats' }, stat(p.streak, p.streak === 1 ? 'day streak' : 'day streak'), stat(p.best, 'best streak'), stat(p.todayPushups, 'push-ups today'), stat(p.totalPushups, 'push-ups total')),
      h('h4', { style: 'margin:18px 0 8px' }, `Achievements (${p.achievements.length}/${p.achTotal})`),
      p.achievements.length ? h('div', { class: 'chips' }, ...p.achievements.map((a) => h('div', { class: 'chip' }, ic(a.icon, 'sm'), a.name))) : h('div', { class: 'mute' }, 'None yet.'),
      h('h4', { style: 'margin:18px 0 8px' }, 'Videos'),
      ...(p.feed.length ? p.feed.map((v) => h('div', { class: 'card post' }, h('div', { class: 'meta' }, h('div', {}, h('span', { class: 'mute' }, ago(v.created))), h('span', { class: 'cnt' }, ic('fitness_center', 'sm'), v.count)), reviewChips(v), mediaBlock(v), reportBox(v))) : [h('div', { class: 'mute' }, 'No videos yet.')]));
  } catch (e) { body.replaceChildren(h('div', { class: 'err' }, e.message)); }
}

const when = (ms) => {
  const hrs = Math.max(0, Math.round((ms - Date.now()) / 36e5));
  const day = new Date(ms).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  return hrs < 1 ? 'within the hour' : hrs < 48 ? `in about ${hrs} hours (${day})` : `on ${day}`;
};

function storageNote() {
  const pct = state.storage?.usedPct ?? 0;
  if (pct < 60) return null;
  return h('div', { class: 'mute', style: 'margin-bottom:12px' }, `Storage is ${pct}% full. To make room, the oldest videos get a 2-day warning and are then deleted. Push-up counts, streaks and rewards are kept. Download yours if you want to keep them.`);
}

// a normal video, a video with a deletion warning, or a note that it was removed
function mediaBlock(v) {
  if (v.deleted) {
    const gone = h('div', { class: 'gone' }, ic('delete_sweep'), v.name === state.me ? 'The cloud copy was deleted after review. Your original is only on your device.' : 'The video was removed from the cloud after review. The push-ups still count.');
    if (v.name === state.me) localGet(v.id).then((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      gone.replaceChildren(h('video', { src: url + '#t=0.1', controls: true, preload: 'metadata', playsinline: true }), h('a', { href: url, download: `pushups-${v.id}.mp4`, class: 'savelink' }, ic('download', 'sm'), 'Save to this device'));
      gone.className = '';
    });
    return gone;
  }
  const video = h('video', { src: '/media/' + v.id + '#t=0.1', controls: true, preload: 'metadata', playsinline: true });
  if (!v.delete_at) return video;
  return h('div', {}, h('div', { class: 'warn' }, ic('warning', 'sm fill'), `This video will be deleted ${when(v.delete_at)} to free up space.`,
    v.name === state.me ? h('a', { href: '/media/' + v.id, download: `pushups-${v.id}.mp4` }, ic('download', 'sm'), 'Download it first') : null), video);
}

function reviewChips(v) {
  const out = [];
  if (v.quest) out.push(h('div', { class: 'chip' }, ic('task_alt', 'sm'), `Quest: ${v.quest.name} (${v.quest.reps} push-ups, ${questPay(v.quest)} when accepted)`));
  for (const d of v.dares || []) out.push(h('div', { class: 'chip' }, ic('redeem', 'sm'), `Dare from ${d.from}: ${d.text}`));
  if (v.review_status === 'pending') out.push(h('div', { class: 'chip' }, ic('hourglass_top', 'sm'), v.name === state.me ? 'Waiting for a friend to review. It counts once they accept.' : 'Waiting for a review.'));
  else if (v.review_status === 'rejected') out.push(h('div', { class: 'chip bad' }, ic('block', 'sm'), v.reviewer ? `${v.reviewer} reported it: ${state.reviewReasons[v.review_reason] || 'not accepted'}${v.review_note ? ` ("${v.review_note}")` : ''}. The app checked the reason and agreed. It does not count.` : `${state.reviewReasons[v.review_reason] || 'Not accepted'}. It does not count.`));
  else if (v.review_reason === 'ai' || v.review_reason === 'ai-final' || v.review_reason === 'auto') out.push(h('div', { class: 'chip' }, ic('check_circle', 'sm'), `Done ${plural(v.count, 'push-up')}`, h('span', { class: 'mute' }, v.review_reason !== 'ai' ? '' : v.name === state.me ? ' · friends can report it for 24 hours' : v.confidence === 'high' ? '' : ' · the app was not sure, worth a look')));
  else if (v.reviewer) out.push(h('div', { class: 'chip' }, ic('check_circle', 'sm'), `Done ${plural(v.count, 'push-up')}. Accepted by ${v.reviewer}`));
  if (v.recount_from != null && v.review_status === 'approved') out.push(h('div', { class: 'chip' }, ic('edit', 'sm'), `${v.recounter || 'A friend'} counted ${v.count} instead of ${v.recount_from}`));
  return out.length ? h('div', {}, out) : null;
}

function renderFeed() {
  const feed = document.getElementById('feed');
  const names = curCrew() ? new Set([...curCrew().members]) : null;
  const items = state.feed.filter((v) => !names || names.has(v.name));
  if (!items.length) return feed.replaceChildren(h('div', { class: 'mute' }, state.crew.length > 1 ? 'No videos yet. Be the first.' : 'No videos yet. Invite a friend, then post your first push-ups.'));
  feed.replaceChildren(...[storageNote()].filter(Boolean), ...items.map((v) => h('div', { class: 'card post' },
    h('div', { class: 'meta' },
      h('div', {}, h('b', {}, v.name), h('span', { class: 'mute' }, ' · ' + ago(v.created))),
      h('div', { class: 'row' }, h('span', { class: 'cnt' }, ic('fitness_center', 'sm'), v.count),
        v.name === state.me ? h('button', { class: 'danger', title: 'Delete', onclick: async () => { if (confirm('Delete this video?')) { await api('/api/videos/' + v.id, { method: 'DELETE' }); refresh(); } } }, ic('delete', 'sm')) : null)),
    reviewChips(v), mediaBlock(v), reportBox(v))));
}

// a friend can watch a counted video and report it. A reason is required and the app checks it.
function reportBox(v) {
  if (v.name === state.me || v.review_reason !== 'ai' || v.deleted) return null;
  if (v.myReport) return h('div', { class: 'chip' }, ic(v.myReport.upheld ? 'gavel' : 'info', 'sm'), `You reported this. ${v.myReport.why}`);
  const box = h('div', { style: 'margin-top:10px' });
  const fix = () => {
    const num = h('input', { type: 'number', min: Math.max(1, Math.ceil(v.count / 2)), max: v.count - 1, value: v.count - 1, inputmode: 'numeric', style: 'width:90px;margin:0 8px 0 0' });
    const watched = h('input', { type: 'checkbox', style: 'width:auto;margin:0 8px 0 0' });
    const go = h('button', { onclick: async () => {
      go.disabled = true;
      try { const r = await post(`/api/videos/${v.id}/recount`, { watched: watched.checked, count: Number(num.value) }); toast(`Count changed to ${r.count}.`, 'check'); await refresh(); }
      catch (e) { toast(e.message, 'error'); go.disabled = false; }
    } }, 'Save count');
    box.replaceChildren(h('label', {}, `How many push-ups did you count? The app counted ${v.count}.`),
      h('div', { class: 'row', style: 'margin:8px 0;align-items:center' }, num, 'push-ups'),
      h('label', { class: 'row', style: 'margin:0 0 10px;align-items:center' }, watched, 'I watched the whole video'),
      h('div', { class: 'mute', style: 'margin-bottom:10px' }, 'You can only lower the count. Your friend sees that you changed it.'),
      h('div', { class: 'row' }, go, h('button', { class: 'ghost', onclick: () => box.replaceChildren(h('div', { class: 'row' }, fixBtn, btn)) }, 'Cancel')));
  };
  const fixBtn = v.recount_from == null && v.count > 1 ? h('button', { class: 'plain', onclick: fix }, ic('edit', 'sm'), 'Fix the count') : null;
  const open = () => {
    const pick = dd(Object.entries(state.reviewReasons).filter(([k]) => k !== 'expired' && (k !== 'dare' || (v.dares || []).length) && (k !== 'quest' || v.quest)).map(([k, t]) => [k, t]));
    const note = h('textarea', { rows: 3, maxlength: 280, placeholder: 'What exactly did you see, and where in the video? A real reason is required.', style: 'margin:8px 0;width:100%' });
    const watched = h('input', { type: 'checkbox', style: 'width:auto;margin:0 8px 0 0' });
    const go = h('button', { onclick: async () => {
      go.disabled = true;
      try {
        const r = await post(`/api/videos/${v.id}/report`, { watched: watched.checked, reason: pick.value, note: note.value });
        toast(r.upheld ? 'The app agreed. That video no longer counts.' : r.why, r.upheld ? 'gavel' : 'info');
        await refresh();
      } catch (e) { toast(e.message, 'error'); go.disabled = false; }
    } }, 'Send report');
    box.replaceChildren(h('label', {}, 'Why does it not count?'), pick, note,
      h('label', { class: 'row', style: 'margin:0 0 10px;align-items:center' }, watched, 'I watched the whole video'),
      h('div', { class: 'mute', style: 'margin-bottom:10px' }, 'The app checks your reason. If it holds up, the video is rejected. If not, it stays. Reports without a real reason are turned down.'),
      h('div', { class: 'row' }, go, h('button', { class: 'ghost', onclick: () => box.replaceChildren(h('div', { class: 'row' }, ...[fixBtn, btn].filter(Boolean))) }, 'Cancel')));
  };
  const btn = h('button', { class: 'plain', onclick: open }, ic('flag', 'sm'), 'Report this video');
  box.replaceChildren(h('div', { class: 'row' }, ...[fixBtn, btn].filter(Boolean)));
  return box;
}

// ---------- uploader + analysis ----------
// iPhones, Android phones and cameras make many kinds of video file, and some (a .MOV from the Files app, a
// .3gp from an old phone) arrive with an empty type. So the file NAME counts as well as the type.
const VIDEO_EXT = /\.(mp4|m4v|mov|qt|3gp|3gpp|3g2|webm|mkv|avi|mpe?g|mts|m2ts|ts|hevc|h265)$/i;
const VIDEO_ACCEPT = 'video/*,.mov,.mp4,.m4v,.qt,.3gp,.3g2,.webm,.mkv,.avi,.mpg,.mpeg,.hevc';
const isVideoFile = (f) => /^video\//i.test(f.type || '') || (!/^image\//i.test(f.type || '') && VIDEO_EXT.test(f.name || ''));
const isIOSDevice = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isPhotoFile = (f) => /^image\//i.test(f.type || '') || /\.(heic|heif|jpe?g|png|gif|webp|dng)$/i.test(f.name || '');
// the mime to upload with, guessed from the name when the phone left the type empty
const MIME_BY_EXT = { mov: 'video/quicktime', qt: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', '3gp': 'video/3gpp', '3gpp': 'video/3gpp', '3g2': 'video/3gpp2', mpg: 'video/mpeg', mpeg: 'video/mpeg', hevc: 'video/quicktime', h265: 'video/quicktime', mts: 'video/mp2t', m2ts: 'video/mp2t', ts: 'video/mp2t' };
const guessMime = (f) => (/^video\//i.test(f.type || '') ? f.type : MIME_BY_EXT[((f.name || '').match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()] || 'video/mp4');
// formats that many browsers and PCs cannot play: worth converting to a small MP4 before sending
const needsConvert = (f) => (!!f.type && !/^video\/(mp4|webm)$/i.test(f.type)) || /\.(mov|qt|hevc|h265|3gp|3gpp|3g2|mkv|avi|mpe?g|m4v)$/i.test(f.name || '');
function renderUploader() {
  // The last video made this page die (usually an iPhone out of memory)? Say so, and be gentler from now on.
  try {
    const busy = Number(localStorage.getItem('om.busy') || 0);
    if (busy) { localStorage.removeItem('om.busy'); if (Date.now() - busy < 15 * 60000) { localStorage.setItem('om.gentle', '1'); setTimeout(() => toast('The last video was too heavy for this phone and the page restarted. It will now shrink the video first and use less memory. Pick it again.', 'memory'), 400); } }
  } catch { /* private mode */ }
  const box = document.getElementById('uploader');
  const gallery = h('input', { type: 'file', accept: VIDEO_ACCEPT, style: 'display:none' });
  const camera = h('input', { type: 'file', accept: VIDEO_ACCEPT, capture: 'environment', style: 'display:none' }); // opens the phone camera
  const drop = h('div', { class: 'drop', onclick: () => gallery.click() }, ic('video_call', 'xl'),
    h('div', {}, 'Choose a push-up video, or drop it here', h('div', { class: 'mute', style: 'margin-top:4px' }, 'MP4, MOV (iPhone), M4V, 3GP, WebM or MKV. Whole body in frame, from the side works best. Your copy stays on this device; the cloud copy is deleted after a friend has reviewed it.')));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) start(e.dataTransfer.files[0]); });
  gallery.onchange = () => gallery.files[0] && start(gallery.files[0]);
  camera.onchange = () => camera.files[0] && start(camera.files[0]);
  box.replaceChildren(h('div', { class: 'card' },
    activeQuest ? h('div', { class: 'chip qbanner' }, ic('task_alt', 'sm'), h('div', {}, h('b', {}, `Quest: ${activeQuest.name}`), h('div', {}, `${activeQuest.text}. Film at least ${activeQuest.reps} push-ups. You earn ${questPay(activeQuest)} when a friend accepts it.`)), h('button', { class: 'ghost', onclick: () => { activeQuest = null; renderQuests(); renderUploader(); } }, 'Cancel')) : null,
    drop,
    h('div', { class: 'pick' }, h('button', { onclick: () => camera.click() }, ic('photo_camera', 'sm'), 'Record now'), h('button', { class: 'plain', onclick: () => gallery.click() }, ic('photo_library', 'sm'), 'From gallery')),
    gallery, camera, h('div', { id: 'work' }), h('div', { class: 'mute', style: 'margin-top:12px;font-size:12px' }, `Version ${APP_BUILD}`)));
}

// the very first thing, before anything can go wrong: leave a trace that a video was picked and which version of the page this is
function sendDiag(sid, stage, ok = true, info = '') { try { fetch('/api/diag', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid, stage, ok, info: `[${APP_BUILD}] ${info}`.slice(0, 900) }) }).catch(() => {}); } catch { /* never block the app */ } }
async function start(file) {
  sendDiag('pick', 'picked', true, `${file.name || 'video'}, ${(file.size / 1048576).toFixed(1)} MB, ${file.type || 'no type'} | ${navigator.userAgent}`);
  const work = document.getElementById('work');
  if (isPhotoFile(file) && !isVideoFile(file)) return toast('That is a photo, not a video. A Live Photo is a photo too. Record a normal video (Video mode in the camera) and pick that.', 'error');
  if (!isVideoFile(file)) return toast('Please choose a video file (MP4, MOV, M4V, 3GP, WebM or MKV).', 'error');
  if (file.size > 600 * 1024 * 1024) return toast('Video is over 600 MB. Please trim it first.', 'error');
  analysis = null;
  work.replaceChildren(h('div', { class: 'mute', style: 'margin-top:12px' }, 'Starting...')); // something on screen right away
  const letGo = await keepAwake();
  // If the page dies in the middle (an iPhone running out of memory on a big video), the next visit knows and uses a gentler way.
  const gentle = localStorage.getItem('om.gentle') === '1';
  try { localStorage.setItem('om.busy', String(Date.now())); } catch { /* private mode */ }
  let noFast = false; // set when the fast shrinking gave a bad copy of this video
  let pre = null; // a small copy made first (the phone then works on a small video, not a huge 4K one)
  let url = URL.createObjectURL(file);
  const status = h('div', { class: 'mute', style: 'margin-top:12px' }, 'Loading the pose network (first time takes a few seconds)...');
  const fill = h('div'); const bar = h('div', { class: 'bar' }, fill);
  work.replaceChildren(status, bar);
  // Always tell the person what is going on: the step, the progress, and if nothing moves for a while, that it is slow or stuck.
  let stage = 'loading the pose network', phase = status.textContent, last = Date.now();
  const sid = Math.random().toString(36).slice(2, 10);
  const fileInfo = `${file.name || 'video'}, ${(file.size / 1048576).toFixed(1)} MB, ${file.type || 'no type'} | ${navigator.userAgent}`;
  const diag = (stg, ok = true, info = '') => { try { return sendDiag(sid, stg, ok, info); } catch { /* ignore */ } try { fetch('/api/diag', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid, stage: stg, ok, info: info || fileInfo }) }).catch(() => {}); } catch { /* never block the app */ } };
  diag('start');
  const t0 = Date.now(), note = h('div', { class: 'mute', style: 'margin-top:6px' }, '');
  work.append(note);
  const say = (s, t) => { stage = s; phase = t; last = Date.now(); status.textContent = t; diag(s, true, s === 'counting' ? fileInfo : ''); };
  const watch = setInterval(() => {
    const quiet = (Date.now() - last) / 1000, total = Math.round((Date.now() - t0) / 1000);
    note.textContent = quiet > 90 ? `Nothing has moved for ${Math.round(quiet)} s. It looks stuck: close this page and open it again, then pick a shorter video.`
      : quiet > 12 ? `Still working (${total} s). This phone is slow on this step. Keep the screen on and stay on this page.`
      : `Working... ${total} s`;
  }, 1000);
  try {
    await loadModel((t) => say('loading the pose network', t));
    if (isIOSDevice() && (file.size > 15 * 1048576 || gentle) && canShrinkFast()) {
      say('making the video smaller', 'Making the video smaller first, so your phone can handle it...');
      try {
        const small = await Promise.race([shrinkFast(file, { maxBytes: (state.maxMB || 300) * 1048576, onProgress: (p) => { last = Date.now(); fill.style.width = p * 100 + '%'; status.textContent = `Making the video smaller first... ${Math.round(p * 100)}%`; } }), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 120000))]);
        if (small && small.size > 20000) { pre = small; URL.revokeObjectURL(url); url = URL.createObjectURL(small); }
      } catch (e) { console.warn('pre-shrink failed, using the original', e); }
      fill.style.width = '0%';
    }
    say('opening the video', 'Opening the video...');
    let video = await loadVideo(url);
    diag('video opened', true, `${video.videoWidth}x${video.videoHeight}, ${video.duration.toFixed(1)} s, ${pre ? 'small copy ' + (pre.size / 1048576).toFixed(1) + ' MB' : 'original'}`);
    const canvas = h('canvas'); const stage = h('div', { class: 'stage' }, canvas); // the picture and the skeleton are drawn together, so they always match
    video.style.display = 'none';
    video.muted = true; video.controls = false;
    let liveMax = 0;
    const live = h('div', { class: 'big' }, '0');
    work.replaceChildren(stage, bar, h('div', { class: 'result' }, live, h('div', { class: 'mute' }, 'push-ups so far')), status, note);
    const ctx = canvas.getContext('2d'); const draw = new DrawingUtils(ctx);
    video.pause();
    say('counting', 'Watching your video...');
    const onProgress = ({ k, total, frame, live: n, image }) => {
        last = Date.now(); phase = `Watching your video... ${Math.round(((k + 1) / total) * 100)}%`; status.textContent = phase;
        fill.style.width = ((k + 1) / total) * 100 + '%';
        if (canvas.width !== image.width) { canvas.width = image.width; canvas.height = image.height; }
        ctx.drawImage(image, 0, 0);
        if (frame.i) { draw.drawConnectors(frame.i, PoseLandmarker.POSE_CONNECTIONS, { color: '#22d3ee', lineWidth: Math.max(2, image.width / 200) }); draw.drawLandmarks(frame.i, { color: '#fff', radius: Math.max(2, image.width / 330) }); }
        if (n !== undefined) { liveMax = Math.max(liveMax, n); live.textContent = liveMax; } // the number you see never goes down while it watches
    };
    let again2 = false;
    // Fast push-ups need more pictures a second (at 10 a second a quick rep is only 6 to 9 frames and some get lost).
    // Short clips are cheap to look at closely, so they get more.
    const dur0 = video.duration || 0, slowPhone = isIOSDevice();
    const fps0 = dur0 <= 25 ? (slowPhone ? 15 : 20) : dur0 <= 50 ? 15 : 10;
    let out = await analyzeVideo(video, { fps: fps0, onProgress, cap: gentle ? 720 : undefined });
    // The small copy found nothing (a phone can store or turn a video differently): look at the original instead,
    // and then do not use the fast shrinking for this video.
    if (pre && out.result.count === 0) {
      diag('small copy counted 0, trying the original', false, `${out.result.confidence} | small ${video.videoWidth}x${video.videoHeight}`);
      say('counting', 'Looking at the original video instead...');
      noFast = true; pre = null; URL.revokeObjectURL(url); url = URL.createObjectURL(file);
      video = await loadVideo(url); video.style.display = 'none'; video.muted = true; video.controls = false; video.pause();
      diag('original opened', true, `${video.videoWidth}x${video.videoHeight}`);
      out = await analyzeVideo(video, { fps: fps0, onProgress, cap: 720 });
    }
    // Just short of what today needs (or of the quest)? Look again, slower and closer, before saying so.
    const me = state.crew.find((c) => c.name === state.me);
    const need = Math.max(activeQuest?.reps || 0, me && !me.doneToday ? Math.max(0, (me.todayTarget || 0) - (me.todayCount || 0)) : 0);
    if (need && out.result.count > 0 && out.result.count < need && out.result.count >= need - 2 && out.duration <= 120) {
      say('checking again', 'Close to the target, checking it again more closely...');
      const again = await analyzeVideo(video, { fps: 20, onProgress });
      if (again.result.count > out.result.count && again.result.confidence !== 'low') out = again;
      again2 = true;
    }
    // The shoulder-height method (feet up, hidden elbows) is the touchy one: the network's guesses differ a little from run to run, so one rep can slip.
    // Look a second time, closer, and keep the higher count if the two agree within 2 (a miss is more likely than an extra rep).
    if (out.result.method === 'shoulder-height' && out.result.count >= 3 && out.duration <= 90 && !again2) {
      say('double-checking', 'Double-checking the count...');
      const second = await analyzeVideo(video, { fps: 15, onProgress });
      if (second.result.confidence !== 'low' && Math.abs(second.result.count - out.result.count) <= 2 && second.result.count > out.result.count) out = second;
    }
    analysis = { file, ...out };
    try { localStorage.removeItem('om.busy'); } catch { /* private mode */ }
    if (out.result.count === 0 && out.result.confidence !== 'no-person') {
      // nothing counted although a person was seen: send the skeleton points (numbers only, no pictures) so this can be fixed
      const r3 = (a) => (a ? a.map((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000, Math.round(p.z * 1000) / 1000, Math.round((p.visibility ?? 0) * 100) / 100]) : null);
      try { fetch('/api/diag/frames', { method: 'POST', credentials: 'same-origin', keepalive: false, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid, build: APP_BUILD, fileInfo, result: { method: out.result.method, confidence: out.result.confidence, detected: out.result.detectedFrames, total: out.result.totalFrames }, frames: out.frames ? out.frames.map((f) => ({ t: Math.round(f.t * 1000) / 1000, i: r3(f.i), w: r3(f.w) })) : [] }) }).catch(() => {}); } catch { /* never block */ }
    }
    diag('counted', true, `${out.result.count} push-ups, ${out.result.method}, ${out.result.confidence}, ${out.duration.toFixed(0)} s`);
    showResult(work, url, out, file, pre, noFast);
  } catch (e) {
    try { localStorage.removeItem('om.busy'); } catch { /* private mode */ }
    diag('FAILED ' + stage, false, `${e && e.message ? e.message : String(e)} | ${fileInfo}`);
    const detail = `Stopped while ${stage}. ${e && e.message ? e.message : String(e)} | ${file.name || 'video'}, ${(file.size / 1048576).toFixed(1)} MB, ${file.type || 'no type'} | ${navigator.userAgent}`;
    work.replaceChildren(h('div', { class: 'err', style: 'margin-top:12px' }, h('b', {}, 'It did not work.'), h('div', {}, `It stopped while ${stage}. ${e && e.message ? e.message : 'Could not analyse this video.'}`)),
      h('div', { class: 'pick' }, h('button', { onclick: () => start(file) }, ic('refresh', 'sm'), 'Try again'),
        h('button', { class: 'plain', onclick: () => { try { navigator.clipboard.writeText(detail); toast('Details copied. Send them to the owner.', 'content_copy'); } catch { toast(detail, 'info'); } } }, ic('content_copy', 'sm'), 'Copy details')));
  } finally { clearInterval(watch); letGo(); }
}

const CONF_TEXT = {
  high: 'Confident count', medium: 'Fairly confident', low: 'Not sure, check it',
  'no-person': 'No person found', 'no-pushups': 'No push-ups found', 'no-plank': 'Not in push-up position', none: 'No push-ups found',
};

// Safari says "The string did not match the expected pattern" when a non-JSON answer is read as JSON: read it safely
async function readJson(res) { const t = await res.text(); try { return JSON.parse(t); } catch { return { error: res.ok ? '' : `Upload failed (${res.status}). Please try again.` }; } }
// a dropped connection (common on phones) is retried twice; an answer from the server is returned as it is
async function sendWithRetry(send) {
  for (let i = 0; ; i++) {
    try { return await send(); } catch (e) {
      if (i >= 2) throw new Error('The upload was cut off. Check your connection and try again.');
      await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
    }
  }
}

function showResult(work, url, { result, duration }, file, pre = null, noFast = false) {
  const r = result;
  const postBtn = h('button', {}, ic('send', 'sm'), 'Post to friends');
  const redo = h('button', { class: 'ghost', onclick: renderUploader }, 'Choose another');
  const preview = h('video', { src: url, controls: true, playsinline: true, style: 'width:100%;max-height:50vh;background:#000;border-radius:8px;margin-top:12px' });
  const postErr = h('div', { class: 'err', style: 'margin-top:10px;display:none' });
  const prevNote = h('div', { class: 'mute', style: 'margin-top:8px;display:none' }, 'This phone cannot show a preview of this video. That is fine: the count is done and the video can still be posted.');
  preview.addEventListener('error', () => { preview.style.display = 'none'; prevNote.style.display = ''; });
  const graph = h('canvas', { class: 'graph' });
  const conf = h('div', { class: 'conf ' + (r.confidence === 'none' ? 'none' : r.confidence) }, CONF_TEXT[r.confidence] || '');
  const notes = [];
  if (r.count === 0) notes.push(r.confidence === 'no-person' ? 'I could not see a person in this video. Film your whole body in the frame.' : r.confidence === 'no-plank' ? 'Push-ups only count on hands and feet: body in one straight line, legs straight, knees off the floor, whole body in the frame from head to feet.' : 'I did not see any full push-ups. Make sure your elbows bend and your whole body is in view.');
  if (r.count > 0 && r.confidence !== 'high') notes.push(`Check the video: a second method counted ${r.altCount}.`);
  let count = r.count; // you can lower it if the app counted too many, never raise it
  const questOn = () => (activeQuest && count >= activeQuest.reps && r.confidence === 'high' ? activeQuest : null);
  if (activeQuest) notes.push(questOn() ? `This counts for the quest "${activeQuest.name}" if friends do not report it.` : r.confidence !== 'high' && count >= activeQuest.reps ? `The app was not completely sure about this count, so it cannot count for the quest "${activeQuest.name}". Film it again, whole body in view.` : `The quest "${activeQuest.name}" needs ${activeQuest.reps} push-ups, so this posts as a normal video with no quest reward.`);
  if (r.count > 0 && state.crew.length > 1) notes.push('It counts at once. For 24 hours your friends can watch it and report it, with a reason the app checks. Real push-ups: straight body, knees off the floor.');
  if (r.count > 0) {
    const me = state.crew.find((c) => c.name === state.me);
    const total = (me?.todayCount || 0) + r.count, need = me?.todayTarget || 1;
    notes.push(me?.doneToday ? `Today's target of ${need} is already done. This adds to your total.`
      : total >= need ? `That reaches today's target of ${need}, so it keeps your streak and earns a key.`
      : `Today's target is ${need}. With this you would have ${total}, so you still need ${need - total} more today.`);
  }
  const bigNum = h('div', { class: 'big' }, count);
  const minus = h('button', { class: 'ghost icon', 'aria-label': 'One less', onclick: () => setCount(count - 1) }, ic('remove', 'sm'));
  const plus = h('button', { class: 'ghost icon', 'aria-label': 'One more', onclick: () => setCount(count + 1) }, ic('add', 'sm'));
  const setCount = (n) => { count = Math.max(1, Math.min(r.count, n)); bigNum.textContent = count; minus.disabled = count <= 1; plus.disabled = count >= r.count; if (activeQuest && r.count >= activeQuest.reps && count < activeQuest.reps) toast(`Below the quest target of ${activeQuest.reps}, so this will post without the quest.`, 'info'); };
  work.replaceChildren(
    h('div', { class: 'result' }, bigNum, h('div', {}, h('div', {}, 'push-ups counted'), conf, r.count > 0 ? h('div', { class: 'row', style: 'margin-top:6px' }, minus, plus, h('span', { class: 'mute' }, 'Too many? Lower it.')) : null),
      h('div', { style: 'margin-left:auto' }, h('div', { class: 'row' }, redo, postBtn))),
    postErr,
    h('div', { class: 'mute', style: 'margin-top:8px' }, notes.join(' ')),
    graph, preview, prevNote);
  requestAnimationFrame(() => drawGraph(graph, r));
  postBtn.disabled = r.count === 0;
  if (r.count > 0) setCount(count);
  // Start shrinking at once (a video over 8 MB, or an iPhone .mov): by the time you press Post it is mostly done.
  let prep = null, prepP = 0;
  if (pre && r.count > 0) prep = Promise.resolve(pre); // already made small before counting
  else if (!noFast && r.count > 0 && canShrinkFast() && (file.size > 8 * 1048576 || needsConvert(file))) {
    prep = Promise.race([shrinkFast(file, { maxBytes: (state.maxMB || 300) * 1048576, onProgress: (p) => (prepP = p) }), new Promise((_, no) => setTimeout(() => no(new Error('Shrinking took too long.')), Math.max(60, duration * 2) * 1000))]).catch((e) => { console.warn('fast shrink failed, using the slow way', e); return null; });
  }
  postBtn.onclick = async () => {
    postBtn.disabled = true; postBtn.textContent = 'Uploading...'; postErr.style.display = 'none';
    const letGo = await keepAwake();
    const trail = (st, ok = true, info = '') => { try { fetch('/api/diag', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: 'post', stage: st, ok, info: info || `${file.name || 'video'}, ${(file.size / 1048576).toFixed(1)} MB, ${file.type || 'no type'}` }) }).catch(() => {}); } catch { /* ignore */ } };
    trail('post pressed');
    try {
      const maxBytes = (state.maxMB || 300) * 1048576; // one request
      const partBytes = (state.partMB || 0) * 1048576; // the server takes bigger videos in parts of this size
      const maxUpload = partBytes ? (state.maxUploadMB || state.maxMB) * 1048576 : maxBytes;
      let payload = file;
      // iPhone videos (.mov, usually HEVC) do not play on many Android phones and PCs, and big ones cost storage:
      // try to convert them to a small MP4 here. Converting is fragile on iPhones (it needs the screen on and the
      // tab open), so if it fails, send the original as long as the server can take it.
      const isMov = needsConvert(file);
      // The shrinking started the moment the count was shown, while you were reading it. Wait for what is left.
      if (prep) {
        postBtn.textContent = `Making it smaller... ${Math.round(prepP * 100)}%`;
        const tick = setInterval(() => (postBtn.textContent = `Making it smaller... ${Math.round(prepP * 100)}%`), 250);
        const small = await prep; clearInterval(tick);
        if (small && small.size > 20000 && small.size < file.size) payload = small;
      }
      if (payload === file && (file.size > maxBytes || isMov) && canShrink()) {
        try {
          postBtn.textContent = 'Shrinking video... 0%';
          toast('Making the video smaller. Keep the screen on and this tab open.', 'compress');
          const small = await Promise.race([shrinkVideo(file, { maxBytes, onProgress: (p) => (postBtn.textContent = `Shrinking video... ${Math.round(p * 100)}%`) }),
            new Promise((_, no) => setTimeout(() => no(new Error('Shrinking took too long.')), (duration * 3 + 30) * 1000))]); // never hang here
          if (small.size > 20000 && small.size < file.size) payload = small;
        } catch (e) {
          if (file.size > maxUpload) throw e;
          console.warn('shrink failed, sending the original', e);
        }
      }
      if (payload.size > maxUpload) throw new Error(`This video is over ${Math.floor(maxUpload / 1048576)} MB. Use a shorter clip (under about 1 minute).`);
      postBtn.textContent = 'Uploading...';
      const type = /^video\//.test(payload.type || '') ? payload.type : guessMime(file);
      const q = new URLSearchParams({ day: localDay(), count, duration: duration.toFixed(1), method: r.method, confidence: r.confidence });
      if (questOn()) q.set('quest', questOn().id);
      const up0 = performance.now();
      let res;
      if (payload.size <= maxBytes) {
        res = await sendWithRetry(() => fetch('/api/videos?' + q, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': type }, body: payload }));
      } else {
        // big video: send it in parts, each retried on a weak connection, then post it
        const upload = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
        const parts = Math.ceil(payload.size / partBytes);
        for (let i = 0; i < parts; i++) {
          postBtn.textContent = `Uploading... ${Math.round((i / parts) * 100)}%`;
          const chunk = payload.slice(i * partBytes, Math.min(payload.size, (i + 1) * partBytes), 'application/octet-stream');
          const pr = await sendWithRetry(() => fetch(`/api/videos/part?upload=${upload}&n=${i}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: chunk }));
          if (!pr.ok) throw new Error((await readJson(pr)).error || 'Upload failed');
        }
        q.set('upload', upload); q.set('parts', parts); q.set('size', payload.size); q.set('type', type);
        res = await sendWithRetry(() => fetch('/api/videos?' + q, { method: 'POST', credentials: 'same-origin' }));
      }
      const body = await readJson(res);
      trail('server answered ' + res.status, res.ok, `${res.status} ${(body.error || '').slice(0, 200)} | ${payload.size} bytes sent as ${type}`);
      { const secs = (performance.now() - up0) / 1000; if (secs > 6 && payload.size / secs < 150000) { netw.upSlow = true; netw.times.push(secs * 1000); netBar(); toast('That upload was slow. Your Wi-Fi or signal is weak.', 'network_check'); } }
      if (!res.ok) throw new Error(body.error || `Upload failed (${res.status}).`);
      const st = body.streak;
      // The server has the video now. From here on nothing may show as a failed upload.
      try {
      localPut(body.id, payload); // your own copy stays on this device (the smaller one if it was shrunk; the original is still in your gallery)
      if (body.status === 'pending') toast('Posted. It counts once it is accepted.', 'hourglass_top');
      else if (body.keyEarned) toast(`Day ${st.streak} done. You earned a key${body.bonusKeys ? ` and ${body.bonusKeys} bonus` : ''}. Tomorrow: ${st.streak + 1} push-ups.`, 'key');
      else toast(st.doneToday ? `Posted. Day ${st.streak} done.` : `Posted. ${st.todayTarget - st.todayCount} more today to keep the streak.`, 'check_circle');
      } catch (e2) { console.warn('after-post step failed', e2); toast('Posted.', 'check_circle'); }
      activeQuest = null; try { renderUploader(); } catch { /* ignore */ } try { refresh(); } catch { /* ignore */ }
      return;
    } catch (e) { try { fetch('/api/diag', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: 'post', stage: 'FAILED posting', ok: false, info: `${e && e.message} | ${file.name || 'video'}, ${(file.size / 1048576).toFixed(1)} MB, ${file.type || 'no type'} | ${navigator.userAgent}` }) }).catch(() => {}); } catch { /* ignore */ } const why = (e && e.message) || 'Something went wrong.'; postErr.replaceChildren(h('b', {}, 'It was not posted. '), why, h('div', { class: 'mute', style: 'margin-top:6px' }, 'Nothing is lost: press Post again. If it keeps failing, copy the details and send them to the owner.'), h('button', { class: 'plain', style: 'margin-top:8px', onclick: () => { const d = `${why} | ${file.name || 'video'}, ${(file.size / 1048576).toFixed(1)} MB, ${file.type || 'no type'} | ${navigator.userAgent}`; try { navigator.clipboard.writeText(d); toast('Details copied.', 'content_copy'); } catch { toast(d, 'info'); } } }, ic('content_copy', 'sm'), 'Copy details')); postErr.style.display = ''; toast(why, 'error'); postBtn.disabled = false; postBtn.replaceChildren(ic('send', 'sm'), 'Post to friends'); }
    finally { letGo(); }
  };
}

function drawGraph(canvas, r) {
  const dpr = devicePixelRatio || 1;
  const W = (canvas.width = canvas.clientWidth * dpr), H = (canvas.height = canvas.clientHeight * dpr);
  const g = canvas.getContext('2d');
  const s = r.series.filter((v) => v != null);
  if (s.length < 2) return;
  const lo = Math.min(...s), hi = Math.max(...s), pad = 10 * dpr;
  const X = (i) => pad + (i / (r.series.length - 1)) * (W - 2 * pad);
  const Y = (v) => H - pad - ((v - lo) / (hi - lo || 1)) * (H - 2 * pad);
  const ink = getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || '#fff';
  g.strokeStyle = '#22d3ee'; g.lineWidth = 2.5 * dpr; g.beginPath();
  let pen = false;
  r.series.forEach((v, i) => { if (v == null) { pen = false; return; } pen ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); pen = true; });
  g.stroke();
  g.fillStyle = '#22d3ee';
  r.reps.forEach((rep, n) => {
    const i = Math.round((rep.t - r.t0) * r.fps); const v = r.series[i]; if (v == null) return;
    g.beginPath(); g.arc(X(i), Y(v), 5 * dpr, 0, 7); g.fill();
    g.fillStyle = ink; g.font = `${11 * dpr}px 'IBM Plex Sans', sans-serif`; g.fillText(n + 1, X(i) - 3 * dpr, Y(v) + 18 * dpr); g.fillStyle = '#22d3ee';
  });
}

boot();
