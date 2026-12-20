import { shrinkVideo, canShrink } from './shrink.js';
import { loadModel, loadVideo, analyzeVideo, DrawingUtils, PoseLandmarker } from './analyze.js';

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
const api = async (path, opts = {}) => {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const err = new Error(body.error || 'Request failed'); err.status = r.status; throw err; }
  return body;
};
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const inviteToken = new URLSearchParams(location.search).get('invite');
const clearInvite = () => history.replaceState(null, '', location.pathname);
function toast(msg, icon = 'info') { const t = h('div', { class: 'toast' }, ic(icon), h('span', {}, msg)); document.body.append(t); setTimeout(() => t.remove(), 4200); }
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60); if (hr < 24) return `${hr} h ago`;
  return `${Math.round(hr / 24)} d ago`;
}

// ---------- auth screen + landing ----------
const step = (n, icon, title, text) => h('div', { class: 'step card' }, h('div', { class: 'n' }, n), h('div', { class: 'ico' }, ic(icon)), h('h3', {}, title), h('p', {}, text));
const feature = (icon, title, text) => h('div', { class: 'feature' }, h('div', { class: 'ico' }, ic(icon)), h('h3', {}, title), h('p', {}, text));
const reward = (icon, title, text) => h('div', { class: 'rw' }, ic(icon, 'fill'), h('h3', {}, title), h('p', {}, text));

