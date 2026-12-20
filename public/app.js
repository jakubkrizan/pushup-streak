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
const api = async (path, opts = {}) => {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const err = new Error(body.error || 'Request failed'); err.status = r.status; throw err; }
  return body;
};
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const inviteToken = new URLSearchParams(location.search).get('invite');
const clearInvite = () => history.replaceState(null, '', location.pathname);
function toast(msg) { const t = h('div', { class: 'toast' }, msg); document.body.append(t); setTimeout(() => t.remove(), 3500); }
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60); if (hr < 24) return `${hr} h ago`;
  return `${Math.round(hr / 24)} d ago`;
}

// ---------- auth screen ----------
const step = (n, icon, title, text) => h('div', { class: 'step card' }, h('div', { class: 'ico' }, icon), h('div', { class: 'num' }, 'Step ' + n), h('h3', {}, title), h('p', {}, text));
const feature = (icon, title, text) => h('div', { class: 'feature' }, h('div', { class: 'ico' }, icon), h('h3', {}, title), h('p', {}, text));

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
      await api(mode === 'join' ? '/api/signup' : '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.value, pin: pin.value, invite: mode === 'join' ? inviteToken : undefined, setup: setup.value }) });
      boot();
    } catch (e) { msg.textContent = e.message; } finally { go.disabled = false; }
  };
  go.onclick = submit;
  pin.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
  const authCard = h('div', { class: 'auth', id: 'join' },
    inviteToken ? h('div', { class: 'card invite' }, inviter ? `🤝 ${inviter} invited you. Sign up (or log in) and you'll be friends.` : 'This invite link is expired or was already used.') : null,
    h('div', { class: 'tabs' }, tLogin, tJoin),
    h('div', { class: 'card' }, h('label', {}, 'Name'), name, h('label', {}, 'PIN (4-12 digits)'), pin, setupWrap, msg, go),
    inviteToken ? null : h('p', { class: 'mute', style: 'text-align:center;margin-top:12px;font-size:13px' }, 'New here? Sign-up is by invite link from a friend, or you can host your own copy: it is free and open source.'));
  app.replaceChildren(h('div', { class: 'landing' },
    h('section', { class: 'hero' },
      h('div', { class: 'badge' }, 'Free · Private · Open source'),
      h('h1', { class: 'hero-title' }, 'One more push-up than yesterday.', h('br'), h('span', { class: 'accent' }, 'Do it with your friends.')),
      h('p', { class: 'lead' }, 'Film your push-ups. AI counts every rep. Your crew sees your streak, and nobody wants to be the one who breaks it.'),
      h('a', { class: 'btn cta', href: '#join' }, inviteToken ? 'Join your friend' : 'Start your streak')),
    authCard,
    h('section', {}, h('h2', {}, 'How it works'),
      h('div', { class: 'steps' },
        step('1', '🎥', 'Film a set', 'Prop your phone up, get your whole body in the frame, do your push-ups. Filming from the side works best.'),
        step('2', '🤖', 'AI counts the reps', 'A pose-detection network tracks your elbows and body and counts each rep. No tapping, no counting out loud.'),
        step('3', '🔥', 'Keep the streak', 'Post the video. Your friends see it, and your streak grows. Miss a day and it starts over.'))),
    h('section', {}, h('h2', {}, 'The daily ladder'),
      h('div', { class: 'card ladder-card' },
        h('p', { class: 'lead', style: 'margin-top:0' }, 'Day 1 is 1 push-up. Day 2 is 2. Day 3 is 3. The target goes up by one every day, so it starts easy and gets serious.'),
        h('div', { class: 'ladder' }, ...[1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30].map((n) => h('div', { class: 'rung' }, h('div', { class: 'bar-v', style: `height:${Math.max(8, Math.round((n / 30) * 100))}px` }), h('div', { class: 'n' }, n), h('div', { class: 'd' }, 'day ' + n)))),
        h('p', { class: 'mute', style: 'margin-bottom:0' }, 'Day 30 is 30 push-ups. Day 100 is 100. How far can your crew go?'))),
    h('section', {}, h('h2', {}, 'Why it sticks'),
      h('div', { class: 'features' },
        feature('👥', 'Accountability', 'Your friends see who posted today and who has not. Nothing motivates like a crew.'),
        feature('🔒', 'Private by design', 'Videos are only visible to you and your invited friends. Sign-up is by invite link only.'),
        feature('📐', 'Not tied to one camera angle', 'Counting uses the 3D angle of your elbows, not where you stand in the frame, so you can film from the side or at an angle.'),
        feature('⚡', 'Instant feedback', 'See your rep count and a graph of every push-up before you post, on your own device.'),
        feature('🆓', 'Free and open source', 'No ads, no subscription, no account with a big company. Run it yourself if you like.'),
        feature('🏆', 'Friendly competition', 'A leaderboard of streaks, best runs and total push-ups for you and your friends.'))),
    h('section', { class: 'final card' },
      h('h2', { style: 'margin-top:0' }, 'Ready for day 1?'),
      h('p', { class: 'lead' }, 'It takes one push-up to start. Invite a friend and see who lasts longer.'),
      h('a', { class: 'btn cta', href: '#join' }, 'Create your account')),
    h('footer', { class: 'foot mute' }, 'Push-up Streak · ', h('a', { href: 'https://github.com/jakubkrizan/pushup-streak', target: '_blank', rel: 'noopener' }, 'Open source on GitHub'), ' · Pose detection by MediaPipe')));
  setMode(mode);
}

