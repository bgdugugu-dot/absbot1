const $ = (id) => document.getElementById(id);
const canvas = $('page');
const paint = canvas.getContext('2d', { alpha: false });
let ws, state, retry = 0, retryTimer, noticeTimer, viewport = { width: 390, height: 700 };

// --- Connection ---
const send = (type, values) => { if (ws?.readyState === 1) ws.send(JSON.stringify({ type, ...values })); };

async function connect() {
  clearTimeout(retryTimer);
  if (ws && ws.readyState < 2) return;
  let session;
  try { session = await fetch('/session', { cache: 'no-store' }); } catch { return again(); }
  if (session.status === 401) return showLogin();
  if (!session.ok) return again();
  if (ws && ws.readyState < 2) return;
  $('login').hidden = true;
  $('app').hidden = false;
  const socket = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`);
  socket.binaryType = 'blob';
  socket.onopen = () => { retry = 0; fit(); };
  socket.onmessage = ({ data }) => (typeof data === 'string' ? message(JSON.parse(data)) : frame(data));
  socket.onclose = () => { if (ws === socket) again(); };
}

function again() {
  if (!$('login').hidden) return;
  $('app').hidden = false;
  $('status').textContent = 'Not connected. Check that the VPS is running.';
  retryTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 10_000));
}

function showLogin() { $('app').hidden = true; $('login').hidden = false; }

$('login').onsubmit = async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    const res = await fetch('/login', { method: 'POST', body: $('token').value.trim() });
    if (!res.ok) throw new Error(res.status === 401 ? 'That token is not right.' : 'The server had a problem. Try again.');
    $('token').value = '';
    $('login').hidden = true;
    connect();
  } catch (err) {
    $('login-error').textContent = err instanceof TypeError ? 'Cannot reach the server. Check that the VPS is running.' : err.message;
  }
};

// iOS drops the connection in the background without telling the page.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { const old = ws; ws = null; old?.close(); clearTimeout(retryTimer); } else { retry = 0; connect(); }
});

// --- Picture: decode one frame at a time and skip to the newest ---
let decoding = false, waiting = null;
async function frame(blob) {
  if (decoding) { waiting = blob; return; }
  decoding = true;
  try {
    const image = await createImageBitmap(blob);
    if (canvas.width !== image.width || canvas.height !== image.height) { canvas.width = image.width; canvas.height = image.height; }
    paint.drawImage(image, 0, 0);
    image.close();
    $('status').textContent = '';
  } catch { /* a damaged frame is replaced by the next one */ }
  decoding = false;
  if (waiting) { const next = waiting; waiting = null; frame(next); }
}

function message(m) {
  if (m.type === 'state') {
    state = m;
    viewport = m.viewport;
    const tab = m.tabs.find((t) => t.id === m.active);
    if (document.activeElement !== $('address')) $('address').value = !tab || tab.url === 'about:blank' ? '' : tab.url;
    $('count').textContent = m.tabs.length;
    canvas.setAttribute('aria-label', `Remote page: ${tab?.title || 'blank'}`);
    drawTabs();
  } else if (m.type === 'error') notice(m.message);
}

function notice(text) {
  clearTimeout(noticeTimer);
  $('notice').textContent = text;
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4000);
}

// --- Size: the remote page takes the size of the space it has here ---
let fitTimer;
const fit = () => send('resize', { width: $('view').clientWidth, height: $('view').clientHeight });
new ResizeObserver(() => { clearTimeout(fitTimer); fitTimer = setTimeout(fit, 250); }).observe($('view'));
const vv = window.visualViewport;
const room = () => { document.documentElement.style.setProperty('--height', `${vv.height}px`); window.scrollTo(0, 0); };
vv?.addEventListener('resize', room);
vv?.addEventListener('scroll', () => window.scrollTo(0, 0));

// --- Touch ---
let touch = null, glide;
const remote = (e) => {
  const box = canvas.getBoundingClientRect();
  return { x: (e.clientX - box.left) * viewport.width / box.width, y: (e.clientY - box.top) * viewport.height / box.height, scale: viewport.width / box.width };
};
canvas.addEventListener('pointerdown', (e) => {
  if (touch) return;
  cancelAnimationFrame(glide);
  canvas.setPointerCapture(e.pointerId);
  const p = remote(e);
  touch = { id: e.pointerId, start: p, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, time: e.timeStamp, sent: 0, moved: false, dx: 0, dy: 0, vx: 0, vy: 0 };
  if (document.activeElement === $('address')) $('address').blur();
});
canvas.addEventListener('pointermove', (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  if (!touch.moved && Math.hypot(e.clientX - touch.startX, e.clientY - touch.startY) < 8) return;
  touch.moved = true;
  const dx = touch.x - e.clientX, dy = touch.y - e.clientY, dt = Math.max(1, e.timeStamp - touch.time);
  touch.vx = 0.7 * (dx / dt) + 0.3 * touch.vx;
  touch.vy = 0.7 * (dy / dt) + 0.3 * touch.vy;
  Object.assign(touch, { x: e.clientX, y: e.clientY, time: e.timeStamp, dx: touch.dx + dx, dy: touch.dy + dy });
  if (e.timeStamp - touch.sent > 30) flush(touch, e.timeStamp);
});
function flush(t, now) {
  if (t.dx || t.dy) send('scroll', { x: t.start.x, y: t.start.y, dx: t.dx * t.start.scale, dy: t.dy * t.start.scale });
  t.dx = t.dy = 0; t.sent = now;
}
canvas.addEventListener('pointerup', (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  const t = touch; touch = null;
  if (!t.moved) return send('tap', { x: t.start.x, y: t.start.y });
  flush(t, e.timeStamp);
  if (e.timeStamp - t.time > 80) return;
  let last = performance.now();
  glide = requestAnimationFrame(function step(now) {
    const dt = now - last; last = now;
    t.dx += t.vx * dt; t.dy += t.vy * dt;
    const slow = 0.997 ** dt; t.vx *= slow; t.vy *= slow;
    if (now - t.sent > 30) flush(t, now);
    if (Math.hypot(t.vx, t.vy) > 0.04) glide = requestAnimationFrame(step); else flush(t, now);
  });
});
canvas.addEventListener('pointercancel', () => { touch = null; });
canvas.addEventListener('wheel', (e) => { e.preventDefault(); const p = remote(e); send('scroll', { x: p.x, y: p.y, dx: e.deltaX, dy: e.deltaY }); }, { passive: false });

// Buttons and the page must not close the keyboard when touched.
for (const el of [canvas, $('keys'), $('keyboard')]) el.addEventListener('mousedown', (e) => e.preventDefault());

// --- Typing: a hidden field opens the keyboard and passes everything on ---
const typing = $('typing');
const refill = () => { typing.value = '  '; typing.setSelectionRange(1, 1); }; // Backspace needs something to delete
typing.addEventListener('focus', () => { refill(); setTyping(true); });
typing.addEventListener('blur', () => setTyping(false));
function setTyping(on) {
  $('keys').hidden = !on;
  $('keyboard').setAttribute('aria-pressed', on);
  $('app').classList.toggle('typing', on);
}
typing.addEventListener('beforeinput', (e) => {
  if (e.isComposing || e.inputType === 'insertCompositionText') return;
  e.preventDefault();
  if (e.inputType.startsWith('delete')) send('key', { key: 'Backspace' });
  else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') send('key', { key: 'Enter' });
  else { const text = e.data ?? e.dataTransfer?.getData('text/plain'); if (text) send('text', { text }); }
});
typing.addEventListener('compositionend', (e) => { if (e.data) send('text', { text: e.data }); setTimeout(refill); });
$('keyboard').onclick = () => (document.activeElement === typing ? typing.blur() : typing.focus({ preventScroll: true }));
$('keys').onclick = (e) => { const key = e.target.dataset?.key; if (key) send('key', { key }); };
$('paste').onclick = async () => {
  try { const text = await navigator.clipboard.readText(); if (text) send('text', { text }); } catch { notice('Pasting was not allowed.'); }
};

// --- Address and tools ---
$('bar').onsubmit = (e) => { e.preventDefault(); const url = $('address').value.trim(); if (url) send('navigate', { url }); $('address').blur(); };
$('address').onfocus = () => setTimeout(() => $('address').select());
for (const id of ['back', 'forward', 'reload']) $(id).onclick = () => send(id);
$('new').onclick = () => send('newTab');
$('tabs').onclick = () => { typing.blur(); drawTabs(); $('sheet').showModal(); };
$('done').onclick = () => $('sheet').close();
$('sheet').onclick = (e) => { if (e.target === $('sheet')) $('sheet').close(); };

function drawTabs() {
  $('list').replaceChildren(...(state?.tabs || []).map((tab) => {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.className = 'open';
    if (tab.id === state.active) open.setAttribute('aria-current', 'true');
    const name = document.createElement('strong');
    const url = document.createElement('small');
    const blank = tab.url === 'about:blank';
    name.textContent = tab.title || (blank ? 'New tab' : tab.url);
    url.textContent = blank ? '' : tab.url;
    open.append(name, url);
    open.onclick = () => { send('selectTab', { id: tab.id }); $('sheet').close(); };
    const close = document.createElement('button');
    close.setAttribute('aria-label', `Close ${name.textContent}`);
    close.innerHTML = '<svg><use href="#i-close"/></svg>';
    close.onclick = () => send('closeTab', { id: tab.id });
    li.append(open, close);
    return li;
  }));
}

connect();