async function showAuth() {
  let mode = inviteToken ? 'join' : 'login';
  let inviter = null;
  if (inviteToken) { try { inviter = (await api('/api/invite/' + inviteToken)).inviter; } catch (e) { inviter = null; } }
  let status = {};
  try { status = await api('/api/status'); } catch { /* older self-hosted server */ }
  const msg = h('div', { class: 'err' });
  const name = h('input', { type: 'text', autocomplete: 'username', maxlength: 20 });
  const pin = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'current-password', maxlength: 12 });
  const setup = h('input', { type: 'password', autocomplete: 'off' });
  const setupWrap = h('div', { style: 'display:none' }, h('label', {}, 'Setup code (set by whoever deployed this app)'), setup);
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
      await post(mode === 'join' ? '/api/signup' : '/api/login', { name: name.value, pin: pin.value, invite: mode === 'join' ? inviteToken : undefined, setup: setup.value });
      boot();
    } catch (e) { msg.textContent = e.message; } finally { go.disabled = false; }
  };
  go.onclick = submit;
  pin.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
  const authCard = h('div', { class: 'auth', id: 'join' },
    inviteToken ? h('div', { class: 'card invite' }, ic('group_add', 'lg'), h('div', {}, inviter ? `${inviter} invited you. Sign up (or log in) and you will be friends.` : 'This invite link is expired or was already used.')) : null,
    h('div', { class: 'tabs' }, tLogin, tJoin),
    h('div', { class: 'card' }, h('label', {}, 'Name'), name, h('label', {}, 'PIN (4-12 digits)'), pin, setupWrap, msg, go),
    inviteToken ? null : h('p', { class: 'mute', style: 'text-align:center;margin-top:12px' }, 'Sign-up is by invite link from a friend. Or host your own copy, it is free and open source.'));

  app.replaceChildren(h('div', { class: 'landing' },
    h('div', { class: 'lnav' }, h('div', { class: 'brand' }, h('span', { class: 'logo' }, ic('fitness_center', 'fill')), 'Push-up Streak'),
      h('a', { class: 'btn', href: '#join', style: 'padding:9px 16px;font-size:15px;background:var(--violet);color:#fff' }, inviteToken ? 'Join' : 'Log in')),
    h('section', { class: 'hero' },
      h('span', { class: 'gem g1' }), h('span', { class: 'gem g2' }), h('span', { class: 'gem g3' }), h('span', { class: 'gem g4' }),
      h('div', { class: 'tag' }, ic('lock', 'sm'), 'Free, private, open source'),
      h('h1', { class: 'hero-title' }, 'One more push-up than yesterday. Do it with friends.'),
      h('p', { class: 'lead' }, 'Film a set. An AI counts the reps. Keep your streak, collect keys, open chests, win gems.'),
      h('a', { class: 'btn cta', href: '#join' }, inviteToken ? 'Join your friend' : 'Start your streak', ic('arrow_forward'))),
    authCard,

    h('h2', { class: 'sec' }, 'How it works'),
    h('div', { class: 'steps' },
      step(1, 'videocam', 'Film a set', 'Prop your phone up and get your whole body in frame. Filming from the side works best.'),
      step(2, 'neurology', 'AI counts the reps', 'A pose-detection network tracks your elbows and body and counts each rep. No tapping.'),
      step(3, 'local_fire_department', 'Keep the streak', 'Post it. Your friends see it and your streak grows. Miss a day and it starts over.')),

    h('h2', { class: 'sec' }, 'The daily ladder'),
    h('p', { class: 'sec-sub' }, 'Day 1 is 1 push-up. Day 2 is 2. The target rises by one each day, so it starts easy and gets serious.'),
    h('div', { class: 'ladder-card' },
      h('div', { class: 'ladder' }, ...[1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30].map((n) => h('div', { class: 'rung' }, h('div', { class: 'bar-v', style: `height:${Math.max(10, Math.round((n / 30) * 130))}px` }), h('div', { class: 'nn' }, n), h('div', { class: 'd' }, 'day ' + n)))),
      h('p', {}, 'Day 30 is 30 push-ups. Day 100 is 100. How far can your crew go?')),

    h('h2', { class: 'sec' }, 'Earn rewards for showing up'),
    h('p', { class: 'sec-sub' }, 'Every finished day pays one key. Keys open chests, and chests are a roulette.'),
    h('div', { class: 'rewards' },
      reward('key', 'One key a day', 'Finish the day\'s target and a key lands in your vault. It is yours to keep, even if you delete the video.'),
      reward('inventory_2', 'Chests and a roulette', 'Spend 3 keys to spin the wheel. You can win gems, a key back, or a rest pass.'),
      reward('diamond', 'Gems', 'Gems stack up in the vault. Collect 12 and you can craft a rest pass, so you never depend on luck alone.'),
      reward('bedtime', 'Rest pass for sick days', 'A 10% slice of the wheel. Use it on a day you cannot train: your streak survives and the target does not jump.')),

    h('h2', { class: 'sec' }, 'Why it sticks'),
    h('div', { class: 'features' },
      feature('groups', 'Accountability', 'Your friends see who posted today and who has not. Nothing motivates like a crew.'),
      feature('shield_lock', 'Private by design', 'Videos are visible only to you and your invited friends. Sign-up is by invite link only.'),
      feature('3d_rotation', 'Any camera angle', 'Counting uses the 3D angle of your elbows, so you can film from the side or at an angle.'),
      feature('bolt', 'Instant feedback', 'See the rep count and a graph of every push-up before you post, on your own device.')),

    h('div', { class: 'final' }, h('h2', {}, 'Ready for day 1?'), h('p', { class: 'lead' }, 'It takes one push-up to start. Invite a friend and see who lasts longer.'),
      h('a', { class: 'btn cta', href: '#join' }, 'Create your account', ic('arrow_forward'))),
    h('footer', { class: 'foot' }, 'Push-up Streak · ', h('a', { href: 'https://github.com/jakubkrizan/pushup-streak', target: '_blank', rel: 'noopener' }, 'Open source on GitHub'), ' · Pose detection by MediaPipe')));
  setMode(mode);
}

// ---------- main screen ----------
let state = null;
let analysis = null; // { file, result, duration, frames }

async function boot() {
  try { await api('/api/me'); } catch { return showAuth(); }
  if (inviteToken) {
    try { const r = await post('/api/invite/accept', { token: inviteToken }); setTimeout(() => toast(`You and ${r.friend} are now friends.`, 'handshake'), 300); }
    catch (e) { if (!/already used|expired|own invite/.test(e.message) || /own invite/.test(e.message)) setTimeout(() => toast(e.message, 'error'), 300); }
    clearInvite();
  }
  await refresh(true);
}

async function refresh(first) {
  state = await api('/api/state?today=' + localDay());
  if (first) renderShell();
  renderToday(); renderCrew(); renderFeed();
}