// ---------- main screen ----------
let state = null;
let analysis = null; // { file, result, duration, frames }

async function boot() {
  try { await api('/api/me'); } catch { return showAuth(); }
  if (inviteToken) {
    try { const r = await api('/api/invite/accept', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: inviteToken }) }); setTimeout(() => toast(`You and ${r.friend} are now friends 🤝`), 300); }
    catch (e) { if (!/already used|expired|own invite/.test(e.message) || /own invite/.test(e.message)) setTimeout(() => toast(e.message), 300); }
    clearInvite();
  }
  await refresh(true);
}

async function refresh(first) {
  state = await api('/api/state?today=' + localDay());
  if (first) renderShell();
  renderCrew(); renderFeed();
}

function renderShell() {
  app.replaceChildren(
    h('header', { class: 'top' }, h('h1', {}, '💪 Push-up Streak'),
      h('div', { class: 'row' }, h('span', { class: 'mute' }, state.me),
        h('button', { class: 'ghost', onclick: async () => { await api('/api/logout', { method: 'POST' }); showAuth(); } }, 'Log out'))),
    h('div', { id: 'banner' }),
    h('div', { class: 'row between', style: 'margin-top:28px' }, h('h2', { style: 'margin:0' }, 'You & your friends'), h('button', { class: 'ghost', onclick: makeInvite }, '+ Invite a friend')),
    h('div', { id: 'invite' }),
    h('div', { id: 'crew', class: 'crew', style: 'margin-top:10px' }),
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
    const copy = h('button', {}, 'Copy');
    copy.onclick = async () => { try { await navigator.clipboard.writeText(link); } catch { field.select(); document.execCommand('copy'); } copy.textContent = 'Copied ✓'; };
    box.replaceChildren(h('div', { class: 'card', style: 'margin-top:10px' },
      h('div', { class: 'mute', style: 'margin-bottom:8px' }, `Send this link to one friend. It works once and expires in ${days} days. When they sign up you're friends.`),
      h('div', { class: 'row' }, field, copy)));
    field.select();
  } catch (e) { toast(e.message); }
}

function renderCrew() {
  const me = state.crew.find((c) => c.name === state.me);
  const banner = document.getElementById('banner');
  const need = me ? me.todayTarget : 1, have = me ? me.todayCount : 0;
  banner.replaceChildren(h('div', { class: 'card', style: 'margin-top:10px' },
    me?.doneToday
      ? `✅ Day ${me.streak} done: ${have} push-ups (needed ${need}). Tomorrow you need ${me.streak + 1}.`
      : `${me?.streak ? `🔥 Day ${need} of your streak. ` : 'Start your streak: '}Do ${need} push-up${need === 1 ? '' : 's'} today${have ? ` (${have} so far, ${need - have} to go)` : ''}.${me?.streak ? ' Your streak ends tonight if you miss it.' : ''}`));
  document.getElementById('crew').replaceChildren(...state.crew.map((c) => h('div', { class: 'member' + (c.name === state.me ? ' me' : '') },
    h('div', { class: 'nm' }, c.name),
    h('div', { class: 'fire' }, '🔥 ' + c.streak, h('small', {}, ' day' + (c.streak === 1 ? '' : 's'))),
    h('span', { class: 'pill ' + (c.doneToday ? 'done' : 'todo') }, c.doneToday ? `done · ${c.todayPushups}/${c.todayTarget}` : `${c.todayPushups}/${c.todayTarget} today`),
    h('div', { class: 'mute', style: 'margin-top:6px;font-size:12px' }, `best ${c.best} · ${c.totalPushups} total`))));
}