function renderShell() {
  app.replaceChildren(
    h('header', { class: 'top' }, h('div', { class: 'brand' }, h('span', { class: 'logo' }, ic('fitness_center', 'fill')), 'Push-up Streak'),
      h('div', { class: 'row' }, h('span', { class: 'mute' }, state.me),
        h('button', { class: 'ghost icon', title: 'Log out', onclick: async () => { await api('/api/logout', { method: 'POST' }); showAuth(); } }, ic('logout', 'sm')))),
    h('div', { id: 'today' }),
    h('div', { id: 'wallet', class: 'wallet' }),
    h('div', { class: 'row between' }, h('h2', { style: 'margin:34px 0 12px' }, 'You and your friends'), h('button', { class: 'ghost', onclick: makeInvite }, ic('person_add', 'sm'), 'Invite a friend')),
    h('div', { id: 'invite' }),
    h('div', { id: 'crew', class: 'board' }),
    h('h2', {}, 'Post today\'s push-ups'), h('div', { id: 'uploader' }),
    h('h2', {}, 'Feed'), h('div', { id: 'feed' }));
  renderUploader();
}

async function makeInvite() {
  const box = document.getElementById('invite');
  try {
    const { token, days } = await api('/api/invites', { method: 'POST' });
    const link = `${location.origin}/?invite=${token}`;
    const field = h('input', { type: 'text', readonly: true, value: link, style: 'margin:0' });
    const copy = h('button', {}, ic('content_copy', 'sm'), 'Copy');
    copy.onclick = async () => { try { await navigator.clipboard.writeText(link); } catch { field.select(); document.execCommand('copy'); } copy.replaceChildren(ic('check', 'sm'), 'Copied'); };
    box.replaceChildren(h('div', { class: 'card invite-card' },
      h('div', { class: 'mute', style: 'margin-bottom:10px' }, `Send this link to one friend. It works once and expires in ${days} days. When they sign up you are friends.`),
      h('div', { class: 'row' }, field, copy)));
    field.select();
  } catch (e) { toast(e.message, 'error'); }
}

// today card: progress ring, target, sick-day button; and the wallet strip under it
function renderToday() {
  const me = state.crew.find((c) => c.name === state.me) || {};
  const w = state.wallet;
  const need = me.todayTarget || 1, have = me.todayCount || 0, done = !!me.doneToday, rested = !!me.restedToday;
  const C = 2 * Math.PI * 62;
  const frac = done ? 1 : Math.min(1, have / need);
  const ring = h('div', { class: 'ring' }, h('div', { class: 'mid' }, h('b', {}, have), h('span', {}, `of ${need}`)));
  // SVG needs its own namespace, so it is written as markup rather than built with h()
  ring.insertAdjacentHTML('afterbegin', `<svg width="150" height="150" viewBox="0 0 150 150"><circle class="track" cx="75" cy="75" r="62" fill="none" stroke-width="13"/><circle class="fillc" cx="75" cy="75" r="62" fill="none" stroke-width="13" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg>`);
  requestAnimationFrame(() => ring.querySelector('.fillc').setAttribute('stroke-dashoffset', C * (1 - frac)));

  let title, text;
  if (rested) { title = 'Rest day'; text = `Your ${me.streak}-day streak is safe. Tomorrow you need ${need}.`; }
  else if (done) { title = `Day ${me.streak} done`; text = `${have} push-ups, target was ${need}. Tomorrow you need ${me.streak + 1}.`; }
  else if (me.streak) { title = `Day ${need} of your streak`; text = `Do ${need} push-up${need === 1 ? '' : 's'} today${have ? `, ${need - have} to go` : ''}. Your streak ends tonight if you miss it.`; }
  else { title = 'Start your streak'; text = `Do ${need} push-up today. That is all it takes.`; }

  const actions = [];
  if (done) actions.push(h('span', { class: 'badge-done' }, ic('check_circle', 'sm fill'), 'Done for today'));
  if (!done && !rested && me.streak > 0) {
    actions.push(w.passes > 0
      ? h('button', { class: 'ghost', onclick: useRest }, ic('bedtime', 'sm'), `Sick day: use a rest pass (${w.passes})`)
      : h('button', { class: 'ghost', onclick: openVault }, ic('bedtime', 'sm'), 'No rest pass yet'));
  }
  document.getElementById('today').replaceChildren(h('div', { class: 'today' }, ring, h('div', {}, h('h1', {}, title), h('p', {}, text), h('div', { class: 'row' }, actions))));

  const can = w.keys >= w.chestCost;
  document.getElementById('wallet').replaceChildren(
    h('div', { class: 'coin keys' }, ic('key', 'fill'), h('div', {}, h('b', {}, w.keys), h('small', {}, 'keys'))),
    h('div', { class: 'coin' }, ic('diamond', 'fill'), h('div', {}, h('b', {}, w.gems), h('small', {}, 'gems'))),
    h('div', { class: 'coin' }, ic('bedtime', 'fill'), h('div', {}, h('b', {}, w.passes), h('small', {}, 'rest passes'))),
    h('button', { class: can ? '' : 'violet', onclick: openVault }, ic('inventory_2'), can ? 'Open a chest' : `Vault (${w.chestCost} keys per chest)`));
}

async function useRest() {
  if (!confirm('Use one rest pass for today? Your streak stays alive and tomorrow\'s target does not go up.')) return;
  try { await post('/api/rest', { day: localDay() }); toast('Rest day set. Get well soon, your streak is safe.', 'bedtime'); await refresh(); }
  catch (e) { toast(e.message, 'error'); }
}

// ---------- vault: roulette wheel ----------
const SEG = ['#7b5cff', '#4b35c8', '#6a4cf0', '#3a2aa0', '#5a40e0'];
function drawWheel(canvas, prizes) {
  const S = 640, c = canvas.getContext('2d'), R = S / 2;
  canvas.width = canvas.height = S;
  let a = 0;
  prizes.forEach((p, i) => {
    const sweep = (p.weight / 100) * Math.PI * 2;
    c.beginPath(); c.moveTo(R, R); c.arc(R, R, R - 8, a - Math.PI / 2, a + sweep - Math.PI / 2); c.closePath();
    c.fillStyle = p.kind === 'pass' ? '#c4ff4d' : SEG[i % SEG.length]; c.fill();
    c.lineWidth = 4; c.strokeStyle = '#0d0b1e'; c.stroke();
    c.save(); c.translate(R, R); c.rotate(a + sweep / 2); c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = p.kind === 'pass' ? '#0d0b1e' : '#fff';
    const glyph = p.kind === 'gems' ? 'diamond' : p.kind === 'keys' ? 'key' : 'bedtime';
    if (p.kind === 'gems') { c.font = "800 54px 'Outfit'"; c.fillText(p.n, 0, -R * 0.74); }
    c.font = "500 52px 'Material Symbols Rounded'"; c.fillText(glyph, 0, p.kind === 'gems' ? -R * 0.56 : -R * 0.66);
    c.restore();
    a += sweep;
  });
  c.beginPath(); c.arc(R, R, R - 8, 0, 7); c.lineWidth = 10; c.strokeStyle = '#1d1a40'; c.stroke();
}