const when = (ms) => {
  const hrs = Math.max(0, Math.round((ms - Date.now()) / 36e5));
  const day = new Date(ms).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  return hrs < 1 ? 'within the hour' : hrs < 48 ? `in about ${hrs} hours (${day})` : `on ${day}`;
};

function storageNote() {
  const pct = state.storage?.usedPct ?? 0;
  if (pct < 60) return null;
  return h('div', { class: 'mute', style: 'margin-bottom:10px;font-size:13px' }, `Storage is ${pct}% full. To make room, the oldest videos get a 2-day warning and are then deleted. The push-up counts and streaks are kept. Download yours if you want to keep them.`);
}

// a normal video, a video with a deletion warning, or a note that it was removed
function mediaBlock(v) {
  if (v.deleted) return h('div', { class: 'gone' }, '🗑 This video was deleted to free up space. The push-ups still count.');
  const video = h('video', { src: '/media/' + v.id, controls: true, preload: 'metadata', playsinline: true });
  if (!v.delete_at) return video;
  return h('div', {}, h('div', { class: 'warn' }, `⚠️ This video will be deleted ${when(v.delete_at)} to free up space.`,
    v.name === state.me ? h('a', { href: '/media/' + v.id, download: `pushups-${v.id}.mp4` }, 'Download it first') : null), video);
}

function renderFeed() {
  const feed = document.getElementById('feed');
  if (!state.feed.length) return feed.replaceChildren(h('div', { class: 'mute' }, state.crew.length > 1 ? 'No videos yet. Be the first.' : 'No videos yet. Invite a friend, then post your first push-ups.'));
  feed.replaceChildren(storageNote(), ...state.feed.map((v) => h('div', { class: 'card post' },
    h('div', { class: 'meta' },
      h('div', {}, h('b', {}, v.name), h('span', { class: 'mute' }, ' · ' + ago(v.created))),
      h('div', { class: 'row' }, h('span', { class: 'cnt' }, v.count + ' push-ups'),
        v.name === state.me ? h('button', { class: 'danger', onclick: async () => { if (confirm('Delete this video?')) { await api('/api/videos/' + v.id, { method: 'DELETE' }); refresh(); } } }, 'Delete') : null)),
    mediaBlock(v))));
}

// ---------- uploader + analysis ----------
function renderUploader() {
  const box = document.getElementById('uploader');
  const input = h('input', { type: 'file', accept: 'video/*', style: 'display:none' });
  const drop = h('div', { class: 'drop', onclick: () => input.click() }, 'Tap to choose a push-up video, or drop it here', h('div', { class: 'mute', style: 'margin-top:6px' }, 'MP4 / MOV / WebM. Big videos are shrunk automatically. Film your whole body, from the side works best.'));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) start(e.dataTransfer.files[0]); });
  input.onchange = () => input.files[0] && start(input.files[0]);
  box.replaceChildren(h('div', { class: 'card' }, drop, input, h('div', { id: 'work' })));
}