async function openVault() {
  await document.fonts.load("500 52px 'Material Symbols Rounded'").catch(() => {});
  await document.fonts.load("800 54px 'Outfit'").catch(() => {});
  let w = state.wallet, rot = 0, busy = false;
  const prizes = w.prizes;
  const canvas = h('canvas', { class: 'wheel' });
  const win = h('div', { class: 'win' }, 'Spin to see what is inside.');
  const spin = h('button', { style: 'width:100%;font-size:18px;padding:15px' });
  const craft = h('button', { class: 'violet' }, ic('bedtime', 'sm'), 'Craft');
  const stats = h('div', { class: 'row', style: 'justify-content:center;gap:18px;color:var(--mute)' });
  const veil = h('div', { class: 'veil', onclick: (e) => e.target === veil && close() });
  const close = () => { if (!busy) { veil.remove(); refresh(); } };
  const paint = () => {
    stats.replaceChildren(h('span', {}, ic('key', 'sm fill'), ` ${w.keys} keys`), h('span', {}, ic('diamond', 'sm fill'), ` ${w.gems} gems`), h('span', {}, ic('bedtime', 'sm fill'), ` ${w.passes} passes`));
    spin.replaceChildren(ic('inventory_2'), `Open chest, ${w.chestCost} keys`);
    spin.disabled = busy || w.keys < w.chestCost;
    craft.disabled = busy || w.gems < w.passGems || w.passes >= w.maxPasses;
    craft.replaceChildren(ic('bedtime', 'sm'), `Craft for ${w.passGems} gems`);
  };
  spin.onclick = async () => {
    busy = true; paint(); win.textContent = '';
    try {
      const r = await post('/api/spin');
      // find a random point inside the winning slice, then turn the wheel so it stops under the pointer
      const landed = r.prize.converted ? 'gems-m' : r.prize.id;
      let from = 0; for (const p of prizes) { if (p.id === landed) break; from += p.weight; }
      const slice = prizes.find((p) => p.id === landed);
      const theta = ((from + slice.weight * (0.15 + Math.random() * 0.7)) / 100) * 360;
      rot += 360 * 6 + ((((-theta - rot) % 360) + 360) % 360);
      canvas.style.transform = `rotate(${rot}deg)`;
      await new Promise((ok) => setTimeout(ok, 5200));
      w = r.wallet; state.wallet = w;
      win.replaceChildren(ic(r.prize.kind === 'pass' ? 'bedtime' : r.prize.kind === 'keys' ? 'key' : 'diamond', 'fill'), ' ' + (r.prize.kind === 'pass' ? 'A rest pass!' : r.prize.kind === 'keys' ? 'One key back' : `${r.prize.n} gems`));
      if (r.prize.converted) win.append(h('div', { class: 'mute' }, 'Your pass slots were full, so it paid gems.'));
    } catch (e) { win.textContent = e.message; }
    busy = false; paint();
  };
  craft.onclick = async () => {
    try { const r = await post('/api/craft'); w = r.wallet; state.wallet = w; win.replaceChildren(ic('bedtime', 'fill'), ' Rest pass crafted'); paint(); }
    catch (e) { win.textContent = e.message; }
  };
  veil.append(h('div', { class: 'vault' },
    h('button', { class: 'ghost icon x', onclick: close, title: 'Close' }, ic('close', 'sm')),
    h('h3', {}, 'Your vault'), h('div', { class: 'mute' }, 'One key per finished day. Every chest is a spin.'),
    h('div', { class: 'wheel-wrap' }, canvas, h('div', { class: 'wheel-hub' }, ic('inventory_2', 'lg'))),
    h('div', { class: 'odds' }, ...prizes.map((p) => h('span', {}, `${p.label} ${p.weight}%`))),
    win, h('div', { style: 'margin:12px 0' }, stats), spin,
    h('div', { class: 'craft' }, h('div', {}, h('b', {}, 'Rest pass'), h('div', { class: 'mute' }, 'For a sick day. Holds up to ' + w.maxPasses + '.')), craft)));
  document.body.append(veil);
  drawWheel(canvas, prizes);
  paint();
}

// ---------- crew + feed ----------
function renderCrew() {
  document.getElementById('crew').replaceChildren(...state.crew.map((c) => h('div', { class: 'pal' + (c.name === state.me ? ' me' : '') },
    h('div', { class: 'avatar' }, c.name.slice(0, 1).toUpperCase()),
    h('div', {}, h('div', { class: 'nm' }, c.name, c.restedToday ? h('span', { class: 'pill' }, ic('bedtime', 'sm'), 'resting') : h('span', { class: 'pill ' + (c.doneToday ? 'done' : '') }, c.doneToday ? 'done' : `${c.todayPushups}/${c.todayTarget} today`)),
      h('div', { class: 'sub' }, `best ${c.best} · ${c.totalPushups} push-ups · ${c.gems} gems`)),
    h('div', { class: 'streak-n' }, h('span', {}, ic('local_fire_department', 'fill'), c.streak), h('small', {}, c.streak === 1 ? 'day' : 'days')))));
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
  if (v.deleted) return h('div', { class: 'gone' }, ic('delete_sweep', 'lg'), 'This video was deleted to free up space. The push-ups still count.');
  const video = h('video', { src: '/media/' + v.id + '#t=0.1', controls: true, preload: 'metadata', playsinline: true });
  if (!v.delete_at) return video;
  return h('div', {}, h('div', { class: 'warn' }, ic('warning', 'sm fill'), `This video will be deleted ${when(v.delete_at)} to free up space.`,
    v.name === state.me ? h('a', { href: '/media/' + v.id, download: `pushups-${v.id}.mp4` }, ic('download', 'sm'), 'Download it first') : null), video);
}

function renderFeed() {
  const feed = document.getElementById('feed');
  if (!state.feed.length) return feed.replaceChildren(h('div', { class: 'mute' }, state.crew.length > 1 ? 'No videos yet. Be the first.' : 'No videos yet. Invite a friend, then post your first push-ups.'));
  feed.replaceChildren(...[storageNote()].filter(Boolean), ...state.feed.map((v) => h('div', { class: 'card post' },
    h('div', { class: 'meta' },
      h('div', {}, h('b', {}, v.name), h('span', { class: 'mute' }, ' · ' + ago(v.created))),
      h('div', { class: 'row' }, h('span', { class: 'cnt' }, ic('fitness_center', 'sm'), v.count),
        v.name === state.me ? h('button', { class: 'danger', title: 'Delete', onclick: async () => { if (confirm('Delete this video?')) { await api('/api/videos/' + v.id, { method: 'DELETE' }); refresh(); } } }, ic('delete', 'sm')) : null)),
    mediaBlock(v))));
}

// ---------- uploader + analysis ----------
function renderUploader() {
  const box = document.getElementById('uploader');
  const gallery = h('input', { type: 'file', accept: 'video/*', style: 'display:none' });
  const camera = h('input', { type: 'file', accept: 'video/*', capture: 'environment', style: 'display:none' }); // opens the phone camera
  const drop = h('div', { class: 'drop', onclick: () => gallery.click() }, ic('video_call', 'xl'),
    h('div', {}, 'Choose a push-up video, or drop it here', h('div', { class: 'mute', style: 'margin-top:4px' }, 'MP4, MOV or WebM. Big videos are shrunk for you. Whole body in frame, from the side works best.')));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) start(e.dataTransfer.files[0]); });
  gallery.onchange = () => gallery.files[0] && start(gallery.files[0]);
  camera.onchange = () => camera.files[0] && start(camera.files[0]);
  box.replaceChildren(h('div', { class: 'card' }, drop,
    h('div', { class: 'pick' }, h('button', { onclick: () => camera.click() }, ic('photo_camera', 'sm'), 'Record now'), h('button', { class: 'violet', onclick: () => gallery.click() }, ic('photo_library', 'sm'), 'From gallery')),
    gallery, camera, h('div', { id: 'work' })));
}

async function start(file) {
  const work = document.getElementById('work');
  if (!file.type.startsWith('video/')) return toast('Please choose a video file.', 'error');
  if (file.size > 600 * 1024 * 1024) return toast('Video is over 600 MB. Please trim it first.', 'error');
  analysis = null;
  const url = URL.createObjectURL(file);
  const status = h('div', { class: 'mute', style: 'margin-top:12px' }, 'Loading the pose network (first time takes a few seconds)...');
  const fill = h('div'); const bar = h('div', { class: 'bar' }, fill);
  work.replaceChildren(status, bar);
  try {
    await loadModel();
    const video = await loadVideo(url);
    const canvas = h('canvas'); const stage = h('div', { class: 'stage' }, video, canvas);
    video.muted = true; video.controls = false;
    const live = h('div', { class: 'big' }, '0');
    work.replaceChildren(stage, bar, h('div', { class: 'result' }, live, h('div', { class: 'mute' }, 'push-ups so far')), status);
    const ctx = canvas.getContext('2d'); const draw = new DrawingUtils(ctx);
    video.pause();
    status.textContent = 'Watching your video...';
    const out = await analyzeVideo(video, {
      onProgress: ({ k, total, frame, live: n }) => {
        fill.style.width = ((k + 1) / total) * 100 + '%';
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (frame.i) { draw.drawConnectors(frame.i, PoseLandmarker.POSE_CONNECTIONS, { color: '#c4ff4d', lineWidth: 4 }); draw.drawLandmarks(frame.i, { color: '#fff', radius: 3 }); }
        if (n !== undefined) live.textContent = n;
      },
    });
    analysis = { file, ...out };
    showResult(work, url, out, file);
  } catch (e) {
    work.replaceChildren(h('div', { class: 'err', style: 'margin-top:12px' }, e.message || 'Could not analyse this video.'));
  }
}

const CONF_TEXT = {
  high: 'Confident count', medium: 'Fairly confident', low: 'Not sure, check it',
  'no-person': 'No person found', 'no-pushups': 'No push-ups found', none: 'No push-ups found',
};