async function start(file) {
  const work = document.getElementById('work');
  if (!file.type.startsWith('video/')) return toast('Please choose a video file.');
  if (file.size > 600 * 1024 * 1024) return toast('Video is over 600 MB. Please trim it first.');
  analysis = null;
  const url = URL.createObjectURL(file);
  const status = h('div', { class: 'mute', style: 'margin-top:12px' }, 'Loading the pose network (first time takes a few seconds)…');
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
    status.textContent = 'Watching your video…';
    const out = await analyzeVideo(video, {
      onProgress: ({ k, total, frame, live: n }) => {
        fill.style.width = ((k + 1) / total) * 100 + '%';
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (frame.i) { draw.drawConnectors(frame.i, PoseLandmarker.POSE_CONNECTIONS, { color: '#ff7a1a', lineWidth: 4 }); draw.drawLandmarks(frame.i, { color: '#fff', radius: 3 }); }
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
  const post = h('button', {}, 'Post to friends');
  const redo = h('button', { class: 'ghost', onclick: renderUploader }, 'Choose another');
  const preview = h('video', { src: url, controls: true, playsinline: true, style: 'width:100%;max-height:50vh;background:#000;border-radius:12px;margin-top:12px' });
  const graph = h('canvas', { class: 'graph' });
  const conf = h('span', { class: 'conf ' + (r.confidence === 'none' ? 'none' : r.confidence) }, CONF_TEXT[r.confidence] || '');
  const notes = [];
  if (r.count === 0) notes.push(r.confidence === 'no-person' ? 'I could not see a person in this video. Film your whole body in the frame.' : 'I did not see any full push-ups. Make sure your elbows bend and your whole body is in view.');
  if (r.count > 0 && r.confidence !== 'high') notes.push(`Check the video: a second method counted ${r.altCount}.`);
  if (r.count > 0) {
    const me = state.crew.find((c) => c.name === state.me);
    const total = (me?.todayCount || 0) + r.count, need = me?.todayTarget || 1;
    notes.push(me?.doneToday ? `Today's target of ${need} is already done. This adds to your total.`
      : total >= need ? `That reaches today's target of ${need}, so it keeps your streak (day ${need}).`
      : `Today's target is ${need}. With this you'd have ${total}, so you still need ${need - total} more today.`);
  }
  work.replaceChildren(
    h('div', { class: 'result' }, h('div', { class: 'big' }, r.count), h('div', {}, h('div', {}, 'push-ups counted'), conf),
      h('div', { style: 'margin-left:auto' }, h('div', { class: 'row' }, redo, post))),
    h('div', { class: 'mute', style: 'margin-top:8px' }, notes.join(' ')),
    graph, preview);
  requestAnimationFrame(() => drawGraph(graph, r));
  post.disabled = r.count === 0;
  post.onclick = async () => {
    post.disabled = true; post.textContent = 'Uploading…';
    try {
      const maxBytes = (state.maxMB || 300) * 1048576;
      let payload = file;
      if (file.size > maxBytes) {
        if (!canShrink()) throw new Error(`This video is over ${state.maxMB} MB and your browser cannot shrink it. Use a shorter clip.`);
        post.textContent = 'Shrinking video… 0%';
        toast('Shrinking the video to fit. Keep this tab open.');
        payload = await shrinkVideo(file, { maxBytes, onProgress: (p) => (post.textContent = `Shrinking video… ${Math.round(p * 100)}%`) });
        if (payload.size > maxBytes) throw new Error(`Still over ${state.maxMB} MB after shrinking. Use a shorter clip (under about 1 minute).`);
        post.textContent = 'Uploading…';
      }
      const q = new URLSearchParams({ day: localDay(), count: r.count, duration: duration.toFixed(1), method: r.method, confidence: r.confidence });
      const res = await fetch('/api/videos?' + q, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': payload.type || 'video/mp4' }, body: payload });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Upload failed');
      const st = body.streak;
      toast(st.doneToday ? `Posted! Day ${st.streak} done 🔥 Tomorrow: ${st.streak + 1} push-ups` : `Posted. ${st.todayTarget - st.todayCount} more today to keep the streak.`);
      renderUploader(); refresh();
    } catch (e) { toast(e.message); post.disabled = false; post.textContent = 'Post to friends'; }
  };
}

function drawGraph(canvas, r) {
  const dpr = devicePixelRatio || 1;
  const W = (canvas.width = canvas.clientWidth * dpr), H = (canvas.height = canvas.clientHeight * dpr);
  const g = canvas.getContext('2d'); g.scale(1, 1);
  const s = r.series.filter((v) => v != null);
  if (s.length < 2) return;
  const lo = Math.min(...s), hi = Math.max(...s), pad = 10 * dpr;
  const X = (i) => pad + (i / (r.series.length - 1)) * (W - 2 * pad);
  const Y = (v) => H - pad - ((v - lo) / (hi - lo || 1)) * (H - 2 * pad);
  g.strokeStyle = '#ff7a1a'; g.lineWidth = 2 * dpr; g.beginPath();
  let pen = false;
  r.series.forEach((v, i) => { if (v == null) { pen = false; return; } pen ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); pen = true; });
  g.stroke();
  g.fillStyle = '#35d07f';
  r.reps.forEach((rep, n) => {
    const i = Math.round((rep.t - r.t0) * r.fps); const v = r.series[i]; if (v == null) return;
    g.beginPath(); g.arc(X(i), Y(v), 5 * dpr, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = `${11 * dpr}px system-ui`; g.fillText(n + 1, X(i) - 3 * dpr, Y(v) + 18 * dpr); g.fillStyle = '#35d07f';
  });
}

boot();