function showResult(work, url, { result, duration }, file) {
  const r = result;
  const postBtn = h('button', {}, ic('send', 'sm'), 'Post to friends');
  const redo = h('button', { class: 'ghost', onclick: renderUploader }, 'Choose another');
  const preview = h('video', { src: url, controls: true, playsinline: true, style: 'width:100%;max-height:50vh;background:#000;border-radius:14px;margin-top:12px' });
  const graph = h('canvas', { class: 'graph' });
  const conf = h('div', { class: 'conf ' + (r.confidence === 'none' ? 'none' : r.confidence) }, CONF_TEXT[r.confidence] || '');
  const notes = [];
  if (r.count === 0) notes.push(r.confidence === 'no-person' ? 'I could not see a person in this video. Film your whole body in the frame.' : 'I did not see any full push-ups. Make sure your elbows bend and your whole body is in view.');
  if (r.count > 0 && r.confidence !== 'high') notes.push(`Check the video: a second method counted ${r.altCount}.`);
  if (r.count > 0) {
    const me = state.crew.find((c) => c.name === state.me);
    const total = (me?.todayCount || 0) + r.count, need = me?.todayTarget || 1;
    notes.push(me?.doneToday ? `Today's target of ${need} is already done. This adds to your total.`
      : total >= need ? `That reaches today's target of ${need}, so it keeps your streak and earns a key.`
      : `Today's target is ${need}. With this you would have ${total}, so you still need ${need - total} more today.`);
  }
  work.replaceChildren(
    h('div', { class: 'result' }, h('div', { class: 'big' }, r.count), h('div', {}, h('div', {}, 'push-ups counted'), conf),
      h('div', { style: 'margin-left:auto' }, h('div', { class: 'row' }, redo, postBtn))),
    h('div', { class: 'mute', style: 'margin-top:8px' }, notes.join(' ')),
    graph, preview);
  requestAnimationFrame(() => drawGraph(graph, r));
  postBtn.disabled = r.count === 0;
  postBtn.onclick = async () => {
    postBtn.disabled = true; postBtn.textContent = 'Uploading...';
    try {
      const maxBytes = (state.maxMB || 300) * 1048576;
      let payload = file;
      if (file.size > maxBytes) {
        if (!canShrink()) throw new Error(`This video is over ${state.maxMB} MB and your browser cannot shrink it. Use a shorter clip.`);
        postBtn.textContent = 'Shrinking video... 0%';
        toast('Shrinking the video to fit. Keep this tab open.', 'compress');
        payload = await shrinkVideo(file, { maxBytes, onProgress: (p) => (postBtn.textContent = `Shrinking video... ${Math.round(p * 100)}%`) });
        if (payload.size > maxBytes) throw new Error(`Still over ${state.maxMB} MB after shrinking. Use a shorter clip (under about 1 minute).`);
        postBtn.textContent = 'Uploading...';
      }
      const q = new URLSearchParams({ day: localDay(), count: r.count, duration: duration.toFixed(1), method: r.method, confidence: r.confidence });
      const res = await fetch('/api/videos?' + q, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': payload.type || 'video/mp4' }, body: payload });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Upload failed');
      const st = body.streak;
      if (body.keyEarned) toast(`Day ${st.streak} done. You earned a key. Tomorrow: ${st.streak + 1} push-ups.`, 'key');
      else toast(st.doneToday ? `Posted. Day ${st.streak} done.` : `Posted. ${st.todayTarget - st.todayCount} more today to keep the streak.`, 'check_circle');
      renderUploader(); refresh();
    } catch (e) { toast(e.message, 'error'); postBtn.disabled = false; postBtn.replaceChildren(ic('send', 'sm'), 'Post to friends'); }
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
  g.strokeStyle = '#9d85ff'; g.lineWidth = 2.5 * dpr; g.beginPath();
  let pen = false;
  r.series.forEach((v, i) => { if (v == null) { pen = false; return; } pen ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); pen = true; });
  g.stroke();
  g.fillStyle = '#c4ff4d';
  r.reps.forEach((rep, n) => {
    const i = Math.round((rep.t - r.t0) * r.fps); const v = r.series[i]; if (v == null) return;
    g.beginPath(); g.arc(X(i), Y(v), 5 * dpr, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = `${11 * dpr}px Outfit, sans-serif`; g.fillText(n + 1, X(i) - 3 * dpr, Y(v) + 18 * dpr); g.fillStyle = '#c4ff4d';
  });
}

boot();
