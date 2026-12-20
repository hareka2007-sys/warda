/* وردة (0) - واجهة التطبيق. بدون أي مفاتيح سرية: مفتاح Gemini بيتحفظ في متصفح الطالب بس. */
(function () {
'use strict';
const HUE = window.HUE;
const cfg = window.WARDA_CONFIG || {};
const DEMO = !cfg.SUPABASE_URL || /^YOUR_/.test(cfg.SUPABASE_URL) || !cfg.SUPABASE_PUBLISHABLE_KEY || /^YOUR_/.test(cfg.SUPABASE_PUBLISHABLE_KEY);
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const GEMINI_URL = 'https://aistudio.google.com/apikey';
const DAY = 86400000;
const PREVIEW = !!(window.WARDA_CONFIG && window.WARDA_CONFIG.PREVIEW);

/* ---------- تخزين ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('warda:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('warda:' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem('warda:' + k); } catch (e) {} }
};
const S = {
  chat: LS.get('chat', []), lectures: LS.get('lectures', []), lecText: LS.get('lectext', {}),
  wrongs: LS.get('wrongs', []), notes: LS.get('notes', []), plan: LS.get('plan', null), stats: LS.get('stats', {}),
  gpaRows: LS.get('gpa', [{ name: 'Math 1', h: 3, g: 'A-' }, { name: 'Physics 1', h: 3, g: 'B+' }]),
  active: LS.get('active', null), sessions: LS.get('sessions', []), confused: LS.get('confused', []), curId: LS.get('curId', null), theme: LS.get('theme', 'mix'), fb: LS.get('fb', {}), updated: LS.get('updated', 0),
  style: LS.get('style', 'fun'), spiritual: LS.get('spiritual', 1), autoRead: LS.get('autoread', 0),
  tasks: LS.get('tasks', []), trash: LS.get('trash', {}), ts: LS.get('ts', {}), lecDel: LS.get('lecDel', {}), lecSrv: LS.get('lecSrv', {})
};
// تنضيف علامات المسح الأقدم من ٦٠ يوم
(function pruneTrash() {
  const cut = Date.now() - 60 * DAY; let any = false;
  Object.keys(S.trash || {}).forEach(k => { Object.keys(S.trash[k] || {}).forEach(id => { if (+S.trash[k][id] < cut) { delete S.trash[k][id]; any = true; } }); });
  if (any) LS.set('trash', S.trash);
})();
const SYNCED = ['wrongs', 'notes', 'plan', 'stats', 'gpaRows', 'sessions', 'confused', 'style', 'spiritual', 'tasks', 'trash', 'ts'];
const COLL = ['tasks', 'notes', 'wrongs', 'confused']; // بتتدمج بالـid، مش بتستبدل
const LSKEY = { chat: 'chat', lectures: 'lectures', lecText: 'lectext', wrongs: 'wrongs', notes: 'notes', plan: 'plan', stats: 'stats', gpaRows: 'gpa', active: 'active', theme: 'theme', fb: 'fb', sessions: 'sessions', confused: 'confused', curId: 'curid', style: 'style', spiritual: 'spiritual', tasks: 'tasks', autoRead: 'autoread', trash: 'trash', ts: 'ts' };
let sb = null, session = null, pushTimer = null, pullAt = 0, lecFailAt = 0;
const LEC_RETRY = 20000; // لو الجدول لسه مش موجود، بنحاول تاني كل دقيقة بدل ما نقفل المزامنة خالص
function lecBlocked() { return lecFailAt > 0 && (Date.now() - lecFailAt) < LEC_RETRY; }
function save(...keys) {
  keys.forEach(k => {
    let ok = LS.set(LSKEY[k], S[k]);
    if (!ok && k === 'sessions') { while (!ok && S.sessions.length > 1) { S.sessions.pop(); ok = LS.set('sessions', S.sessions); } }
    if (!ok && k === 'chat') { S.chat = S.chat.slice(-10); LS.set('chat', S.chat); }
    if (!ok && k === 'lecText') toast('مساحة التخزين امتلت. امسح محاضرات قديمة من الأدوات.');
  });
  const touched = keys.filter(k => SYNCED.indexOf(k) >= 0);
  if (touched.length) {
    const now = Date.now();
    S.ts = S.ts || {}; touched.forEach(k => { S.ts[k] = now; }); LS.set('ts', S.ts);
    S.updated = now; LS.set('updated', S.updated);
    schedulePush();
  }
}
function mergeSessions(a, b) {
  const m = new Map();
  (a || []).concat(b || []).forEach(r => { if (!r || !r.id) return; const o = m.get(r.id); if (!o || r.ts > o.ts) m.set(r.id, r); });
  return Array.from(m.values()).sort((x, y) => (y.pin ? 1 : 0) - (x.pin ? 1 : 0) || y.ts - x.ts).slice(0, 30);
}
/* ---------- المزامنة: دمج بدل استبدال ---------- */
function stamp(r) { return Math.max(+r.ts || 0, +r.at || 0, +r.created || 0, +r.doneAt || 0, +r.updated || 0); }
function buried(kind, id) { return +(((S.trash || {})[kind] || {})[id] || 0); }
function bury(kind, id) { if (!id) return; S.trash = S.trash || {}; (S.trash[kind] = S.trash[kind] || {})[id] = Date.now(); }
function unionList(a, b, kind) {
  const m = new Map();
  (a || []).forEach(r => { if (r && r.id) m.set(r.id, r); });
  (b || []).forEach(r => { if (!r || !r.id) return; const o = m.get(r.id); if (!o || stamp(r) >= stamp(o)) m.set(r.id, r); });
  const out = []; m.forEach((r, id) => { if (buried(kind, id) <= stamp(r)) out.push(r); });
  return out;
}
function mergeRemote(remote) {
  if (!remote || typeof remote !== 'object') return false;
  const lts = S.ts || {}, rts = remote.ts || {}, next = {};
  // ١) الليستات اللي ليها id: اتحاد بالـid + اللي اتمسح ميرجعش
  COLL.forEach(k => {
    if (!Array.isArray(remote[k])) return;
    let m = unionList(S[k], remote[k], k);
    if (k === 'notes') m = m.sort((a, b) => (+b.at || 0) - (+a.at || 0)).slice(0, 100);
    if (k === 'confused') m = m.sort((a, b) => (+b.ts || 0) - (+a.ts || 0)).slice(0, 30);
    next[k] = m;
  });
  if (Array.isArray(remote.sessions)) next.sessions = mergeSessions(S.sessions, remote.sessions).filter(r => buried('sessions', r.id) <= stamp(r));
  // ٢) علامات المسح
  if (remote.trash && typeof remote.trash === 'object') {
    const tr = S.trash || {};
    Object.keys(remote.trash).forEach(kind => {
      const o = Object.assign({}, tr[kind] || {}), b = remote.trash[kind] || {};
      Object.keys(b).forEach(id => { o[id] = Math.max(+o[id] || 0, +b[id] || 0); });
      tr[kind] = o;
    });
    S.trash = tr;
  }
  // ٣) الإحصائيات: الأعلى لكل مادة، مفيش فقدان تقدم
  if (remote.stats && typeof remote.stats === 'object') {
    const o = Object.assign({}, S.stats || {});
    Object.keys(remote.stats).forEach(n => {
      const a = o[n] || { a: 0, c: 0 }, b = remote.stats[n] || { a: 0, c: 0 };
      o[n] = { a: Math.max(+a.a || 0, +b.a || 0), c: Math.max(+a.c || 0, +b.c || 0) };
    });
    next.stats = o;
  }
  // ٤) الخطة: إعدادات الأحدث + اتحاد اللي اتخلص
  if (remote.plan && typeof remote.plan === 'object') {
    const a = S.plan, b = remote.plan;
    if (!a || typeof a !== 'object') next.plan = b;
    else {
      const newer = (+rts.plan || 0) > (+lts.plan || 0) ? b : a, older = newer === a ? b : a;
      next.plan = Object.assign({}, older, newer, { done: Object.assign({}, older.done || {}, newer.done || {}), tdone: Object.assign({}, older.tdone || {}, newer.tdone || {}) });
    }
  }
  // ٥) الباقي: الأحدث يفوز
  ['gpaRows', 'style', 'spiritual'].forEach(k => {
    if (remote[k] === undefined) return;
    const lt = +lts[k] || 0, rt = +rts[k] || 0;
    if (rt > lt || (lt === 0 && remote[k] !== null)) next[k] = remote[k];
  });
  // ٦) التطبيق
  let changed = false;
  Object.keys(next).forEach(k => {
    if (JSON.stringify(S[k]) === JSON.stringify(next[k])) return;
    S[k] = next[k]; LS.set(LSKEY[k], next[k]); changed = true;
  });
  const ts = Object.assign({}, lts);
  Object.keys(rts).forEach(k => { ts[k] = Math.max(+ts[k] || 0, +rts[k] || 0); });
  S.ts = ts; LS.set('ts', ts); LS.set('trash', S.trash || {});
  return changed;
}
function schedulePush() {
  if (PREVIEW || !sb || !session) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, 2000);
}
async function pushNow() {
  if (PREVIEW || !sb || !session) return;
  try {
    // بنقرا نسخة السيرفر الأول وندمجها، وبعدين بنرفع — عشان جهاز قديم ميمسحش شغل جهاز تاني
    const { data } = await sb.from('user_data').select('data').eq('user_id', session.user.id).maybeSingle();
    if (data && data.data && mergeRemote(data.data) && !busy) renderAll();
    const payload = {}; SYNCED.forEach(k => { payload[k] = S[k]; });
    await sb.from('user_data').upsert({ user_id: session.user.id, data: payload, updated_at: new Date().toISOString() });
  } catch (e) { /* المزامنة اختيارية */ }
}
async function pullData(force) {
  if (PREVIEW || !sb || !session) return;
  const t = Date.now(); if (!force && t - pullAt < 1000) return; pullAt = t;
  try {
    const { data } = await sb.from('user_data').select('data').eq('user_id', session.user.id).maybeSingle();
    if (data && data.data && mergeRemote(data.data) && !busy) renderAll();
  } catch (e) { /* تجاهل */ }
  pullLectures();
}
/* ---------- محاضرات على السيرفر ---------- */
function lecGone(e) { return !!e && (e.code === '42P01' || /does not exist|schema cache|Could not find the table/i.test(e.message || '')); }
function lecStat(o) { S.lecSrv = o; LS.set('lecSrv', o); }
function lecErr(e) { lecStat(Object.assign({}, S.lecSrv || {}, { ok: false, err: (e && (e.message || e.code)) || 'خطأ غير معروف', at: Date.now() })); }
function pruneLecText(keep) {
  const ids = S.lectures.slice(0, keep || 15).map(l => l.id); if (S.active) ids.push(S.active);
  const set = new Set(ids);
  Object.keys(S.lecText).forEach(k => { if (!set.has(k)) delete S.lecText[k]; });
}
async function pushLecture(l, force) {
  if (PREVIEW || !sb || !session || !l) return false;
  if (!force && lecBlocked()) return false;
  const row = {
    user_id: session.user.id, id: l.id, name: l.name || '', pages: l.pages || 0, chars: l.chars || 0,
    digest: l.digest || '', text: String(S.lecText[l.id] || '').slice(0, 120000), created_at: new Date(l.created || Date.now()).toISOString()
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { error } = await sb.from('user_lectures').upsert(row, { onConflict: 'user_id,id' });
      if (!error) { l.synced = 1; LS.set('lectures', S.lectures); lecFailAt = 0; lecStat(Object.assign({}, S.lecSrv || {}, { ok: true, at: Date.now(), err: '' })); return true; }
      if (lecGone(error)) { lecFailAt = Date.now(); return false; }
      lecErr(error);
      if (attempt === 0) await new Promise(r => setTimeout(r, 800));
    } catch (e) { lecErr(e); if (attempt === 0) await new Promise(r => setTimeout(r, 800)); }
  }
  return false;
}
async function delLectureRemote(id) {
  if (PREVIEW || !sb || !session || !id || lecBlocked()) return;
  try { const { error } = await sb.from('user_lectures').delete().eq('user_id', session.user.id).eq('id', id); if (lecGone(error)) lecFailAt = Date.now(); else if (error) lecErr(error); } catch (e) { lecErr(e); }
}
async function pullLectures() {
  if (PREVIEW || !sb || !session || lecBlocked()) return;
  try {
    const { data, error } = await sb.from('user_lectures').select('id,name,pages,chars,digest,created_at').eq('user_id', session.user.id).order('created_at', { ascending: false });
    if (error) { if (lecGone(error)) lecFailAt = Date.now(); else lecErr(error); return; }
    lecFailAt = 0;
    lecStat({ ok: true, at: Date.now(), n: Array.isArray(data) ? data.length : 0, err: '' });
    if (!Array.isArray(data)) return;
    // اللي اتمسح على الجهاز ده ومكانش النت شغال وقتها: نمسحه من السيرفر دلوقتي
    const rows = data.filter(r => { if (S.lecDel && S.lecDel[r.id]) { delLectureRemote(r.id); return false; } return true; });
    const seen = new Set(rows.map(r => r.id));
    let changed = false;
    rows.forEach(r => {
      const cur = lectureById(r.id);
      if (!cur) {
        S.lectures.push({ id: r.id, name: r.name || 'محاضرة', pages: r.pages || 0, chars: r.chars || 0, scanned: !r.chars, digest: r.digest || '', created: new Date(r.created_at).getTime() || Date.now(), synced: 1 });
        changed = true;
      } else if (!cur.synced) { cur.synced = 1; changed = true; }
    });
    const before = S.lectures.length;
    S.lectures = S.lectures.filter(l => seen.has(l.id) || !l.synced);
    if (S.lectures.length !== before) { changed = true; if (S.active && !lectureById(S.active)) S.active = null; LS.set('active', S.active); }
    S.lectures.sort((a, b) => (b.created || 0) - (a.created || 0));
    if (changed) { LS.set('lectures', S.lectures); pruneLecText(); LS.set('lectext', S.lecText); if (!busy) renderAll(); }
    migrateLectures();
  } catch (e) { /* تجاهل */ }
}
async function migrateLectures() {
  if (PREVIEW || !sb || !session || lecBlocked()) return;
  const todo = S.lectures.filter(l => !l.synced).slice(0, 15);
  for (const l of todo) { const sent = await pushLecture(l); if (lecBlocked()) return; if (!sent && !l.synced) return; }
}
async function ensureLecText(id) {
  if (!id) return '';
  if (S.lecText[id]) return S.lecText[id];
  const l = lectureById(id); if (!l) return '';
  if (sb && session && !PREVIEW && !lecBlocked()) {
    try {
      const { data } = await sb.from('user_lectures').select('text').eq('user_id', session.user.id).eq('id', id).maybeSingle();
      if (data && data.text) { S.lecText[id] = data.text; LS.set('lectext', S.lecText); }
    } catch (e) { /* تجاهل */ }
  }
  return S.lecText[id] || l.digest || '';
}
function bindSyncWake() {
  let last = 0;
  const poke = () => {
    if (document.visibilityState !== 'visible') return;
    const t = Date.now(); if (t - last < 800) return; last = t;
    pullData();
  };
  document.addEventListener('visibilitychange', poke);
  window.addEventListener('focus', poke);
  window.addEventListener('online', poke);
}

/* ---------- أدوات صغيرة ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
const LATIN = /(\(?[A-Za-z0-9][A-Za-z0-9]*(?:[ \-\/'.^_+=()][A-Za-z0-9]+)*[)\]?!+,.:;]*)/;
function inline(raw, maths) {
  // 1) حماية المعادلات 2) تلوين الكلمات الإنجليزي 3) bold وcode
  let t = String(raw || '');
  t = t.replace(/\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g, (m, a, b) => { if (!a && /^\s*[A-F](?:\+|-|\^\{?\+\}?|\^\{?-\}?)?\s*$/.test(b)) return '\uE002' + b.replace(/[\s{}^]/g, '') + '\uE003'; maths.push({ tex: (a || b).trim(), display: !!a }); return '\uE000' + (maths.length - 1) + '\uE001'; });
  const gr = []; t = t.replace(/\uE002([^\uE003]*)\uE003/g, (m, g) => { gr.push(g); return '\uE004' + (gr.length - 1) + '\uE005'; });
  t = t.replace(/\*\*([^*]+?)\*\*([.,:;!?]+)/g, '**$1$2**');
  const parts = t.split(LATIN);
  t = parts.map((p, i) => {
    if (!(i % 2) || !/[A-Za-z]/.test(p)) return esc(p);
    const words = p.trim().split(/\s+/).length;
    return (p.length <= 28 && words <= 4) ? '<span class="en">' + esc(p) + '</span>' : '<span class="enl" dir="ltr">' + esc(p) + '</span>';
  }).join('');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\uE004(\d+)\uE005/g, (m, n) => '<span class="gsym">' + esc(gr[+n]) + '</span>');
  return t.replace(/\uE000(\d+)\uE001/g, (m, n) => katexHtml(maths[+n]));
}
function katexHtml(m) {
  try { if (window.katex) return window.katex.renderToString(m.tex, { throwOnError: false, displayMode: m.display, trust: false, strict: 'ignore' }); } catch (e) { /* fallthrough */ }
  return '<code>' + esc(m.tex) + '</code>';
}
function md(text) {
  const maths = []; const lines = String(text || '').replace(/\r/g, '').split('\n'); let out = '', list = null;
  const close = () => { if (list) { out += '</' + list + '>'; list = null; } };
  const isRow = l => /^\s*\|.*\|\s*$/.test(l);
  const isSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(l);
  const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(x => x.trim());
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li];
    if (isRow(ln) && li + 1 < lines.length && isSep(lines[li + 1])) {
      close();
      const head = cells(ln), rows = []; let j = li + 2;
      while (j < lines.length && isRow(lines[j])) { rows.push(cells(lines[j])); j++; }
      const nb = x => String(x).replace(/\(([^)]*)\)/g, (m, i) => '(' + i.replace(/ /g, '\u00A0') + ')').replace(/\{([^}]*)\}/g, (m, i) => '{' + i.replace(/ /g, '\u00A0') + '}');
      const cell = (c, t) => { const tx = nb(c || ''); const latinOnly = /[A-Za-z]/.test(tx) && !/[\u0600-\u06FF]/.test(tx);
        return '<' + t + (latinOnly ? ' dir="ltr"' : '') + '>' + inline(tx, maths) + '</' + t + '>'; };
      out += '<div class="tblwrap"><table class="tbl md-tbl' + (head.length <= 3 ? ' fit' : '') + '"><thead><tr>' + head.map(c => cell(c, 'th')).join('') +
        '</tr></thead><tbody>' + rows.map(r => '<tr>' + head.map((_, k) => cell(r[k], 'td')).join('') + '</tr>').join('') +
        '</tbody></table></div>';
      li = j - 1; continue;
    }
    if (/^\s*(```|~~~)/.test(ln)) {
      close();
      const fence = ln.trim().slice(0, 3); const body = []; let j = li + 1;
      while (j < lines.length && !new RegExp('^\\s*' + fence).test(lines[j])) { body.push(lines[j]); j++; }
      out += '<pre class="code" dir="ltr"><code>' + esc(body.join('\n')) + '</code></pre>';
      li = j; continue;
    }
    let m;
    if ((m = ln.match(/^\s*[-*•]\s+(.*)/))) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += '<li>' + inline(m[1], maths) + '</li>'; }
    else if ((m = ln.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += '<li>' + inline(m[1], maths) + '</li>'; }
    else if ((m = ln.match(/^\s*#{1,4}\s+(.*)/))) { close(); out += '<h4>' + inline(m[1], maths) + '</h4>'; }
    else if (!ln.trim()) { close(); }
    else { close(); out += '<div dir="auto">' + inline(ln, maths) + '</div>'; }
  }
  close(); return out;
}
function eqHtml(tex) { return tex ? '<div class="eq">' + katexHtml({ tex, display: true }) + '</div>' : ''; }
function flowHtml(arr) {
  if (!arr || arr.length < 2) return '';
  return '<div class="flow">' + arr.map((x, i) => (i ? '<i>▼</i>' : '') + '<div>' + inline(x, []) + '</div>').join('') + '</div>';
}
function copyText(t) {
  const done = () => toast('اتنسخ ✓');
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
  function fallback() { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); try { document.execCommand('copy'); done(); } catch (e) { toast('معرفتش أنسخ'); } a.remove(); }
}
const plain = html => { const d = document.createElement('div'); d.innerHTML = html; return d.innerText || d.textContent || ''; };
function scrollDown(id) {
  const s = $(id || '#chatScroll'), log = $('#chatLog');
  if (!s) return;
  const empty = !log || log.children.length <= 1;
  const pin = () => {
    if (!s.isConnected) return;
    if (empty || !log) { s.scrollTop = 0; return; }
    const d = log.getBoundingClientRect().bottom - s.getBoundingClientRect().bottom;
    if (Math.abs(d) > 1) s.scrollTop = Math.max(0, Math.min(s.scrollHeight - s.clientHeight, s.scrollTop + d));
  };
  requestAnimationFrame(pin);
  clearTimeout(scrollDown._t);
  scrollDown._t = setTimeout(() => {
    const d = log ? log.getBoundingClientRect().bottom - s.getBoundingClientRect().bottom : 0;
    if (d > 0 && d < 200) pin();
  }, 320);
}

/* ---------- القراءة بالصوت (Web Speech API، مجاني وجوه المتصفح) ---------- */
const TTS = { btn: null, chunks: [], i: 0, voice: null };
let ttsSeq = 0;
const SPK_ICO = '<svg class="ico sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4.8 6.6 8.6H3.6v6.8h3L11 19.2z"/><path d="M15 8.8a4.6 4.6 0 0 1 0 6.4M17.8 6a8.2 8.2 0 0 1 0 12"/></svg>';
function ttsOk() { return !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function'; }
function ttsVoice() {
  if (!ttsOk()) return null;
  let all = [];
  try { all = window.speechSynthesis.getVoices() || []; } catch (e) { all = []; }
  const ar = all.filter(v => /^ar([-_]|$)/i.test(String(v.lang || '')));
  if (!ar.length) return null;
  const rank = v => { const l = String(v.lang || '').toLowerCase().replace('_', '-');
    if (l === 'ar-eg') return 0; if (l === 'ar-sa') return 1; if (/^ar-/.test(l)) return 2; return 3; };
  ar.sort((a, b) => rank(a) - rank(b) || (a.localService === b.localService ? 0 : (a.localService ? -1 : 1)));
  return ar[0];
}
function ttsBtnLabel(btn, on) {
  if (!btn) return;
  btn.classList.toggle('on', !!on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.setAttribute('aria-label', on ? 'وقف القراءة' : 'اسمع الجواب');
  const l = btn.querySelector('.lbl'); if (l) l.textContent = on ? 'وقف' : 'اسمع';
}
function ttsStop() {
  ttsSeq++;
  const b = TTS.btn; TTS.btn = null; TTS.chunks = []; TTS.i = 0;
  try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
  if (b) ttsBtnLabel(b, false);
}
function ttsNoVoice(btn) {
  toast('مفيش صوت عربي على الجهاز ده');
  if (!btn) return;
  const l = btn.querySelector('.lbl'); if (!l) return;
  btn.classList.add('novoice'); l.textContent = 'مفيش صوت عربي';
  clearTimeout(btn._nv);
  btn._nv = setTimeout(() => { btn.classList.remove('novoice'); if (!btn.classList.contains('on')) l.textContent = 'اسمع'; }, 2800);
}
function ttsChunks(text) {
  const out = []; let buf = '';
  const push = () => { if (buf.trim()) out.push(buf.trim()); buf = ''; };
  String(text || '').split(/\s+/).forEach(w => {
    buf += (buf ? ' ' : '') + w;
    if (buf.length >= 150 && /[.!?؟…،,;:]$/.test(w)) push();
    else if (buf.length >= 240) push();
  });
  push(); return out;
}
function ttsSpeak(text, btn) {
  ttsStop();
  if (!ttsOk()) { toast('القراءة بالصوت مش مدعومة على المتصفح ده'); return; }
  const chunks = ttsChunks(text);
  if (!chunks.length) { toast('مفيش كلام يتقري في الرد ده'); return; }
  const gen = ttsSeq;
  const run = () => {
    if (gen !== ttsSeq) return;
    const v = ttsVoice();
    if (!v) { ttsNoVoice(btn); return; }
    TTS.btn = btn || null; TTS.chunks = chunks; TTS.i = 0; TTS.voice = v;
    ttsBtnLabel(btn, true);
    ttsNext(gen);
  };
  let all = [];
  try { all = window.speechSynthesis.getVoices() || []; } catch (e) { all = []; }
  if (all.length) { run(); return; }
  let fired = false;
  const once = () => { if (fired) return; fired = true; try { window.speechSynthesis.onvoiceschanged = null; } catch (e) {} run(); };
  try { window.speechSynthesis.onvoiceschanged = once; } catch (e) {}
  setTimeout(once, 700);
}
function ttsNext(gen) {
  if (gen !== ttsSeq || !TTS.btn) return;
  if (TTS.i >= TTS.chunks.length) { ttsStop(); return; }
  const u = new SpeechSynthesisUtterance(TTS.chunks[TTS.i++]);
  u.lang = (TTS.voice && TTS.voice.lang) || 'ar-EG';
  try { if (TTS.voice) u.voice = TTS.voice; } catch (e) {}
  u.rate = 1; u.pitch = 1;
  u.onend = () => ttsNext(gen);
  u.onerror = ev => {
    if (gen !== ttsSeq) return;
    const er = ev && ev.error;
    if (er === 'interrupted' || er === 'canceled') return;
    ttsStop();
    if (er === 'not-allowed') toast('المتصفح منع القراءة لوحده — دوس «اسمع»');
  };
  try { window.speechSynthesis.speak(u); } catch (e) { ttsStop(); }
}
function speakBtn(getRaw) {
  const b = el('button', 'chip spk', SPK_ICO + '<span class="lbl">اسمع</span>');
  b.type = 'button'; b.setAttribute('aria-label', 'اسمع الجواب'); b.setAttribute('aria-pressed', 'false');
  b.onclick = () => {
    if (TTS.btn === b) { ttsStop(); return; }
    const txt = speakClean(getRaw());
    if (!txt) { toast('مفيش كلام يتقري في الرد ده'); return; }
    ttsSpeak(txt, b);
  };
  return b;
}
function autoRead(node) {
  if (!S.autoRead || !node || typeof node._speak !== 'function') return;
  const txt = speakClean(node._speak());
  if (!txt) return;
  ttsSpeak(txt, node._spkBtn || null);
}
function latexSpeak(src) {
  let t = ' ' + String(src || '') + ' ';
  const rep = (re, to) => { for (let i = 0; i < 3; i++) t = t.replace(re, to); };
  rep(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, ' $1 على $2 ');
  rep(/\\sqrt\s*\{([^{}]*)\}/g, ' جذر $1 ');
  rep(/\\(?:text|mathrm|mathbf|mathit|operatorname|mbox)\s*\{([^{}]*)\}/g, ' $1 ');
  t = t.replace(/\\begin\{[^}]*\}|\\end\{[^}]*\}/g, ' ');
  t = t.replace(/\^\{?\s*\\circ\s*\}?/g, ' درجة ');
  t = t.replace(/\^\{?2\}?/g, ' تربيع ');
  t = t.replace(/\^\{?3\}?/g, ' تكعيب ');
  t = t.replace(/\^\{?([^{}]+?)\}?/g, ' أس $1 ');
  t = t.replace(/_\{?([^{}]+?)\}?/g, ' $1 ');
  const MAP = [
    [/\\times|\\cdot|\\ast/g, ' في '], [/\\div/g, ' على '], [/\\pm/g, ' زائد أو ناقص '],
    [/\\leq|\\le(?![a-zA-Z])/g, ' أصغر من أو يساوي '], [/\\geq|\\ge(?![a-zA-Z])/g, ' أكبر من أو يساوي '],
    [/\\neq|\\ne(?![a-zA-Z])/g, ' لا يساوي '], [/\\approx/g, ' تقريبًا يساوي '], [/\\equiv/g, ' يكافئ '],
    [/\\Rightarrow|\\rightarrow|\\longrightarrow|\\to(?![a-zA-Z])/g, ' يؤدي إلى '],
    [/\\infty/g, ' ما لا نهاية '], [/\\iint/g, ' تكامل مزدوج '], [/\\int/g, ' تكامل '], [/\\sum/g, ' مجموع '],
    [/\\prod/g, ' حاصل ضرب '], [/\\lim/g, ' نهاية '], [/\\partial/g, ' مشتقة جزئية '], [/\\nabla/g, ' تدرج '],
    [/\\pi/g, ' باي '], [/\\theta/g, ' ثيتا '], [/\\Delta/g, ' دلتا '], [/\\delta/g, ' دلتا '],
    [/\\alpha/g, ' ألفا '], [/\\beta/g, ' بيتا '], [/\\gamma/g, ' جاما '], [/\\lambda/g, ' لامدا '],
    [/\\mu/g, ' ميو '], [/\\Sigma|\\sigma/g, ' سيجما '], [/\\Omega|\\omega/g, ' أوميجا '], [/\\phi/g, ' فاي '],
    [/\\rho/g, ' رو '], [/\\epsilon/g, ' إبسلون '], [/\\angle/g, ' زاوية '],
    [/\\sin/g, ' جا '], [/\\cos/g, ' جتا '], [/\\tan/g, ' ظا '], [/\\log/g, ' لوغاريتم '], [/\\ln/g, ' لين '],
    [/\\left|\\right|\\big|\\Big/g, ' '], [/\\%|\\percent/g, ' بالمية '], [/\\[a-zA-Z]+/g, ' ']
  ];
  MAP.forEach(p => { t = t.replace(p[0], p[1]); });
  t = t.replace(/=/g, ' يساوي ').replace(/\+/g, ' زائد ').replace(/-/g, ' ناقص ')
    .replace(/</g, ' أصغر من ').replace(/>/g, ' أكبر من ').replace(/%/g, ' بالميه ');
  t = t.replace(/[{}()\[\]\\]/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}
function speakClean(raw) {
  let t = String(raw == null ? '' : raw).replace(/\r/g, '');
  if (!t.trim()) return '';
  t = t.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' فيه كود في الجواب. ');
  t = t.replace(/(?:^[ \t]*\|[^\n]*\|[ \t]*$\n?){1,}/gm, ' \u0001 ');
  t = t.replace(/<[^>]*>/g, ' ');
  t = t.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, ' و ').replace(/&(?:lt|gt|quot|#39);/gi, ' ');
  t = t.replace(/\$\$([\s\S]+?)\$\$/g, (m, a) => ' ' + latexSpeak(a) + ' ');
  t = t.replace(/\\\[([\s\S]+?)\\\]/g, (m, a) => ' ' + latexSpeak(a) + ' ');
  t = t.replace(/\\\(([\s\S]+?)\\\)/g, (m, a) => ' ' + latexSpeak(a) + ' ');
  t = t.replace(/\$([^$\n]+?)\$/g, (m, a) => ' ' + latexSpeak(a) + ' ');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/^\s*[-*•+]\s+/gm, '').replace(/^\s*\d+[.)]\s+/gm, '').replace(/^\s*>\s?/gm, '');
  t = t.replace(/`([^`]*)`/g, ' $1 ');
  t = t.replace(/[*_~]{1,3}/g, '');
  t = t.replace(/\s*=\s*/g, ' يساوي ');
  t = t.replace(/[|]/g, ' ');
  t = t.replace(/\u0001/g, ' فيه جدول في الجواب. ');
  t = t.replace(/[\uE000-\uE005]/g, ' ');
  try { t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, ' '); } catch (e) {}
  t = t.replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[+d]);
  return t.replace(/\s+/g, ' ').trim();
}

/* ---------- جملة اليوم ---------- */
const QUOTES = ['كل مادة بتخلصها النهارده بتفتحلك باب في الترم الجاي. كمّل!', 'خطوة صغيرة كل يوم أحسن من مذاكرة ليلة الامتحان.', 'مش لازم تكون مثالي، لازم تكمّل.', 'اللي بيذاكر النهارده بيرتاح يوم الامتحان.', 'الفهم أهم من الحفظ. اسأل لحد ما تفهم.', 'غلطة النهارده هي نقطة بتكسبها يوم الامتحان.', 'ركّز 25 دقيقة، وبعدين ريّح 5. وكرر.', 'الهندسة بتتبني طوبة طوبة. ابدأ بالأساس.', 'أنت أقوى من اللي بتفتكره.', 'نام كويس. المخ بيثبّت المعلومة وانت نايم.', 'سؤال "ليه؟" هو أقصر طريق للفهم.', 'ابدأ بالمادة الصعبة وانت نشيط.', 'كل مسألة بتحلها بتخليك أسرع في اللي بعدها.', 'التعب مؤقت، والتقدير بيفضل.', 'ذاكر شوية كل يوم، مش كتير مرة واحدة.', 'لو واقف عند حاجة، اطلب مثال تاني.', 'الأسئلة الغلط هي كنزك، راجعها.', 'مفيش حد وُلد فاهم Math. كلنا بنتعلم.', 'ريّح دماغك: مشي 10 دقايق بيفرق.', 'حدد هدف النهارده وخلّصه.', 'النجاح من 60%. وانت هتوصل أبعد من كده.', 'اشرب مياه وكمّل.', 'قارن نفسك بنفسك إمبارح، مش بحد تاني.', 'الامتحان مش عدو، هو فرصة تثبت اللي اتعلمته.', 'لخّص بكلامك. اللي تقدر تشرحه، تكون فهمته.', 'ابعد عن الموبايل ساعة وهتتفاجئ.', 'يوم راحة في الأسبوع بيخليك تكمّل أطول.', 'اتعلم من كل غلطة وابتسم.', 'قدّامك ترم جديد وفرصة جديدة.', 'حورس جامعتك، وانت بتبني مستقبلك فيها.'];
function dayOfYear(d) { return Math.floor((d - new Date(d.getFullYear(), 0, 0)) / DAY); }

/* ---------- حساب الخطة ---------- */
function parseDate(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
const SUBJ_COLORS = ['#D9407F', '#7B4FD6', '#0F9D6B', '#B4762B', '#2F6FB3'];
const arNum = n => Number(n || 0).toLocaleString('ar-EG', { maximumFractionDigits: 1 });
function planSubjects(p) {
  if (p && Array.isArray(p.subjects) && p.subjects.length) return p.subjects.map((s, i) => ({
    id: s.id || ('s' + i), name: (s.name || '').trim(), exam: s.exam || '',
    lectures: Math.max(1, Math.min(60, +s.lectures || 1)), color: s.color || SUBJ_COLORS[i % SUBJ_COLORS.length]
  }));
  if (p && p.exam) return [{ id: 's0', name: (p.name || '').trim(), exam: p.exam, lectures: Math.max(1, Math.min(60, +p.lectures || 1)), color: SUBJ_COLORS[0] }];
  return [];
}
function splitUnits(list, U) {
  const n = list.length; if (!n) return [];
  const u = new Array(n).fill(0);
  if (n > U) { list.map((x, i) => i).sort((a, b) => (list[b].w - list[a].w) || (a - b)).slice(0, U).forEach(i => { u[i] = 1; }); return u; }
  const w = list.map(x => Math.max(0, x.w));
  const totW = w.reduce((a, b) => a + b, 0) || n;
  let share = w.map(x => (x || 1) / totW * U);
  const near = list.map((x, i) => i).filter(i => list[i].near);
  const restW = idxs => w.reduce((a, x, k) => a + (idxs.indexOf(k) >= 0 ? 0 : x), 0);
  if (near.length === 1) {
    const i = near[0], half = Math.max(1, Math.floor(U / 2));
    if (share[i] < half) { const rw = restW(near), rest = U - half; share = share.map((v, k) => k === i ? half : (rw ? w[k] / rw * rest : 0)); }
  } else if (near.length > 1) {
    const each = Math.max(1, Math.floor(U / near.length)), rw = restW(near), rest = U - each * near.length;
    share = share.map((v, k) => near.indexOf(k) >= 0 ? each : (rw ? w[k] / rw * rest : 0));
  }
  share.forEach((v, i) => { u[i] = Math.max(1, Math.floor(v)); });
  let sum = u.reduce((a, b) => a + b, 0);
  while (sum < U) { let idx = 0, best = -1e9; share.forEach((v, i) => { const d = v - u[i]; if (d > best) { best = d; idx = i; } }); u[idx]++; sum++; }
  while (sum > U) { let idx = -1, best = -1e9; u.forEach((x, i) => { if (x > 1) { const d = x - share[i]; if (d > best) { best = d; idx = i; } } }); if (idx < 0) break; u[idx]--; sum--; }
  return u;
}
function buildPlan(p, from) {
  const subs = planSubjects(p).map(s => Object.assign({}, s, { ex: parseDate(s.exam) })).filter(s => s.ex);
  if (!subs.length) return { error: 'ضيف مادة واحدة على الأقل بتاريخ امتحان.' };
  const now = from || new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const hours = Math.max(1, Math.min(10, +p.hours || 0));
  const rest = p.rest;
  const isRest = d => !(rest === '' || rest == null || +rest < 0) && +rest === d.getDay();
  const lastEx = new Date(Math.max.apply(null, subs.map(s => +s.ex)));
  if (lastEx <= start) return { error: 'كل الامتحانات اللي في الخطة عدّت. عدّل التاريخ أو ضيف مادة جديدة.' };
  const all = [], work = [];
  for (let d = new Date(start); d < lastEx; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    const rr = isRest(d); all.push({ d: new Date(d), date: ymd(d), rest: rr });
    if (!rr) work.push(new Date(d));
  }
  if (!work.length) return { error: 'مفيش أيام متاحة قبل الامتحان.' };
  subs.forEach(s => {
    const avail = work.filter(d => d < s.ex);
    let rv = avail.length >= 14 ? 7 : avail.length >= 6 ? 2 : avail.length >= 3 ? 1 : 0;
    if (avail.length <= s.lectures && rv) rv = 0;
    s.review = rv;
    s.study = avail.slice(0, Math.max(0, avail.length - rv));
    s.reviewDays = avail.slice(Math.max(0, avail.length - rv));
    s.lecAt = {};
    const L = s.lectures, n = s.study.length;
    const byDay = {};
    for (let k = 0; k < L; k++) { const i = Math.min(n - 1, Math.floor(k * n / L)); (byDay[i] = byDay[i] || []).push(k); }
    for (let i = 0; i < n; i++) { const ks = byDay[i] || []; s.lecAt[ymd(s.study[i])] = { ks: ks, n: ks.length }; }
    s.left = L; s.done = 0;
  });
  const U = Math.round(hours * 2);
  const rows = [], days = []; let maxActive = 0;
  all.forEach(entry => {
    const date = entry.date;
    if (entry.rest) { days.push({ date: date, rest: true }); return; }
    const active = [];
    subs.forEach(s => {
      if (!(entry.d < s.ex)) return;
      const daysLeft = work.filter(d => d >= entry.d && d < s.ex).length;
      const inReview = s.reviewDays.some(d => ymd(d) === date);
      if (s.left <= 0 && !inReview) return;
      active.push({ s: s, w: s.left > 0 ? s.left / Math.max(1, daysLeft) : 0.5, near: inReview });
    });
    if (!active.length) { days.push({ date: date, items: [], text: 'مفيش حاجة في الخطة النهاردة' }); return; }
    maxActive = Math.max(maxActive, active.length);
    const units = splitUnits(active.map(x => ({ w: x.w, near: x.near })), U);
    const items = [];
    active.forEach((x, i) => {
      const u = units[i]; if (!u) return;
      const s = x.s, lec = s.lecAt[date]; let text;
      if (lec && lec.n > 0) {
        text = lec.n === 1 ? 'محاضرة ' + arNum(lec.ks[0] + 1)
          : lec.n === 2 ? 'محاضرة ' + arNum(lec.ks[0] + 1) + ' و' + arNum(lec.ks[1] + 1)
          : 'محاضرات ' + arNum(lec.ks[0] + 1) + '–' + arNum(lec.ks[lec.n - 1] + 1);
        s.left = Math.max(0, s.left - lec.n);
        s.done = Math.max(s.done, lec.ks[lec.n - 1] + 1);
      } else if (x.near) { text = 'مراجعة الملخصات + الأسئلة الغلط'; }
      else { text = s.done ? 'مراجعة المحاضرة ' + arNum(s.done) + ' + أسئلة غلط' : 'تكملة + أسئلة غلط'; }
      items.push({ id: s.id, name: s.name || 'مادة', color: s.color, text: text, hours: u / 2 });
    });
    const text = items.map(i => i.name + ' ' + arNum(i.hours) + 'س').join(' · ');
    rows.push({ date: date, items: items, text: text || 'مفيش حاجة في الخطة النهاردة', type: 'study' });
    days.push({ date: date, items: items, text: text });
  });
  const review = Math.max.apply(null, subs.map(s => s.review));
  const nearest = subs.slice().sort((a, b) => a.ex - b.ex)[0];
  return {
    rows: rows, days: days, total: rows.length, review: review, exam: ymd(nearest.ex),
    nearest: nearest.name || 'مادة', subjects: subs.length,
    warn: U < maxActive ? 'ساعات اليوم قليلة على عدد المواد (' + arNum(maxActive) + ' مواد). زوّد الساعات أو شيل مادة.' : ''
  };
}
function fmtDate(s) { const d = parseDate(s); return d ? d.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' }) : s; }
function renderTodayPlan() {
  const box = $('#todayPlan'); if (!box) return; box.hidden = true;
  if (!S.plan) return;
  const r = buildPlan(S.plan); if (r.error) return;
  const today = ymd(new Date()), row = r.rows.find(x => x.date === today);
  const dleft = Math.ceil((parseDate(r.exam) - new Date()) / DAY);
  box.textContent = '📅 النهارده: ' + (row ? row.text : (S.plan.rest !== '' && +S.plan.rest === new Date().getDay() ? 'يوم راحة. ريّح.' : 'مفيش حاجة في الخطة')) + ' · فاضل ' + dleft + ' ' + arPlural(dleft, ['يوم','يومين','أيام','يوم']) + ' على الامتحان' + (S.plan.name ? ' (' + S.plan.name + ')' : '');
  box.hidden = false;
}

/* ---------- API ---------- */
async function token() { if (!sb) return ''; try { const { data } = await sb.auth.getSession(); return data.session ? data.session.access_token : ''; } catch (e) { return ''; } }
async function api(body) {
  body = Object.assign({}, body, { style: S.style, spiritual: S.spiritual ? 1 : 0 });
  const headers = { 'Content-Type': 'application/json' };
  const t = await token(); if (t) headers.Authorization = 'Bearer ' + t;
  const k = LS.get('key', ''); if (k) headers['X-Gemini-Key'] = k;
  let r; try { r = await fetch('/api/ask', { method: 'POST', headers, body: JSON.stringify(body) }); } catch (e) { const er = new Error('مفيش اتصال بالسيرفر. اتأكد من النت.'); er.code = 'net'; throw er; }
  let j = null; try { j = await r.json(); } catch (e) { /* ignore */ }
  if (r.status === 401 && sb) { showAuth(); }
  if (r.status === 413) { const er = new Error('الملف كبير على الرفع. جرّب ملف أصغر، أو ارفع صور أقل، أو قسّم المحاضرة على ملفين.'); er.code = 'too_big'; throw er; }
  if (!r.ok || !j || j.error) {
    const msg = (j && j.error) || (r.status >= 500 ? 'السيرفر مش قادر يستقبل الملف دلوقتي. جرّب تاني بعد شوية أو ارفع ملف أصغر.' : 'الرفع مكمّلش. جرّب تاني، ولو حصل تاني جرّب ملف أصغر.');
    const er = new Error(msg); er.code = j && j.code; throw er;
  }
  return j;
}
function errBubble(e) {
  const b = el('div', 'msg-b err', esc(e.message));
  if (e.code === 'no_key' || e.code === 'bad_key') { const c = el('div', 'row-btns'); const bt = el('button', 'chip p', 'افتح المفتاح'); bt.onclick = () => goKey(); c.append(bt); b.append(c); }
  return b;
}

/* ---------- المحاضرات (قراءة الملفات) ---------- */
const MAX_IMG_TOTAL = 3_000_000;
function readBuf(f) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsArrayBuffer(f); }); }
function canvasToB64(cv, q) { let qq = q; let s = cv.toDataURL('image/jpeg', qq).split(',')[1]; while (s.length > 600000 && qq > 0.3) { qq -= 0.15; s = cv.toDataURL('image/jpeg', qq).split(',')[1]; } return s; }
async function imageFileToB64(f) {
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('الصورة دي مش شغالة')); i.src = url; });
    const sc = Math.min(1, 1400 / Math.max(img.width, img.height)); const cv = document.createElement('canvas'); cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height);
    return canvasToB64(cv, 0.75);
  } finally { URL.revokeObjectURL(url); }
}
async function readPdf(f, notices) {
  if (!window.pdfjsLib) throw new Error('قارئ الـPDF مش متحمّل.');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await readBuf(f)) }).promise;
  const n = doc.numPages; let text = ''; const pageText = [];
  for (let i = 1; i <= Math.min(n, 150); i++) { const pg = await doc.getPage(i); const tc = await pg.getTextContent(); const t = tc.items.map(x => x.str).join(' ').replace(/\s+/g, ' ').trim(); pageText.push(t); text += '\n[صفحة ' + i + ']\n' + t; }
  if (n > 150) notices.push(f.name + ': اتقرأ أول 150 صفحة بس من ' + n + '.');
  const all = pageText.join(''); const chars = all.length; const images = [];
  const pres = (all.match(/[\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length, arab = (all.match(/[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length;
  const garbled = arab > 20 && pres / arab > 0.2; // نص عربي بحروف متفرقة ومعكوسة: أضمن نقراه كصور
  if (garbled || chars < 60 * Math.min(n, 150)) { // مصوّر (سكان): نحوّل صفحات لصور
    const pick = []; const want = Math.min(n, 8); for (let i = 0; i < want; i++) pick.push(Math.floor(i * n / want) + 1);
    for (const pn of pick) {
      const pg = await doc.getPage(pn); const v0 = pg.getViewport({ scale: 1 }); const sc = Math.min(2, 1100 / Math.max(v0.width, v0.height)); const vp = pg.getViewport({ scale: sc });
      const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height); const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise; images.push(canvasToB64(cv, 0.7));
    }
    notices.push(f.name + (garbled ? ': النص العربي جوه الملف ممكن يبقى مشوّه، ' : ': ملف مصوّر (مفيهوش نص). ') + 'هقرأ ' + pick.length + ' صفحة كصور' + (n > pick.length ? ' من ' + n + ' (موزّعة على الملف)' : '') + '.');
    if (garbled) text = text.normalize('NFKC'); else text = '';
  }
  return { text: text.trim(), images, pages: n };
}
async function ingestFiles(files) {
  const notices = []; let text = '', images = [], pages = 0; const names = [];
  for (const f of files) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (f.size > 50 * 1024 * 1024) { notices.push(f.name + ': أكبر من 50MB.'); continue; }
    try {
      if (f.type === 'application/pdf' || ext === 'pdf') { const r = await readPdf(f, notices); text += '\n\n=== ' + f.name + ' ===\n' + r.text; images = images.concat(r.images.map(d => ({ mime: 'image/jpeg', data: d }))); pages += r.pages; names.push(f.name); }
      else if (f.type.startsWith('image/')) {
        if (f.size > 15 * 1024 * 1024) { notices.push(f.name + ': صورة كبيرة قوي (أكتر من 15 ميجا).'); continue; }
        if (/hei[cf]|\.heic$|\.heif$/i.test(f.type + ' ' + f.name)) notices.push(f.name + ': صور HEIC (بتاعة الآيفون) مش بتتقرأ على كل الأجهزة. حوّلها JPEG من إعدادات الكاميرا أو صوّر السلايد تاني.');
        images.push({ mime: 'image/jpeg', data: await imageFileToB64(f) }); pages += 1; names.push(f.name);
      }
      else if (/^(txt|md)$/.test(ext) || f.type.startsWith('text/')) { text += '\n\n=== ' + f.name + ' ===\n' + (await f.text()); pages += 1; names.push(f.name); }
      else if (/^(docx|pptx|doc|ppt)$/.test(ext)) notices.push(f.name + ': Word وPowerPoint مش مدعومين دلوقتي. صدّره PDF الأول.');
      else notices.push(f.name + ': نوع الملف مش مدعوم.');
    } catch (e) { notices.push(f.name + ': معرفتش أقرأه (' + (e.message || 'خطأ') + ').'); }
  }
  text = text.trim();
  if (text.length > 120000) { text = text.slice(0, 120000); notices.push('النص طويل فاتقصّ عند 120 ألف حرف.'); }
  // حد الصور الكلي
  let tot = 0; const kept = []; for (const im of images.slice(0, 8)) { if (tot + im.data.length > MAX_IMG_TOTAL) break; tot += im.data.length; kept.push(im); }
  if (kept.length < images.length) notices.push('هقرأ ' + kept.length + ' صورة من ' + images.length + ' عشان الحجم.');
  return { name: names.join(' + ') || 'محاضرة', text, images: kept, pages, notices };
}
function lectureById(id) { return S.lectures.find(l => l.id === id); }
function lectureContext(id) { const l = lectureById(id); if (!l) return { lecture_text: '', lecture_name: '' }; return { lecture_text: (S.lecText[id] || l.digest || '').slice(0, 120000), lecture_name: l.name }; }
function digestOf(ex) { return ('ملخص: ' + ex.summary + '\n' + (ex.key_terms || []).map(t => t.en + ': ' + t.ar).join('\n') + '\n' + ex.steps.map((s, i) => (i + 1) + '. ' + s.title + ': ' + s.body).join('\n')).slice(0, 8000); }
function setActive(id) { S.active = id; save('active'); renderPending(); }

/* ---------- الشات ---------- */
let pendingFiles = [], busy = false;
const chatLog = () => $('#chatLog');
function pushChat(m) { S.chat.push(m); S.chat = S.chat.slice(-40); save('chat'); syncSession(); }
/* ---------- سجل المحادثات ---------- */
function chatTitle(c) { const f = c.find(m => m.role === 'u' && m.text); return f ? f.text.replace(/\s+/g, ' ').slice(0, 45) : 'محادثة جديدة'; }
function syncSession() {
  if (!S.chat.length) return;
  if (!S.curId) S.curId = uid();
  const i = S.sessions.findIndex(x => x.id === S.curId);
  const rec = { id: S.curId, title: chatTitle(S.chat), ts: Date.now(), chat: S.chat, pin: i >= 0 && S.sessions[i].pin ? 1 : 0 };
  if (i >= 0) S.sessions.splice(i, 1);
  S.sessions.unshift(rec); S.sessions = mergeSessions(S.sessions, []);
  save('sessions', 'curId');
}
function newChat() { ttsStop(); syncSession(); S.chat = []; S.curId = null; save('chat', 'curId'); renderChat(); closeHistory(); }
function openSession(id) {
  const r = S.sessions.find(x => x.id === id); if (!r) return;
  ttsStop(); syncSession(); S.chat = r.chat.slice(); S.curId = r.id; save('chat', 'curId'); renderChat(); closeHistory();
}
function closeHistory() { const o = $('#histBox'); if (o) o.remove(); }
function sessionText(r) { return (r.title + ' ' + r.chat.map(m => m.text || (m.ex && m.ex.summary) || '').join(' ')).toLowerCase(); }
function showHistory(filter) {
  const keep = $('#histQ') ? $('#histQ').value : (filter || '');
  closeHistory(); syncSession();
  const o = el('div', 'hist'); o.id = 'histBox';
  const card = el('div', 'hist-card'); o.append(card);
  const h = el('div', 'hist-h', '<b>سجل المحادثات</b>'); const x = el('button', 'chip', 'إغلاق'); x.type = 'button'; x.onclick = closeHistory; h.append(x); card.append(h);
  const nb = el('button', 'chip p', '＋ محادثة جديدة'); nb.type = 'button'; nb.onclick = newChat; card.append(nb);
  const q = el('input'); q.id = 'histQ'; q.type = 'search'; q.placeholder = 'دوّر في المحادثات…'; q.value = keep; card.append(q);
  const list = el('div', 'hist-list'); card.append(list);
  const draw = () => {
    list.innerHTML = ''; const k = q.value.trim().toLowerCase();
    const rows = S.sessions.filter(r => !k || sessionText(r).includes(k));
    if (!rows.length) list.append(el('p', 'muted', k ? 'مفيش محادثة فيها الكلمة دي.' : 'مفيش محادثات محفوظة لسه.'));
    rows.forEach(r => {
      const row = el('div', 'hist-row' + (r.id === S.curId ? ' cur' : ''));
      const t = el('button', 'hist-t', '<span>' + (r.pin ? '📌 ' : '') + esc(r.title) + '</span><small>' + esc(new Date(r.ts).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' })) + ' · ' + r.chat.length + ' رسالة</small>');
      t.type = 'button'; t.onclick = () => openSession(r.id);
      const pn = el('button', 'chip' + (r.pin ? ' on' : ''), r.pin ? 'شيل التثبيت' : 'ثبّت'); pn.type = 'button';
      pn.onclick = () => { r.pin = r.pin ? 0 : 1; S.sessions = mergeSessions(S.sessions, []); save('sessions'); showHistory(); };
      const d = el('button', 'chip', 'حذف'); d.type = 'button';
      d.onclick = () => { if (!confirm('تمسح المحادثة دي؟')) return; S.sessions = S.sessions.filter(y => y !== r); bury('sessions', r.id); save('sessions'); if (r.id === S.curId) { S.chat = []; S.curId = null; save('chat', 'curId'); renderChat(); } showHistory(); };
      row.append(t, pn, d); list.append(row);
    });
  };
  q.oninput = draw; draw();
  o.onclick = e => { if (e.target === o) closeHistory(); };
  document.body.append(o);
}
function srcTag(s) { return s === 'hue' ? 'من بيانات حورس' : s === 'lecture' ? 'من محاضرتك' : s === 'general' ? 'معلومة عامة، راجع مصدرك' : ''; }
function addUser(text) { const d = el('div', 'msg-u'); d.textContent = text; chatLog().append(d); scrollDown(); }
function botBubble(m, idx) {
  const b = el('div', 'msg-b');
  b.innerHTML = '<div class="ans" dir="auto">' + (m.pre ? '<b>' + esc(m.pre) + '</b>' : '') + md(m.text) + (m.eq ? eqHtml(m.eq) : '') + (m.flow && m.flow.length ? flowHtml(m.flow) : '') + '</div>';
  const tg = srcTag(m.src); if (tg) b.append(el('span', 'tag', esc(tg)));
  const c = el('div', 'row-btns');
  const sayRaw = () => (m.pre ? m.pre + ': ' : '') + (m.text || '') + (m.eq ? ' . ' + m.eq : '');
  const spk = speakBtn(sayRaw);
  const cp = el('button', 'chip', 'نسخ الرد'); cp.onclick = () => copyText(plain(md(m.text)));
  const ok = el('button', 'chip' + (S.fb[m.id] === 1 ? ' on' : ''), 'مفيد'), no = el('button', 'chip' + (S.fb[m.id] === -1 ? ' on' : ''), 'مش مفيد');
  const setFb = v => { S.fb[m.id] = S.fb[m.id] === v ? 0 : v; save('fb'); ok.classList.toggle('on', S.fb[m.id] === 1); no.classList.toggle('on', S.fb[m.id] === -1); };
  ok.onclick = () => setFb(1); no.onclick = () => setFb(-1);
  const nt = el('button', 'chip', 'حفظ في ملاحظاتي'); nt.onclick = () => { addNote(plain(md(m.text))); };
  const ns = el('button', 'chip p', 'مفهمتش'); ns.type = 'button';
  ns.onclick = () => { S.confused.unshift({ id: m.id || uid(), text: plain(md(m.text)).slice(0, 700), ts: Date.now() }); S.confused = S.confused.filter((x, i, a) => a.findIndex(y => y.id === x.id) === i).slice(0, 30); save('confused'); askChat('مفهمتش الشرح اللي فات. اشرحلي نفس الكلام ده بشكل أبسط وبمثال: «' + plain(md(m.text)).slice(0, 400) + '»'); };
  c.append(spk, cp, ok, no, nt, ns);
  if (m.quiz) {
    const q = m.quiz, w = el('div', 'qin'), why = el('div', 'muted'); let done = false;
    w.append(el('div', 'qin-q', md(q.q)));
    (q.options || []).forEach((o, k) => {
      const ob = el('button', 'opt'); ob.type = 'button'; ob.innerHTML = '<span class="optm">' + 'ABCDEFGH'[k] + '</span><span class="optt">' + inline(o, []) + '</span>';
      ob.onclick = () => { if (done) return; done = true;
        $$('.opt', w).forEach((x, j) => { x.disabled = true; if (j === q.answer) x.classList.add('ok'); else if (j === k) x.classList.add('no'); });
        if (k !== q.answer) { addWrong({ q: q.q, options: q.options, answer: q.answer, explanation: q.explanation, lecture: q.lecture }); why.innerHTML = 'مش بالظبط. ' + md(q.explanation || '') + '<span class="tag">اتحفظت في أسئلتي الغلط</span>'; }
        else why.innerHTML = 'برافو ✓ ' + md(q.explanation || '');
        if (q.lecture) bumpStat(q.lecture, k === q.answer); };
      w.append(ob);
    });
    w.append(why); b.append(w);
  }
  const ans = el('div', 'row-btns ans-acts');
  [['simpler', 'أبسط'], ['detailed', 'بالتفصيل'], ['example', 'مثال'], ['steps', 'خطوة بخطوة'], ['quiz', 'اختبرني']].forEach(([k, t]) => {
    const ab = el('button', 'chip', t); ab.type = 'button';
    ab.onclick = () => answerAction(k, t, plain(md(m.text)), ab);
    ans.append(ab);
  });
  if (m.quiz) b.append(c); else b.append(c, ans);
  b._speak = sayRaw; b._spkBtn = spk;
  return b;
}
async function answerAction(k, label, text, btn) {
  if (busy) return; busy = true; setBusy(true); if (btn) btn.disabled = true;
  const t = typing(); const lec = lectureById(S.active);
  if (lec) await ensureLecText(lec.id);
  try {
    if (k === 'quiz') {
      const r = await api({ mode: 'quiz', count: 1, lecture_text: text.slice(0, 12000), lecture_name: lec ? lec.name : 'الشرح اللي فات' });
      const q = (r.questions && r.questions[0]) || null;
      const okQ = q && Array.isArray(q.options) && q.options.length >= 2 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length;
      if (!okQ) throw new Error('معرفتش أعملك سؤال مظبوط دلوقتي. جرّب تاني.');
      t.remove();
      const m = { role: 'b', text: 'سؤال على اللي فوق 👇', quiz: Object.assign({}, q, { lecture: lec ? lec.name : '' }) };
      pushChat(m); const nb = botBubble(m); chatLog().append(nb); scrollDown(); autoRead(nb);
    } else {
      const r = await api(Object.assign({ mode: 'reexplain', choice: k, step: { title: label, body: text.slice(0, 2500) } }, lectureContext(lec ? lec.id : null)));
      t.remove();
      const m = { role: 'b', text: r.body || '', pre: label, eq: r.equation || '', flow: r.diagram || [] };
      pushChat(m); const nb = botBubble(m); chatLog().append(nb); scrollDown(); autoRead(nb);
    }
  } catch (e) {
    t.remove();
    const msg = (e && e.message) || 'حصلت مشكلة. جرّب تاني.';
    pushChat({ role: 'b', text: msg, err: 1 }); chatLog().append(el('div', 'msg-b err', esc(msg))); scrollDown();
  }
  busy = false; setBusy(false); if (btn) btn.disabled = false;
}
function renderChat() {
  if (TTS.btn && !document.contains(TTS.btn)) ttsStop();
  const log = chatLog(); log.innerHTML = '';
  if (!S.chat.length) { const g = el('div', 'msg-b', 'أهلا أنا <b>وردة</b> 🌹 مساعدتك في ليفل زيرو. ارفع محاضرة PDF أو صور سلايدات، أو اسألني عن المواد والمتطلبات السابقة والتقديرات.'); log.append(g); }
  S.chat.forEach((m, i) => {
    if (m.role === 'u') { const d = el('div', 'msg-u'); d.textContent = m.text; log.append(d); }
    else if (m.kind === 'explain') { const b = el('div', 'msg-b'); log.append(b); renderExplain(b, m.ex, lectureById(m.lecId) || { id: m.lecId, name: m.ex.title }, true); }
    else if (m.err) { log.append(el('div', 'msg-b err', esc(m.text))); }
    else log.append(botBubble(m, i));
  });
  scrollDown();
}
function typing() { const t = el('div', 'msg-b', '<span class="typing"><i></i><i></i><i></i></span>'); chatLog().append(t); scrollDown(); return t; }
async function askChat(q) {
  if (busy) return; busy = true; setBusy(true);
  addUser(q); pushChat({ role: 'u', text: q });
  const t = typing();
  try {
    const hist = S.chat.slice(0, -1).filter(m => !m.err && m.kind !== 'explain').slice(-6).map(m => ({ role: m.role === 'u' ? 'user' : 'model', text: m.text }));
    await ensureLecText(S.active);
    const r = await api(Object.assign({ mode: 'chat', question: q, history: hist }, lectureContext(S.active)));
    t.remove(); const m = { role: 'b', id: uid(), text: r.answer, src: r.source }; pushChat(m); const nb = botBubble(m); chatLog().append(nb); scrollDown(); autoRead(nb);
  } catch (e) { t.remove(); chatLog().append(errBubble(e)); scrollDown(); }
  busy = false; setBusy(false);
}
function setBusy(b) { $('#sendBtn').disabled = b; }
/* ---------- حالة الرفع: كارت ثابت بيبان في أي تاب من غير ما نغيّر الشاشة ---------- */
function upHide() { const w = $('#upStatus'); if (w) { w.hidden = true; w.className = ''; } }
function upState(kind, title, sub, actions) {
  const w = $('#upStatus'); if (!w) return;
  w.hidden = false; w.className = kind || '';
  const box = w.querySelector('.upst-in'); box.innerHTML = '';
  if (kind === 'load') box.append(el('span', 'sp'));
  const t = el('div', 'upst-t'); t.append(el('b', null, esc(title))); if (sub) t.append(el('span', null, esc(sub))); box.append(t);
  if (actions && actions.length) {
    const a = el('div', 'upst-a');
    actions.forEach(x => { const btn = el('button', x[2] ? 'p' : '', esc(x[0])); btn.type = 'button'; btn.onclick = x[1]; a.append(btn); });
    box.append(a);
  }
}
async function uploadAndExplain(note) {
  if (busy) return; busy = true; setBusy(true);
  const files = pendingFiles.slice(); pendingFiles = []; renderPending();
  const retry = () => { if (busy) return; upHide(); pendingFiles = files.slice(); uploadAndExplain(note); };
  upState('load', 'بقرا الملفات…', files.map(f => f.name).join(' + '));
  addUser('📄 ' + files.map(f => f.name).join(' + ') + (note ? '\n' + note : '')); pushChat({ role: 'u', text: '📄 ' + files.map(f => f.name).join(' + ') + (note ? '\n' + note : '') });
  const t = typing(); t.innerHTML = '<span class="typing"><i></i><i></i><i></i></span> بقرا الملفات…';
  try {
    const lec = await ingestFiles(files);
    if (lec.notices.length) { chatLog().insertBefore(el('div', 'msg-b', lec.notices.map(esc).join('<br>')), t); }
    if (!lec.text && !lec.images.length) throw new Error('معرفتش أقرأ أي حاجة من الملفات. جرّب PDF أو صورة أوضح.');
    upState('load', 'بلخّص وبشرح المحاضرة…', 'ممكن ياخد دقيقة');
    t.innerHTML = '<span class="typing"><i></i><i></i><i></i></span> بلخّص وبشرح… (ممكن ياخد دقيقة)';
    const r = await api({ mode: 'explain', question: note || '', lecture_text: lec.text, lecture_name: lec.name, images: lec.images });
    const L = { id: uid(), name: r.title || lec.name, created: Date.now(), chars: lec.text.length, scanned: !lec.text, pages: lec.pages, digest: digestOf(r) };
    S.lectures.unshift(L); S.lecText[L.id] = lec.text; S.lectures = S.lectures.slice(0, 100);
    pruneLecText(); save('lectures', 'lecText'); setActive(L.id); pushLecture(L, true);
    t.remove(); const b = el('div', 'msg-b'); chatLog().append(b); renderExplain(b, r, L, false);
    pushChat({ role: 'b', kind: 'explain', ex: r, lecId: L.id }); scrollDown(); autoRead(b); renderLectures(); renderQuizHome();
    const on = $('#tabs button.on'); if (on && on.dataset.v === 'home') renderHome();
    upState('ok', 'المحاضرة جاهزة: ' + L.name, 'حفظتها في محاضراتي، والشات بيجاوب منها دلوقتي',
      [['افتحها في الشات', () => { upHide(); go('chat'); scrollDown(); }, true], ['اقفل', upHide]]);
  } catch (e) {
    t.remove(); chatLog().append(errBubble(e)); scrollDown();
    upState('err', 'الرفع مكنش ناجح', e.message || 'حصل خطأ. جرّب تاني.', [['جرّب تاني', retry, true], ['اقفل', upHide]]);
  }
  busy = false; setBusy(false);
}
function renderPending() {
  const p = $('#pending'); p.innerHTML = ''; p.hidden = true;
  pendingFiles.forEach((f, i) => { const x = el('span', 'pill', esc(f.name)); const b = el('button', null, '✕'); b.type = 'button'; b.setAttribute('aria-label', 'شيل الملف'); b.onclick = () => { pendingFiles.splice(i, 1); renderPending(); }; x.append(b); p.append(x); p.hidden = false; });
  renderChatCtx();
}
function renderQuick() {
  const q = $('#quick'); q.innerHTML = '';
  const A = t => () => askChat(t);
  [['🕘 السجل', () => showHistory()], ['＋ محادثة جديدة', newChat],
   ['حوّل نسبتي لتقدير', () => go('tools', 'conv')], ['احسب GPA', () => go('tools', 'gpa')],
   ['إيه بيتفتح بعد Physics 1؟', A('إيه المواد اللي بتتفتح بعد ما أنجح في Physics 1؟')],
   ['Physics 1 و 2', A('عرفني بمادتي Physics 1 و Physics 2: الساعات والمتطلب السابق.')],
   ['Mathematics 1 و 2', A('عرفني بمادتي Mathematics 1 و Mathematics 2: الساعات والمتطلب السابق.')],
   ['Mechanics 1 و 2', A('عرفني بمادتي Mechanics 1 و Mechanics 2: الساعات والمتطلب السابق.')],
   ['Chemistry', A('عرفني بمادة Engineering Chemistry: الساعات وفي أي فصل.')],
   ['Computer Skills', A('عرفني بمادة Computer Skills: الساعات وفي أي فصل.')],
   ['Engineering Drawing', A('عرفني بمادة Engineering Drawing & Projection: الساعات وفي أي فصل.')],
   ['English', A('عرفني بمادة English Language: الساعات وفي أي فصل.')],
   ['History of Engineering', A('عرفني بمادة History of Engineering & Technology: الساعات وفي أي فصل.')],
   ['Manufacturing', A('عرفني بمادة Principles of Manufacturing Engineering: الساعات وفي أي فصل.')],
   ['Water & Energy', A('عرفني بمادة Water, Energy & Climate Change Issues: الساعات وفي أي فصل.')],
   ['Human Rights', A('عرفني بمادة Human Rights: الساعات وفي أي فصل.')],
   ['مواد الترم الأول', A('إيه مواد الفصل الأول في ليفل 0 وساعات كل مادة؟')],
   ['مواد الترم التاني', A('إيه مواد الفصل التاني في ليفل 0 وساعات كل مادة؟')],
   ['الحضور والغياب', A('إيه قواعد الحضور والغياب في اللائحة؟')],
   ['النجاح والرسوب', A('إيه درجة النجاح في المادة، وإيه اللي بيحصل لو رسبت؟')],
   ['حد أقصى للساعات', A('إيه الحد الأقصى للساعات اللي أقدر أسجلها في الترم؟')]]
    .forEach(([t, f]) => { const b = el('button', 'chip', esc(t)); b.type = 'button'; b.onclick = f; q.append(b); });
}
function clearChat() { newChat(); }

/* ---------- الشرح خطوة بخطوة ---------- */
function renderExplain(box, ex, lec, all) {
  box.innerHTML = '';
  const N = ex.steps.length;
  const head = el('div', null, '<b dir="auto">' + esc(ex.title || lec.name) + '</b> <span class="tag">' + N + ' خطوات' + (lec.pages ? ' · ' + lec.pages + ' صفحة' : '') + '</span><h4>ملخص المحاضرة</h4>' + md(ex.summary));
  if (ex.key_terms && ex.key_terms.length) head.innerHTML += '<h4>المصطلحات</h4><ul>' + ex.key_terms.map(t => '<li><span class="en">' + esc(t.en) + '</span>: ' + esc(t.ar) + '</li>').join('') + '</ul>';
  const spk = speakBtn(() => (ex.title || lec.name) + '. ' + (ex.summary || ''));
  box._speak = () => (ex.title || lec.name) + '. ' + (ex.summary || ''); box._spkBtn = spk;
  const spkRow = el('div', 'row-btns'); spkRow.append(spk); head.append(spkRow);
  const steps = el('div'); const tail = el('div');
  box.append(head, steps, tail);
  let shown = 0;
  function showNext() { if (shown >= N) return; steps.append(stepEl(shown++)); if (shown >= N) tail.append(finish()); scrollDown(); }
  function finish() {
    const f = el('div', 'step'); f.innerHTML = '<b>خلصنا المحاضرة 🎉</b><div class="muted">جرّب نفسك دلوقتي.</div>';
    const c = el('div', 'row-btns'); const q = el('button', 'chip p', 'اعمل اختبار من المحاضرة'); q.onclick = () => { go('quiz'); startQuiz(lec.id); };
    const cp = el('button', 'chip', 'نسخ الملخص'); cp.onclick = () => copyText(ex.summary);
    const sv = el('button', 'chip', 'حفظ الملخص في ملاحظاتي'); sv.onclick = () => addNote((ex.title || lec.name) + ': ' + ex.summary);
    const pd = el('button', 'chip', 'تصدير PDF'); pd.onclick = () => summaryPdf(ex, lec);
    c.append(q, cp, sv, pd); f.append(c); return f;
  }
  function stepEl(i) {
    const s = ex.steps[i]; const d = el('div', 'step');
    d.innerHTML = '<div><span class="n">' + (i + 1) + '</span><b dir="auto">' + esc(s.title) + '</b> <small class="muted">(' + (i + 1) + ' من ' + N + ')</small></div>' + md(s.body) + eqHtml(s.equation) + flowHtml(s.diagram);
    const extra = el('div'); d.append(extra);
    if (s.check) {
      const ck = el('div', 'check'); ck.innerHTML = '<b style="color:var(--rose)">سؤال سريع:</b><div dir="auto">' + inline(s.check.q, []) + '</div>'; let done = false;
      const why = el('div', 'muted');
      s.check.options.forEach((o, k) => {
        const b = el('button', 'opt'); b.type = 'button'; b.innerHTML = '<span class="optm">' + 'ABCDEFGH'[k] + '</span><span class="optt">' + inline(o, []) + '</span>';
        b.onclick = () => { if (done) return; done = true; $$('.opt', ck).forEach((x, j) => { x.disabled = true; if (j === s.check.answer) x.classList.add('ok'); else if (j === k) x.classList.add('no'); });
          if (k !== s.check.answer) { addWrong({ q: s.check.q, options: s.check.options, answer: s.check.answer, explanation: s.check.why, lecture: lec.name }); why.innerHTML = 'مش بالظبط. ' + md(s.check.why) + '<span class="tag">اتحفظت في أسئلتي الغلط</span>'; } else why.innerHTML = 'برافو ✓ ' + md(s.check.why);
          bumpStat(lec.name, k === s.check.answer); };
        ck.append(b);
      });
      ck.append(why); d.append(ck);
    }
    const c = el('div', 'row-btns');
    if (i === shown - 1 || all) {
      const nx = el('button', 'chip p', i === N - 1 ? 'فهمت ✓' : 'فهمت، الخطوة اللي بعدها ←'); nx.type = 'button';
      nx.onclick = () => { nx.disabled = true; if (!all) showNext(); else scrollDown(); };
      const no = el('button', 'chip', 'مفهمتش'); no.type = 'button';
      const opts = el('div', 'row-btns'); opts.hidden = true;
      [['example', 'اشرح بمثال تاني'], ['simpler', 'أبسّطها أكتر'], ['english', 'اشرحها بالإنجليزي'], ['diagram', 'رسم توضيحي']].forEach(([k, t]) => {
        const b = el('button', 'chip', t); b.type = 'button';
        b.onclick = async () => {
          if (busy) return; busy = true; b.disabled = true; const w = el('div', 'muted', 'ثانية واحدة…'); extra.append(w);
          try { await ensureLecText(lec.id); const r = await api(Object.assign({ mode: 'reexplain', choice: k, step: { title: s.title, body: s.body } }, lectureContext(lec.id)));
            w.remove(); const n = el('div', 'note', '<b>' + esc(t) + '</b>' + md(r.body) + eqHtml(r.equation) + flowHtml(r.diagram)); extra.append(n); scrollDown();
          } catch (e) { w.remove(); extra.append(el('div', 'warn', esc(e.message))); }
          busy = false; b.disabled = false;
        };
        opts.append(b);
      });
      no.onclick = () => { opts.hidden = !opts.hidden; };
      c.append(nx, no); d.append(c, opts);
    }
    return d;
  }
  if (all) { for (let i = 0; i < N; i++) { steps.append(stepEl(i)); shown++; } tail.append(finish()); } else showNext();
}


/* ---------- تصدير PDF (طباعة المتصفح، حفظ كـ PDF) ---------- */
function exportPdf(title, bodyHtml) {
  let a = $('#printArea'); if (!a) { a = el('div'); a.id = 'printArea'; document.body.append(a); }
  a.innerHTML = '<h1>' + esc(title) + '</h1><div class="pdf-sub">وردة (0) · ' + esc(new Date().toLocaleDateString('ar-EG')) + '</div>' + bodyHtml;
  const old = document.title; document.title = String(title).replace(/[\\\/:*?"<>|]/g, ' ').slice(0, 60) || 'warda';
  const done = () => { document.body.classList.remove('printing'); document.title = old; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done); document.body.classList.add('printing');
  toast('اختار "حفظ كـ PDF" من شاشة الطباعة');
  setTimeout(() => { try { window.print(); } catch (e) { done(); } }, 350);
}
function summaryPdf(ex, lec) {
  let h = '<h2>الملخص</h2>' + md(ex.summary);
  if (ex.key_terms && ex.key_terms.length) h += '<h2>المصطلحات</h2><ul>' + ex.key_terms.map(t => '<li><span class="en">' + esc(t.en) + '</span>: ' + esc(t.ar) + '</li>').join('') + '</ul>';
  h += '<h2>الشرح خطوة بخطوة</h2>' + ex.steps.map((s, i) => '<div class="pdf-step"><h3>' + (i + 1) + '. ' + esc(s.title) + '</h3>' + md(s.body) + eqHtml(s.equation) + '</div>').join('');
  exportPdf(ex.title || lec.name, h);
}
function quizPdf(qs, title, score) {
  const L = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
  let h = score != null ? '<div class="pdf-sub">النتيجة: ' + score + ' / ' + qs.length + '</div>' : '';
  h += qs.map((q, i) => '<div class="pdf-q"><h3>' + (i + 1) + '. ' + inline(q.q, []) + '</h3><ol class="pdf-opts">' + q.options.map((o, k) => '<li' + (k === q.answer ? ' class="pdf-ok"' : '') + '>' + L[k] + ') ' + inline(o, []) + (k === q.answer ? ' ✓' : '') + '</li>').join('') + '</ol><div class="pdf-why">' + md(q.explanation || '') + '</div></div>').join('');
  exportPdf('اختبار: ' + title, h);
}

/* ---------- مؤقت بومودورو ---------- */
const POMO = { work: 25, short: 5, long: 15 };
const pomo = { mode: 'work', left: POMO.work * 60, end: 0, run: false, count: LS.get('pomoDay', { d: '', n: 0 }), tick: null };
function pomoToday() { const t = ymd(new Date()); if (pomo.count.d !== t) pomo.count = { d: t, n: 0 }; return pomo.count; }
function pomoBeep() { try { const C = window.AudioContext || window.webkitAudioContext; const c = new C(); [0, 0.25, 0.5].forEach(t => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(c.destination); o.start(c.currentTime + t); o.stop(c.currentTime + t + 0.15); }); } catch (e) {} if (navigator.vibrate) navigator.vibrate([200, 100, 200]); }
function pomoNext() {
  if (pomo.mode === 'work') { const c = pomoToday(); c.n++; LS.set('pomoDay', c); pomo.mode = c.n % 4 === 0 ? 'long' : 'short'; toast('خلّصت جلسة تركيز 🎉 خد راحة'); }
  else { pomo.mode = 'work'; toast('الراحة خلصت. يلا نركّز'); }
  pomo.left = POMO[pomo.mode] * 60; pomo.run = false; pomo.end = 0; pomoBeep();
}
function pomoStep() {
  if (pomo.run) { pomo.left = Math.max(0, Math.round((pomo.end - Date.now()) / 1000)); if (pomo.left <= 0) { pomoNext(); } }
  pomoPaint();
}
function pomoPaint() {
  const m = String(Math.floor(pomo.left / 60)).padStart(2, '0'), s = String(pomo.left % 60).padStart(2, '0');
  const label = pomo.mode === 'work' ? 'وقت التركيز' : pomo.mode === 'short' ? 'راحة قصيرة' : 'راحة طويلة';
  const pct = Math.round(100 * (1 - pomo.left / (POMO[pomo.mode] * 60))) + '%';
  $$('.card.pomo').forEach(box => {
    const time = $('.pomo-time', box), mode = $('.pomo-mode', box), go1 = $('.row-btns .chip', box), cnt = $('.pomo-cnt', box), bar = $('.bar i', box);
    if (!time || !mode || !go1) return;
    time.textContent = m + ':' + s; mode.textContent = label;
    go1.textContent = pomo.run ? 'إيقاف مؤقت' : 'ابدأ';
    if (cnt) cnt.textContent = 'جلسات النهارده: ' + pomoToday().n;
    if (bar) bar.style.width = pct;
    box.className = 'card pomo ' + pomo.mode;
  });
}
function pomoCard() {
  const c = el('div', 'card pomo');
  c.innerHTML = cardHead('clock', 'بومودورو', 'جلسة شغل 25 دقيقة') + '<div class="pomo-mode"></div><div class="pomo-time">25:00</div><div class="bar"><i></i></div><div class="muted pomo-cnt"></div>';
  const row = el('div', 'row-btns');
  const go1 = el('button', 'chip p', 'ابدأ'); go1.type = 'button';
  const rs = el('button', 'chip', 'من الأول'); rs.type = 'button';
  const sk = el('button', 'chip', 'تخطّي'); sk.type = 'button';
  go1.onclick = () => { if (pomo.run) { pomo.run = false; pomo.left = Math.max(0, Math.round((pomo.end - Date.now()) / 1000)); } else { pomo.run = true; pomo.end = Date.now() + pomo.left * 1000; } pomoPaint(); };
  rs.onclick = () => { pomo.run = false; pomo.left = POMO[pomo.mode] * 60; pomoPaint(); };
  sk.onclick = () => { pomo.mode = pomo.mode === 'work' ? 'short' : 'work'; pomo.run = false; pomo.left = POMO[pomo.mode] * 60; pomoPaint(); };
  row.append(go1, rs, sk); c.append(row);
  if (!pomo.tick) pomo.tick = setInterval(pomoStep, 500);
  pomoPaint(); return c;
}

/* ---------- تحليل نقاط الضعف ---------- */
function weakCard() {
  const c = el('div', 'card weak'); c.innerHTML = '<h3>📊 نقاط الضعف</h3>';
  const items = [];
  Object.keys(S.stats).forEach(n => { const s = S.stats[n]; if (s.a >= 3) { const p = Math.round(100 * s.c / s.a); if (p < 70) items.push({ name: n, p, a: s.a, w: S.wrongs.filter(x => x.lecture === n).length }); } });
  items.sort((x, y) => x.p - y.p);
  if (!items.length && !S.wrongs.length) { c.append(el('div', 'muted', 'لسه مفيش بيانات كفاية. بعد ما تحل كام سؤال هطلعلك المحاضرات اللي محتاجة تراجعها.')); return c; }
  if (!items.length) c.append(el('div', 'muted', 'مفيش محاضرة نسبتها تحت 70% لحد دلوقتي. كمّل.'));
  items.slice(0, 4).forEach(x => {
    const lec = S.lectures.find(l => l.name === x.name);
    const d = el('div', 'weak-item'); d.innerHTML = '<div class="row"><span>' + esc(x.name) + '</span><b class="' + (x.p < 50 ? 'bad' : 'mid') + '">' + x.p + '%</b></div><div class="bar"><i style="width:' + x.p + '%"></i></div><div class="muted">' + x.a + ' سؤال' + (x.w ? ' · ' + x.w + ' غلط محفوظ' : '') + '</div>';
    if (lec) { const b = el('button', 'chip p', 'اتختبر في ' + (x.p < 50 ? 'الأساسيات' : 'المحاضرة')); b.type = 'button'; b.onclick = () => startQuiz(lec.id, 8); const r = el('div', 'row-btns'); r.append(b); d.append(r); }
    c.append(d);
  });
  const by = {}; S.wrongs.forEach(w => { const k = w.lecture || 'غير محدد'; by[k] = (by[k] || 0) + w.count; });
  const top = Object.keys(by).sort((x, y) => by[y] - by[x])[0];
  if (top) c.append(el('div', 'note', '<b>أكتر مكان بتغلط فيه:</b> ' + esc(top) + ' (' + by[top] + ' غلطة)'));
  if (S.confused.length) c.append(el('div', 'muted', 'ومعاك ' + S.confused.length + ' حاجة ضغطت عليها «مفهمتش».'));
  return c;
}

/* ---------- الميكروفون ---------- */
function showMicHelp() { toast('الميكروفون مش مسموح. فعّله من إعدادات الموقع في كروم.'); }
function setupMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition; const btn = $('#micBtn'); if (!btn) return;
  if (!SR) { btn.hidden = true; return; }
  const input = $('#chatIn'); let rec = null, on = false, base = '';
  const stop = () => { on = false; btn.classList.remove('rec'); btn.setAttribute('aria-pressed', 'false'); try { rec && rec.stop(); } catch (e) {} };
  let asking = false;
  btn.onclick = () => {
    if (on) { stop(); return; }
    if (asking) return;
    const md = navigator.mediaDevices;
    if (md && typeof md.getUserMedia === 'function') {
      asking = true;
      let p;
      try { p = md.getUserMedia({ audio: true }); } catch (e) { p = Promise.reject(e); }
      p.then(st => { try { st.getTracks().forEach(t => t.stop()); } catch (e) {} asking = false; startRec(); })
        .catch(err => { asking = false; const n = err && err.name; if (n === 'NotAllowedError' || n === 'PermissionDeniedError') showMicHelp('gUM ' + n + ' / ' + (err && err.message)); else startRec(); });
    } else startRec();
  };
  const startRec = () => {
    rec = new SR(); rec.lang = 'ar-EG'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    base = input.value ? input.value.trim() + ' ' : '';
    rec.onresult = e => { let t = ''; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; input.value = (base + t).slice(0, 2000); input.dispatchEvent(new Event('input')); };
    rec.onerror = e => { stop(); const er = e.error; if (er === 'not-allowed' || er === 'service-not-allowed') { showMicHelp('rec ' + er + ' / ' + (e.message || '')); } else toast(er === 'no-speech' ? 'مسمعتش حاجة. جرّب تاني' : er === 'network' ? 'محتاج نت عشان الصوت' : 'الميكروفون مش شغال دلوقتي'); };
    rec.onend = () => { stop(); input.focus(); };
    try { rec.start(); on = true; btn.classList.add('rec'); btn.setAttribute('aria-pressed', 'true'); toast('اتكلم دلوقتي…'); } catch (e) { stop(); }
  };
}

/* ---------- ملاحظات + إحصائيات + أسئلة غلط ---------- */
function addNote(text) { const t = String(text || '').trim().slice(0, 1500); if (!t) return; S.notes.unshift({ id: uid(), text: t, at: Date.now() }); S.notes = S.notes.slice(0, 100); save('notes'); renderNotes(); toast('اتحفظت في ملاحظاتي ✓'); }
function bumpStat(name, ok) { const s = S.stats[name] || { a: 0, c: 0 }; s.a++; if (ok) s.c++; S.stats[name] = s; save('stats'); }
function qkey(q) { return (q.q + '|' + q.options.join('|')).slice(0, 300); }
function addWrong(q) {
  const k = qkey(q); const ex = S.wrongs.find(w => w.k === k);
  if (ex) { ex.count++; ex.box = 0; ex.due = Date.now() + 2 * DAY; }
  else S.wrongs.unshift({ id: uid(), k, q: q.q, options: q.options, answer: q.answer, explanation: q.explanation || '', lecture: q.lecture || '', count: 1, box: 0, due: Date.now() + 2 * DAY });
  S.wrongs = S.wrongs.slice(0, 300); save('wrongs'); renderQuizHome();
}
const BOX_DAYS = [2, 5, 10, 20];

/* ---------- الاختبارات ---------- */
let quiz = null;
function renderQuizHome() {
  const box = $('#quizBox'); if (!box) return; if (quiz) return; box.innerHTML = '';
  const main = el('div', 'col main'), side = el('div', 'col side');
  const c1 = el('div', 'card');
  c1.innerHTML = cardHead('quiz', 'اختبار من محاضرة', 'الأسئلة بتتولد من المحاضرة نفسها');
  if (!S.lectures.length) c1.append(el('div', 'muted', 'ارفع محاضرة في الشات الأول، وبعدها اعمل اختبار منها.'));
  else {
    const sel = el('select'); sel.id = 'qLec';
    S.lectures.forEach(l => { const o = el('option', null, esc(l.name)); o.value = l.id; if (l.id === S.active) o.selected = true; sel.append(o); });
    const cnt = el('select'); cnt.id = 'qCnt';
    [5, 8, 10, 12].forEach(n => { const o = el('option', null, n + ' أسئلة'); o.value = n; if (n === 8) o.selected = true; cnt.append(o); });
    c1.append(el('label', 'f', 'المحاضرة'), sel, el('label', 'f', 'عدد الأسئلة'), cnt);
    const go1 = el('button', 'btn p full', 'ابدأ الاختبار'); go1.style.marginTop = '14px';
    go1.onclick = () => startQuiz(sel.value, +cnt.value);
    c1.append(go1);
    c1.insertAdjacentHTML('beforeend', '<div class="muted" style="font-size:11.4px;margin-top:9px;line-height:1.7">التصحيح فوري مع شرح لكل إجابة، وأي سؤال تغلط فيه بيتحفظ في أسئلة الصعبة.</div>');
  }
  main.append(c1);
  const c2 = el('div', 'card');
  c2.innerHTML = cardHead('doc', 'محاضرات جاهزة للاختبار', S.lectures.length ? S.lectures.length + ' ' + arPlural(S.lectures.length, ['محاضرة','محاضرتين','محاضرات','محاضرة']) : 'مفيش محاضرات');
  if (!S.lectures.length) c2.append(el('div', 'muted', 'كل محاضرة ترفعها تقدر تعمل منها اختبار على طول.'));
  S.lectures.slice(0, 6).forEach(l => {
    const d = el('div', 'item');
    d.innerHTML = '<span class="ic pink">' + uiIco('doc') + '</span><div class="t"><b>' + esc(l.name) + '</b><span>' +
      (l.pages ? l.pages + ' صفحة · ' : '') + (l.scanned ? 'ملف مصوّر' : Math.round((l.chars || 0) / 1000) + ' ألف حرف') + '</span></div>';
    const b = el('button', 'btn', 'اختبرني'); b.onclick = () => startQuiz(l.id, 8);
    const e = el('div', 'end'); e.append(b); d.append(e); c2.append(d);
  });
  main.append(c2);
  const tip = el('div', 'card');
  tip.innerHTML = cardHead('target', 'قبل ما تبدأ', 'من تجربتك') + '<div class="note">٨ أسئلة على ٤ اختيارات أحسن من ١٢: بتخلص في ٥ دقايق، والشرح بييجي بعد كل إجابة.</div>';
  side.append(tip);
  box.append(twoCol(main, side));
}
async function startQuiz(lecId, count) {
  const l = lectureById(lecId); if (!l) { toast('اختار محاضرة'); return; }
  const box = $('#quizBox'); box.innerHTML = ''; const w = el('div', 'card', '<span class="typing"><i></i><i></i><i></i></span> بعمل الأسئلة…'); box.append(w);
  try { await ensureLecText(lecId); const r = await api(Object.assign({ mode: 'quiz', count: count || 8 }, lectureContext(lecId)));
    quiz = { qs: r.questions.map(q => Object.assign(q, { lecture: l.name })), i: 0, score: 0, title: l.name, review: false }; runQuiz();
  } catch (e) { box.innerHTML = ''; box.append(el('div', 'card', '<div class="warn">' + esc(e.message) + '</div>')); const b = el('button', 'btn sec', 'رجوع'); b.onclick = () => { quiz = null; renderQuizHome(); }; box.append(b); }
}
async function startConfusedQuiz() {
  const box = $('#quizBox'); box.innerHTML = ''; box.append(el('div', 'card', '<span class="typing"><i></i><i></i><i></i></span> بعمل الأسئلة…'));
  const name = 'الحاجات اللي مفهمتهاش';
  try { const r = await api({ mode: 'quiz', count: 6, lecture_text: S.confused.slice(0, 12).map(x => x.text).join('\n\n'), lecture_name: name });
    quiz = { qs: r.questions.map(q => Object.assign(q, { lecture: name })), i: 0, score: 0, title: name, review: false }; runQuiz();
  } catch (e) { box.innerHTML = ''; box.append(el('div', 'card', '<div class="warn">' + esc(e.message) + '</div>')); const b = el('button', 'btn sec', 'رجوع'); b.onclick = () => { quiz = null; renderQuizHome(); }; box.append(b); }
}
function startReview(list) { quiz = { qs: list.map(w => ({ q: w.q, options: w.options, answer: w.answer, explanation: w.explanation, lecture: w.lecture, wid: w.id })), i: 0, score: 0, title: 'مراجعة الأسئلة الغلط', review: true }; runQuiz(); }
function runQuiz() {
  const box = $('#quizBox'); box.innerHTML = '';
  if (quiz.i >= quiz.qs.length) {
    const pct = Math.round(100 * quiz.score / quiz.qs.length);
    const c = el('div', 'card', '<h3>خلّصت! ' + (pct >= 80 ? '🎉' : pct >= 60 ? '👍' : '💪') + '</h3><div class="grade"><b>' + quiz.score + ' / ' + quiz.qs.length + '</b><br><small>' + pct + '%</small></div><div class="muted" style="margin-top:8px">' + (pct >= 60 ? 'كويس. الأسئلة الغلط اتحفظت وهترجعلك.' : 'مش مشكلة. راجع الأسئلة الغلط وجرّب تاني.') + '</div>');
    const pq = el('button', 'btn sec', 'تصدير الأسئلة PDF'); pq.style.marginTop = '10px'; const qq = quiz; pq.onclick = () => quizPdf(qq.qs, qq.title, qq.score); c.append(pq);
    const b = el('button', 'btn', 'رجوع'); b.style.marginTop = '10px'; b.onclick = () => { quiz = null; renderQuizHome(); }; c.append(b); box.append(c); return;
  }
  const q = quiz.qs[quiz.i]; const c = el('div', 'card');
  c.innerHTML = '<h3>' + esc(quiz.title) + ' · سؤال ' + (quiz.i + 1) + ' من ' + quiz.qs.length + '</h3><div class="bar"><i style="width:' + Math.round(100 * quiz.i / quiz.qs.length) + '%"></i></div><div style="margin:12px 0;line-height:1.9">' + inline(q.q, []) + '</div>';
  const fb = el('div'); let done = false; const next = el('button', 'btn', quiz.i === quiz.qs.length - 1 ? 'شوف النتيجة' : 'السؤال اللي بعده ←'); next.hidden = true; next.style.marginTop = '10px';
  q.options.forEach((o, k) => {
    const b = el('button', 'opt'); b.type = 'button'; b.innerHTML = '<span class="optm">' + 'ABCDEFGH'[k] + '</span><span class="optt">' + inline(o, []) + '</span>';
    b.onclick = () => { if (done) return; done = true; const ok = k === q.answer; $$('.opt', c).forEach((x, j) => { x.disabled = true; if (j === q.answer) x.classList.add('ok'); else if (j === k) x.classList.add('no'); });
      if (ok) quiz.score++;
      if (quiz.review) { const w = S.wrongs.find(x => x.id === q.wid); if (w) { if (ok) { w.box++; if (w.box >= BOX_DAYS.length) { bury('wrongs', w.id); S.wrongs = S.wrongs.filter(x => x !== w); } else w.due = Date.now() + BOX_DAYS[w.box] * DAY; } else { w.count++; w.box = 0; w.due = Date.now() + 2 * DAY; } save('wrongs'); } }
      else { bumpStat(q.lecture, ok); if (!ok) addWrong(q); }
      fb.innerHTML = '<div class="note">' + (ok ? '<b>صح ✓</b> ' : '<b>غلط ✗</b> ') + md(q.explanation) + (ok || quiz.review ? '' : '<span class="tag">اتحفظ في أسئلتي الغلط</span>') + (ok && quiz.review && !S.wrongs.find(x => x.id === q.wid) ? '<span class="tag">اتقنته وشلته من القائمة 👏</span>' : '') + '</div>'; next.hidden = false; };
    c.append(b);
  });
  next.onclick = () => { quiz.i++; runQuiz(); }; c.append(fb, next);
  const ex = el('button', 'link', 'خروج من الاختبار'); ex.onclick = () => { quiz = null; renderQuizHome(); }; c.append(ex); box.append(c);
}

/* ---------- الخطة ---------- */
function renderPlan() {
  const box = $('#planBox'); if (!box) return; box.innerHTML = '';
  const main = el('div', 'col main'), side = el('div', 'col side');
  const p = S.plan || {};
  const hours = Math.max(1, Math.min(10, +p.hours || 3));
  const rest = p.rest == null ? '5' : String(p.rest);
  let draft = planSubjects(p);
  if (!draft.length) draft = [{ id: 's' + Date.now().toString(36), name: '', exam: '', lectures: 12 }];
  const restOpts = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
    .map((d, i) => '<option value="' + i + '"' + (rest === String(i) ? ' selected' : '') + '>' + d + '</option>').join('');
  const c = el('div', 'card');
  c.innerHTML = cardHead('cal', 'خطة المذاكرة', 'حدّد موادك وامتحاناتها، ووردة توزّع اليوم بينهم')
    + '<label class="f" style="margin-top:4px">المواد</label><div id="subjList"></div>'
    + '<button class="addsub" id="addSubj" type="button">+ ضيف مادة تانية</button>'
    + '<div class="frow"><div><label class="f">ساعات المذاكرة في اليوم</label><input id="pHrs" type="number" min="1" max="10" value="' + esc(hours) + '"></div>'
    + '<div><label class="f">يوم الراحة الأسبوعي</label><select id="pRest"><option value="">من غير يوم راحة</option>' + restOpts + '</select></div></div>'
    + '<div class="sumline" id="planSum"></div>';
  const b = el('button', 'btn p full', 'اعمل الخطة'); b.style.marginTop = '12px';
  const out = el('div'); out.id = 'planOut';
  const list = $('#subjList', c);
  const nearestOf = () => { let best = null; draft.forEach(s => { const d = parseDate(s.exam); if (d && (!best || d < best.d)) best = { d: d, s: s }; }); return best ? best.s : null; };
  const sumLine = () => {
    const lecs = draft.reduce((a, s) => a + Math.max(0, +s.lectures || 0), 0);
    const near = nearestOf(), dl = near ? Math.max(0, Math.ceil((parseDate(near.exam) - new Date()) / DAY)) : 0;
    $('#planSum', c).textContent = arNum(draft.length) + ' ' + (draft.length === 1 ? 'مادة' : 'مواد') + ' · ' + arNum(lecs) + ' محاضرة · ' + arNum(hours) + ' ساعات في اليوم' + (near ? ' · أقرب امتحان بعد ' + arNum(dl) + ' يوم' : '');
  };
  const draw = () => {
    list.innerHTML = ''; const nr = nearestOf();
    draft.forEach((s, i) => {
      const w = el('div', 'subj');
      w.innerHTML = '<div class="srow"><input maxlength="40" placeholder="مثلًا Math 2" value="' + esc(s.name || '') + '" aria-label="اسم المادة">'
        + (nr && nr === s ? '<span class="tag">الأقرب</span>' : '')
        + '<button class="sx" type="button" aria-label="شيل المادة">×</button></div>'
        + '<div class="frow"><div><label class="f">تاريخ الامتحان</label><input type="date" value="' + esc(s.exam || '') + '"></div>'
        + '<div><label class="f">عدد المحاضرات</label><input type="number" min="1" max="60" value="' + esc(s.lectures) + '"></div></div>';
      const ins = w.querySelectorAll('input');
      const nm = ins[0], dt = ins[1], lc = ins[2];
      nm.oninput = () => { s.name = nm.value; };
      dt.onchange = () => { s.exam = dt.value; draw(); sumLine(); };
      lc.oninput = () => { s.lectures = Math.max(1, Math.min(60, +lc.value || 1)); sumLine(); };
      w.querySelector('.sx').onclick = () => { draft.splice(i, 1); draw(); sumLine(); };
      list.append(w);
    });
    if (!draft.length) list.innerHTML = '<div class="muted" style="font-size:12px;margin-top:8px">مفيش مواد. ضيف مادة الأول.</div>';
  };
  $('#addSubj', c).onclick = () => {
    draft.push({ id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: '', exam: '', lectures: 12 });
    draw(); sumLine();
  };
  draw(); sumLine();
  b.onclick = () => {
    const subs = draft.map(s => ({ id: s.id, name: (s.name || '').trim(), exam: s.exam || '', lectures: Math.max(1, Math.min(60, +s.lectures || 1)) }));
    S.plan = { subjects: subs, hours: +$('#pHrs').value, rest: $('#pRest').value, done: (S.plan && S.plan.done) || {}, tdone: (S.plan && S.plan.tdone) || {} };
    save('plan'); showPlan(out); renderTodayPlan(); renderPlanSide(); renderChatSide();
  };
  c.append(b); main.append(c, out);
  const prog = el('div', 'card'); prog.id = 'planProg'; side.append(prog);
  box.append(twoCol(main, side));
  if (S.plan && planSubjects(S.plan).length) showPlan(out);
  renderPlanSide();
}
function showPlan(out) {
  out.innerHTML = ''; const r = buildPlan(S.plan);
  if (r.error) { out.append(el('div', 'card', '<div class="warn">' + esc(r.error) + '</div>')); return; }
  const c = el('div', 'card'); const done = S.plan.done || (S.plan.done = {});
  const nSubs = planSubjects(S.plan).length;
  c.innerHTML = '<h3 style="margin:0 0 6px">الخطة: ' + arNum(r.total) + ' يوم · ' + arNum(nSubs) + ' ' + (nSubs === 1 ? 'مادة' : 'مواد') + '</h3>'
    + '<div class="muted" style="font-size:11.8px;line-height:1.7">أقرب امتحان ' + esc(r.nearest) + ' · ' + esc(fmtDate(r.exam)) + (r.review ? ' · مراجعة آخر ' + arNum(r.review) + ' أيام قبل كل امتحان' : '') + '</div>'
    + (r.warn ? '<div class="warn" style="margin-top:8px">' + esc(r.warn) + '</div>' : '');
  const today = ymd(new Date()); let limit = 10; const list = el('div');
  function draw() {
    list.innerHTML = '';
    r.days.slice(0, limit).forEach(x => {
      const row = el('div', 'row'); row.style.alignItems = 'flex-start';
      const box2 = el('div'); box2.style.cssText = 'flex:1;min-width:0';
      if (x.rest) {
        box2.innerHTML = '<div class="pday"><div class="pdh"><i></i><b>' + esc(fmtDate(x.date)) + '</b><span class="tag">راحة</span></div><i></i><span class="muted">مفيش مهام النهارده</span><span></span></div>';
        row.append(box2);
      } else {
        const tot = (x.items || []).reduce((a, i) => a + i.hours, 0);
        let h = '<div class="pday"><div class="pdh"><i></i><b' + (x.date === today ? ' style="color:var(--rose)"' : '') + '>' + esc(fmtDate(x.date)) + (x.date === today ? ' (النهارده)' : '') + '</b><span class="tag">' + arNum(tot) + ' س</span></div>';
        (x.items || []).forEach(i => {
          h += '<i class="psd" style="background:' + i.color + '"></i><span class="pt"><b>' + esc(i.name) + '</b> <span class="muted">' + esc(i.text) + '</span></span><span class="tag">' + arNum(i.hours) + ' س</span>';
        });
        if (!(x.items || []).length) h += '<i></i><span class="muted">مفيش حاجة في الخطة النهاردة</span><span></span>';
        h += '</div>';
        box2.innerHTML = h;
        const cb = document.createElement('input'); cb.type = 'checkbox'; cb.style.width = 'auto'; cb.checked = !!done[x.date]; cb.setAttribute('aria-label', 'تم');
        cb.onchange = () => { if (cb.checked) done[x.date] = 1; else delete done[x.date]; save('plan'); };
        row.append(box2, cb);
      }
      list.append(row);
    });
    if (limit < r.days.length) {
      const m = el('button', 'btn sec', 'اعرض كل الأيام (' + arNum(r.days.length) + ')');
      m.style.marginTop = '10px'; m.onclick = () => { limit = 999; draw(); }; list.append(m);
    }
  }
  draw(); c.append(list); out.append(c);
  renderPlanSide();
}

/* ---------- الأدوات ---------- */
function gradeOf(pct) { for (const g of HUE.grades) if (pct >= g.min) return g; return HUE.grades[HUE.grades.length - 1]; }
const fmt1 = n => (Math.round(n * 100) / 100).toFixed(2);
function courseByCode(c) { return HUE.courses.find(x => x.code === c); }
function unlocks(code, seen) { seen = seen || new Set(); HUE.courses.filter(c => c.pre.includes(code)).forEach(c => { if (!seen.has(c.code)) { seen.add(c.code); unlocks(c.code, seen); } }); return seen; }
function needs(code, seen) { seen = seen || new Set(); const c = courseByCode(code); (c ? c.pre : []).forEach(p => { if (!seen.has(p)) { seen.add(p); needs(p, seen); } }); return seen; }
function chip(code, cls) { const c = courseByCode(code); return '<span class="chip ' + (cls || '') + '">' + esc(code) + (c ? ' ' + esc(c.name) : '') + '</span>'; }
function renderTools() {
  const box = $('#toolsBox'); if (!box) return; box.innerHTML = '';
  const _main = el('div', 'col main'), _side = el('div', 'col side');
  // محوّل
  const c1 = el('div', 'card'); c1.id = 't-conv'; c1.innerHTML = '<h3>محوّل النسبة للتقدير</h3><div style="display:flex;gap:10px;align-items:center"><div style="flex:1"><label class="f">النسبة المئوية</label><input id="cvIn" type="number" inputmode="decimal" min="0" max="100" step="0.1" placeholder="مثلًا 86"></div><div class="grade" id="cvOut"><b>—</b><br><small>اكتب نسبة</small></div></div><div class="muted" id="cvNote" style="margin-top:6px">النجاح من ' + HUE.passPct + '% (D = 1.0).</div><details style="margin-top:8px"><summary class="link">جدول التقديرات كامل</summary><table class="tbl"><tr><th>التقدير</th><th>النقاط</th><th>النسبة</th></tr>' + HUE.grades.map((g, i) => '<tr><td style="direction:ltr;text-align:right">' + g.sym + '</td><td>' + fmt1(g.pts) + '</td><td>' + (g.sym === 'F' ? 'أقل من 60%' : g.min + '%' + (i ? ' حتى أقل من ' + HUE.grades[i - 1].min + '%' : ' وأعلى')) + ' · ' + g.ar + '</td></tr>').join('') + '</table></details>';
  _main.append(c1);
  $('#cvIn', c1).oninput = e => { const v = parseFloat(e.target.value), o = $('#cvOut', c1); if (isNaN(v) || v < 0 || v > 100) { o.innerHTML = '<b>—</b><br><small>' + (e.target.value ? 'من 0 لـ 100 بس' : 'اكتب نسبة') + '</small>'; return; } const g = gradeOf(v); o.innerHTML = '<b>' + g.sym + '</b><br><small>' + fmt1(g.pts) + ' · ' + g.ar + '</small>'; $('#cvNote', c1).textContent = v < HUE.passPct ? 'أقل من 60%: رسوب في المادة (F).' : 'ناجح ✓ (الحد الأدنى للنجاح ' + HUE.passPct + '%).'; };
  // متطلبات
  const c2 = el('div', 'card'); c2.id = 't-pre'; c2.innerHTML = '<h3>مستكشف المتطلبات السابقة</h3><label class="f">اختار مادة</label>';
  const sel = el('select'); sel.id = 'preSel'; for (let l = 0; l <= 4; l++) { const g = el('optgroup'); g.label = 'ليفل ' + l + (l ? ' (من صورة، راجع الجدول الرسمي)' : ''); HUE.courses.filter(c => c.level === l).forEach(c => { const o = el('option', null, esc(c.code + ' · ' + c.name)); o.value = c.code; if (c.code === 'BAS 012') o.selected = true; g.append(o); }); sel.append(g); }
  const res = el('div'); c2.append(sel, res); _side.append(c2);
  const show = () => { const code = sel.value, c = courseByCode(code), n = Array.from(needs(code)), u = Array.from(unlocks(code));
    res.innerHTML = '<div class="muted" style="margin-top:8px">ترم ' + c.sem + ' · ليفل ' + c.level + (c.hrs ? ' · ' + c.hrs + ' ساعات' : '') + '</div><h4 style="margin-top:8px;color:var(--lilac)">لازم تنجح الأول في:</h4>'
      + (n.length ? '<div class="pre">' + n.reverse().map(x => chip(x)).join('<span class="arr">▶</span>') + '<span class="arr">▶</span>' + chip(code, 'p') + '</div>' : '<div class="muted">مفيش متطلب سابق.</div>') + (c.preNote ? '<div class="warn">' + esc(c.preNote) + '</div>' : '')
      + '<h4 style="margin-top:10px;color:var(--lilac)">نجاحك فيها بيفتح:</h4>' + (u.length ? '<div class="pre">' + u.map(x => chip(x)).join('') + '</div>' : '<div class="muted">مفيش مواد بتعتمد عليها في برنامج الحاسبات.</div>')
      + (c.approx ? '<div class="warn" style="margin-top:8px">بيانات ليفل 1 إلى 4 اتقرت من صورة صغيرة. راجع شجرة البرنامج الرسمية قبل ما تعتمد عليها في التسجيل.</div>' : ''); };
  const showAll = () => { show(); const code = sel.value, c = courseByCode(code), nm = c.code + ' ' + c.name;
    const r = el('div', 'row-btns'); r.style.marginTop = '10px';
    const a1 = el('button', 'chip p', 'اسأل وردة عن المادة'); a1.type = 'button';
    a1.onclick = () => { go('chat'); askChat('اشرحلي مادة ' + nm + ': الساعات والمتطلب السابق وإيه بتفتحلي وفي أي فصل.'); };
    const a2 = el('button', 'chip', 'اختبرني فيها'); a2.type = 'button';
    a2.onclick = () => { go('chat'); askChat('اسألني 5 أسئلة سريعة عن مادة ' + nm + ' (الساعات والمتطلب السابق وموقعها في الخطة) وصحّحلي بعد ما أجاوب.'); };
    r.append(a1, a2); res.append(r); };
  sel.onchange = showAll; showAll();
  // GPA
  const c3 = el('div', 'card'); c3.id = 't-gpa'; c3.innerHTML = '<h3>حاسبة GPA</h3>'; const rows = el('div'); const out = el('div');
  const gopt = g => HUE.grades.map(x => '<option dir="ltr"' + (x.sym === g ? ' selected' : '') + '>' + x.sym + '</option>').join('');
  const calc = () => { let H = 0, P = 0; S.gpaRows.forEach(r => { const g = HUE.grades.find(x => x.sym === r.g); if (g && r.h > 0) { H += r.h; P += r.h * g.pts; } });
    out.innerHTML = '<div class="grade" style="margin-top:8px"><b>' + (H ? fmt1(P / H) : '—') + '</b><br><small>GPA الترم · ' + H + ' ساعة</small></div>'; return { H, P }; };
  const drawRows = () => { rows.innerHTML = ''; S.gpaRows.forEach((r, i) => { const d = el('div', 'row'); d.style.gap = '6px';
    d.innerHTML = '<input style="flex:2" aria-label="اسم المادة" maxlength="30" value="' + esc(r.name) + '"><input style="flex:1" type="number" min="1" max="6" aria-label="الساعات" value="' + esc(r.h) + '"><select class="gsel" dir="ltr" style="flex:1" aria-label="التقدير">' + gopt(r.g) + '</select><button class="link" aria-label="حذف">✕</button>';
    const [n, h, g, x] = d.children; n.oninput = () => { r.name = n.value; save('gpaRows'); }; h.oninput = () => { r.h = Math.max(0, Math.min(6, +h.value || 0)); save('gpaRows'); calc(); }; g.onchange = () => { r.g = g.value; save('gpaRows'); calc(); }; x.onclick = () => { S.gpaRows.splice(i, 1); save('gpaRows'); drawRows(); calc(); }; rows.append(d); }); };
  const add = el('button', 'btn sec', '+ إضافة مادة'); add.style.marginTop = '8px'; add.onclick = () => { S.gpaRows.push({ name: '', h: 3, g: 'B' }); save('gpaRows'); drawRows(); calc(); };
  const tg = el('details'); tg.innerHTML = '<summary class="link" style="margin-top:10px">🎯 محتاج كام الترم الجاي عشان أوصل لهدفي؟</summary><label class="f">GPA التراكمي الحالي</label><input id="gCur" type="number" step="0.01" min="0" max="4"><label class="f">الساعات اللي خلصتها</label><input id="gHrs" type="number" min="0"><label class="f">هدفك للـGPA التراكمي</label><input id="gTar" type="number" step="0.01" min="0" max="4"><label class="f">ساعات الترم الجاي</label><input id="gNext" type="number" min="1" max="24" value="16"><div id="gRes" class="note" style="margin-top:8px" hidden></div>';
  const tcalc = () => { const cur = parseFloat($('#gCur', tg).value), H = parseFloat($('#gHrs', tg).value), t = parseFloat($('#gTar', tg).value), n = parseFloat($('#gNext', tg).value), o = $('#gRes', tg);
    if ([cur, H, t, n].some(isNaN) || n <= 0 || t > 4 || cur > 4) { o.hidden = true; return; } const need = (t * (H + n) - cur * H) / n; o.hidden = false;
    o.textContent = need > 4 ? 'مش ممكن توصل ' + t + ' في ترم واحد بالساعات دي. محتاج ' + fmt1(need) + ' والحد الأقصى 4.00.' : need <= 0 ? 'وصلت هدفك بالفعل، حتى لو جبت 0 الترم الجاي (مش هنصحك 😄).' : 'محتاج GPA ' + fmt1(need) + ' في الترم الجاي (' + n + ' ساعة) عشان توصل ' + fmt1(t) + ' تراكمي.'; };
  $$('input', tg).forEach(i => i.oninput = tcalc);
  c3.append(rows, add, out, tg); _main.append(c3); drawRows(); calc();
  // ملاحظات
  const c4 = el('div', 'card'); c4.id = 't-notes'; c4.innerHTML = '<h3>ملاحظاتي</h3><div id="notesList"></div>'; _side.append(c4);
  renderNotes(); box.append(twoCol(_main, _side)); upgradeHeads(box);
}
function renderNotes() {
  const b = $('#notesList'); if (!b) return; b.innerHTML = '';
  if (!S.notes.length) { b.append(el('div', 'muted', 'اضغط «حفظ في ملاحظاتي» تحت أي رد وهيظهر هنا.')); return; }
  S.notes.forEach(n => { const d = el('div', 'note'); d.textContent = n.text; const c = el('div', 'row-btns'); const cp = el('button', 'chip', 'نسخ'); cp.onclick = () => copyText(n.text); const rm = el('button', 'chip', 'حذف'); rm.onclick = () => { S.notes = S.notes.filter(x => x !== n); bury('notes', n.id); save('notes'); renderNotes(); }; c.append(cp, rm); d.append(c); b.append(d); });
}
function renderLectures() {
  const b = $('#lecList'); if (!b) return; b.innerHTML = '';
  if (!S.lectures.length) { b.append(el('div', 'muted', 'ارفع محاضرة من الشات وهتتحفظ في حسابك وتظهر على أي جهاز تدخل منه.')); return; }
  S.lectures.forEach(l => { const d = el('div', 'row'); d.style.flexWrap = 'wrap'; d.innerHTML = '<div><b>' + esc(l.name) + '</b><div class="muted">' + (l.pages ? l.pages + ' صفحة · ' : '') + (l.scanned ? 'ملف مصوّر (الشات بيعتمد على الملخص)' : Math.round(l.chars / 1000) + ' ألف حرف') + '</div></div>';
    const c = el('div', 'row-btns'); const a = el('button', 'chip' + (S.active === l.id ? ' on' : ''), S.active === l.id ? 'نشطة' : 'خليها نشطة في الشات'); a.onclick = () => { setActive(S.active === l.id ? null : l.id); renderLectures(); };
    const q = el('button', 'chip', 'اختبار'); q.onclick = () => { go('quiz'); startQuiz(l.id, 8); };
    const x = el('button', 'chip', 'حذف'); x.onclick = () => { if (!confirm('تمسح المحاضرة؟')) return; S.lectures = S.lectures.filter(y => y !== l); delete S.lecText[l.id]; if (S.active === l.id) S.active = null; S.lecDel[l.id] = Date.now(); LS.set('lecDel', S.lecDel); save('lectures', 'lecText', 'active'); delLectureRemote(l.id); renderLectures(); renderPending(); renderQuizHome(); };
    c.append(a, q, x); d.append(c); b.append(d); });
}

/* ---------- المفتاح ---------- */
function renderKey(host) {
  const box = host || $('#keyBox'); if (!box) return; box.innerHTML = ''; const has = !!LS.get('key', '');
  const g = el('div', 'card guide'); g.innerHTML = '<h3>🔑 إزاي تجيب مفتاح Gemini مجانًا (دقيقتين)</h3>'
    + '<div class="stepn"><i>1</i><div>افتح <a href="' + GEMINI_URL + '" target="_blank" rel="noopener noreferrer" class="en">aistudio.google.com/apikey</a> وسجّل دخول بحساب جوجل بتاعك.</div></div>'
    + '<div class="stepn"><i>2</i><div>لو ظهرتلك شروط الاستخدام (<span class="en">Terms of Service</span>) وافق عليها.</div></div>'
    + '<div class="stepn"><i>3</i><div>اضغط <span class="en">Create API key</span>. لو طلب مشروع، اختار مشروعك أو اعمل واحد جديد (<span class="en">Create project</span>).</div></div>'
    + '<div class="stepn"><i>4</i><div>انسخ المفتاح اللي ظهرلك.</div></div>'
    + '<div class="stepn"><i>5</i><div>ارجع هنا، الصقه في الخانة اللي تحت واضغط «حفظ».</div></div>'
    + '<a class="btn" href="' + GEMINI_URL + '" target="_blank" rel="noopener noreferrer">فتح Google AI Studio ↗</a>'
    + '<div class="muted" style="margin-top:8px">لو زرار «Create API key» مش شغال، ممكن يكون في مشروع جوجل لازم تستورده الأول (<span class="en">Import projects</span> من <span class="en">Dashboard › Projects</span>). النسخة المجانية ليها حدود استخدام يومية ودقيقية من جوجل.</div>';
  const k = el('div', 'card'); k.innerHTML = '<h3>المفتاح بتاعك</h3><div class="muted" id="keyState">' + (has ? 'المفتاح محفوظ على جهازك ✓' : 'لسه مفيش مفتاح.') + '</div><label class="f">الصق المفتاح هنا</label><input id="keyIn" type="password" dir="ltr" autocomplete="off" spellcheck="false" placeholder="الصق المفتاح">';
  const sv = el('button', 'btn', 'حفظ'); sv.style.marginTop = '8px';
  sv.onclick = () => { const v = $('#keyIn').value.trim(); if (!/^[A-Za-z0-9_.\-]{20,200}$/.test(v)) { toast('شكل المفتاح غلط. انسخه كامل من غير مسافات.'); return; } LS.set('key', v); $('#keyIn').value = ''; renderKey(); toast('اتحفظ ✓'); };
  const tst = el('button', 'btn sec', 'جرّب المفتاح'); tst.style.marginTop = '8px'; tst.onclick = async () => { tst.disabled = true; try { await api({ mode: 'chat', question: 'قولي مرحبا في كلمة واحدة', history: [] }); toast('المفتاح شغال ✓'); } catch (e) { toast(e.message.slice(0, 80)); } tst.disabled = false; };
  k.append(sv, tst);
  if (has) { const rm = el('button', 'link', 'مسح المفتاح من جهازي'); rm.style.marginTop = '8px'; rm.onclick = () => { LS.del('key'); renderKey(); }; k.append(rm); }
  k.append(el('p', 'muted', '🔒 المفتاح بيتحفظ في متصفحك بس وبيتبعت مع كل طلب لسيرفر التطبيق عشان يكلّم جوجل. مش بيتكتب في الكود ولا بيتحفظ عندنا. متبعتوش لحد، ومتصوّروش.'));
  const w = el('div', 'card'); w.innerHTML = '<h3>اللي بيفتحه المفتاح</h3><div class="row"><span>تلخيص وشرح المحاضرات خطوة بخطوة</span>✓</div><div class="row"><span>الأسئلة والاختبارات من المحاضرة</span>✓</div><div class="row"><span>الشات بعد ما ترفع ملف</span>✓</div><div class="row"><span>رفع ملفات كتير مع بعض، من غير حد لعدد المحاضرات</span>✓</div>';
  box.append(g, k, w); upgradeHeads(box);
}


/* ---------- تاب الإعدادات: الحساب والمزامنة + المفتاح + إعدادات المذاكرة ---------- */
function setHead(icon, title, sub) {
  return '<div class="chead"><span class="chip-i">' + uiIco(icon) + '</span><div class="ct"><b>' + esc(title) + '</b><span>' + esc(sub) + '</span></div></div>';
}
function setupSettingsTab() {
  const view = $('#v-settings'); if (!view) return;
  const wrap = view.querySelector('.ms-wrap') || view;
  // تاب المفتاح بيتشال من الصف، وتاب الإعدادات بياخد اسمه الجديد
  const kt = $('#tabs button[data-v="key"]'); if (kt) kt.remove();
  const st = $('#tabs button[data-v="settings"]'); if (st) { const sp = st.querySelector('span'); if (sp) sp.textContent = 'الإعدادات'; }
  const kv = $('#v-key'); if (kv) kv.remove();   // المحتوى انتقل جوه الإعدادات
  wrap.style.display = 'flex'; wrap.style.flexDirection = 'column'; wrap.style.gap = '16px';
  if (!$('#setAcc')) {
    const a = el('div'); a.id = 'setAcc';
    a.innerHTML = '<div id="setAccHead"></div><div id="setAccBody"></div>';
    wrap.insertBefore(a, wrap.firstChild);
  }
  if (!$('#setKey')) {
    const k = el('div'); k.id = 'setKey';
    k.innerHTML = '<div id="setKeyHead"></div><div id="setKeyBody"></div>';
    const acc = $('#setAcc'); wrap.insertBefore(k, acc ? acc.nextSibling : wrap.firstChild);
  }
  const kb = $('#setKeyBody'); if (kb) { kb.style.display = 'flex'; kb.style.flexDirection = 'column'; kb.style.gap = '14px'; }
}
function renderSettingsTab() {
  const ah = $('#setAccHead'), ab = $('#setAccBody'), kh = $('#setKeyHead'), kb = $('#setKeyBody');
  if (!ah || !ab || !kh || !kb) return;
  const mail = DEMO ? 'وضع تجريبي (من غير حساب)' : (session && session.user ? session.user.email : 'مش داخل بحساب');
  ah.innerHTML = setHead('user', 'الحساب والمزامنة', DEMO ? 'من غير سيرفر' : 'بياناتك على حسابك وبتتزامن بين أجهزتك');
  ab.innerHTML = '<div class="card">'
    + '<div class="item"><span class="ic pink">' + uiIco('user') + '</span><div class="t"><b dir="ltr" style="text-align:right">' + esc(mail) + '</b><span>طلبة هندسة · ليفل زيرو</span></div>'
    + '<div class="end"><button class="btn" id="setOut" type="button">تسجيل الخروج</button></div></div>'
    + '<div class="krow"><span>محاضراتي</span><span class="end">' + S.lectures.length + '</span></div>'
    + '<div class="krow"><span>ملاحظاتي</span><span class="end">' + S.notes.length + '</span></div>'
    + '<div class="krow"><span>أسئلة محفوظة</span><span class="end">' + S.wrongs.length + '</span></div>'
    + '<div class="krow"><span>محادثات في السجل</span><span class="end">' + S.sessions.length + '</span></div>'
    + (DEMO ? '' : lecSyncLine())
    + '<div class="muted" style="font-size:11.6px;margin-top:9px;line-height:1.7">'
    + (DEMO ? 'من غير حساب: البيانات على الجهاز ده بس.' : 'المحاضرات والمهام والملاحظات والخطة بتتزامن مع حسابك، فأي جهاز تدخل منه بتلاقيها. مفتاح Gemini بيتحفظ على الجهاز بس.')
    + '</div></div>';
  const ob = $('#setOut');
  if (ob) { ob.onclick = async () => { if (sb) { await sb.auth.signOut(); } else toast('مفيش حساب في الوضع التجريبي'); }; if (DEMO) ob.hidden = true; }
  kh.innerHTML = setHead('key', 'المفتاح', 'بيتشغّل الشات والاختبار، ومحفوظ على جهازك');
  renderKey(kb);
}
function setupMobileHeader() {
  // الهيدر على الموبايل: نفس زراير اللاب كلها، بس على سطرين عشان يفضل مقروء
  const st = document.createElement('style');
  st.id = 'warda-mobile-head';
  st.textContent = '@media (max-width:767px){'
    + '.topbar-in{height:auto;flex-wrap:wrap;padding:7px 12px;row-gap:7px;column-gap:7px}'
    + '.topbar-in .grow{display:none}'
    + '.topbar-in .brand{order:1;flex:1 1 auto;min-width:0;margin-inline-end:2px}'
    + '.brand b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.tbtn#settingsBtn,.tbtn#historyBtn{display:inline-flex}'
    + '.tbtn#settingsBtn{order:2}.tbtn#themeBtn{order:3}.tbtn#historyBtn{order:4}'
    + '.tbtn#uploadBtn{order:5;flex:1 1 auto}.tbtn#keyBtn{order:6}'
    + '.tbtn#settingsBtn,.tbtn#historyBtn{padding:0 9px;font-size:11.6px}'
    + '}';
  document.head.appendChild(st);
}
function lecSyncLine() {
  const s = S.lecSrv || {};
  const when = s.at ? new Date(s.at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
  if (s.err) return '<div class="krow"><span>المحاضرات على السيرفر</span><span class="end" style="font-size:11.4px;font-weight:500;color:var(--muted)">محتاجة مراجعة</span></div>'
    + '<div class="warn" style="font-size:11px;margin-top:2px">آخر محاولة فشلت: ' + esc(s.err) + '</div>';
  let label;
  if (s.ok && typeof s.n === 'number') label = arNum(s.n) + ' ' + arPlural(s.n, ['محاضرة', 'محاضرتين', 'محاضرات', 'محاضرة']) + ' على حسابك · آخر مزامنة ' + when;
  else if (s.ok) label = 'آخر رفع نجح ' + when;
  else label = 'لسه ما اتزامنتش من الفتحة دي';
  return '<div class="krow"><span>المحاضرات على السيرفر</span><span class="end" style="font-size:11.4px;font-weight:500">' + esc(label) + '</span></div>';
}
function goSettings() {
  go('settings');
  const v = $('#v-settings'); if (v) v.scrollTop = 0;
}
function goKey() {
  go('settings');
  const k = $('#setKey');
  if (k && k.scrollIntoView) { try { k.scrollIntoView({ block: 'start' }); } catch (e) {} }
}

/* ---------- واجهة الشكل الجديد ---------- */
const UI_ICONS = {
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  doc: '<path d="M14 2.8H6.6a2 2 0 0 0-2 2v14.4a2 2 0 0 0 2 2h10.8a2 2 0 0 0 2-2V8z"/><path d="M14 2.8V8h5.4M15.6 12.6H8.4M15.6 16.4H8.4"/>',
  quiz: '<circle cx="12" cy="12" r="9.2"/><path d="M9.2 9.2a2.9 2.9 0 0 1 5.6.9c0 1.9-2.8 2.4-2.8 4"/><path d="M12 17.4h.01"/>',
  cal: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M8 2.6v3.6M16 2.6v3.6M3 10h18"/>',
  star: '<path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>',
  bars: '<path d="M3.6 20.4h16.8"/><path d="M7 20.4v-5.2M12 20.4V9.6M17 20.4v-8"/>',
  sliders: '<path d="M4 20.5v-6M4 10.5v-7M12 20.5v-8.5M12 8V3.5M20 20.5v-4.5M20 12V3.5"/><path d="M2 14.5h4M10 8h4M18 12h4"/>',
  key: '<circle cx="8" cy="15.5" r="3.6"/><path d="M10.6 12.9 20 3.5M17 6.5l2.4 2.4M14.2 9.3l2.4 2.4"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  moon: '<path d="M20.5 13.4A8.6 8.6 0 1 1 10.6 3.5a6.7 6.7 0 0 0 9.9 9.9z"/>',
  clock: '<circle cx="12" cy="12" r="9.2"/><path d="M12 7v5.4l3.6 2"/>',
  plus: '<path d="M12 5.2v13.6M5.2 12h13.6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6.5 9.2 17.3 4 12.1"/>',
  info: '<circle cx="12" cy="12" r="9.2"/><path d="M12 11v5.4M12 7.8h.01"/>',
  target: '<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="4.4"/><circle cx="12" cy="12" r=".8"/>',
  book: '<path d="M4.2 19.2A2.6 2.6 0 0 1 6.8 16.6H20"/><path d="M6.8 2.6H20v19H6.8A2.6 2.6 0 0 1 4.2 19V5.2a2.6 2.6 0 0 1 2.6-2.6z"/>',
  user: '<circle cx="12" cy="8.4" r="3.6"/><path d="M4.8 20.4a7.2 7.2 0 0 1 14.4 0"/>',
  cloud: '<path d="M17.6 18.4H7.4a4.4 4.4 0 0 1-.5-8.8 5.8 5.8 0 0 1 11.1 1.5 3.7 3.7 0 0 1-.4 7.3z"/><path d="M12 15.6V9.4M9.6 11.8 12 9.4l2.4 2.4"/>',
  trash: '<path d="M4.4 7.2h15.2M9.6 7.2V5a1.4 1.4 0 0 1 1.4-1.4h2a1.4 1.4 0 0 1 1.4 1.4v2.2M6.6 7.2l.9 11.6a1.6 1.6 0 0 0 1.6 1.5h5.8a1.6 1.6 0 0 0 1.6-1.5l.9-11.6"/>',
  ext: '<path d="M14 4.4h5.6V10M19.6 4.4 11 13"/><path d="M18.4 14v4.6a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 18.6V7.8A1.8 1.8 0 0 1 5.8 6H10"/>'
};
function uiIco(n, cls) { return '<svg class="' + (cls || 'ico') + '" viewBox="0 0 24 24" aria-hidden="true">' + (UI_ICONS[n] || '') + '</svg>'; }
function arPlural(n, forms) {
  if (n === 1) return forms[0];
  if (n === 2) return forms[1];
  if (n >= 3 && n <= 10) return forms[2];
  return forms[3];
}
function cardHead(icon, title, sub, end) {
  return '<div class="chead"><span class="chip-i">' + uiIco(icon) + '</span><div class="ct"><b>' + esc(title) + '</b><span>' + esc(sub || '') + '</span></div>' + (end ? '<div class="end">' + end + '</div>' : '') + '</div>';
}
function twoCol(mainEl, sideEl) {
  const g = el('div', 'grid'), a = el('div', 'col main'), b = el('aside', 'col side');
  [].concat(mainEl).forEach(x => { if (x) a.append(x); });
  [].concat(sideEl).forEach(x => { if (x) b.append(x); });
  g.append(a, b); return g;
}
const HEAD_ICON = { 'محوّل النسبة للتقدير': 'sliders', 'مستكشف المتطلبات السابقة': 'book', 'حاسبة GPA': 'bars', 'ملاحظاتي': 'doc', 'محاضراتي': 'doc', 'الحساب': 'user', 'مستواك': 'bars', 'الخطة': 'cal', 'تقدمك': 'check', 'البيانات': 'info', 'عن وردة': 'book', 'المظهر': 'gear', 'المفتاح': 'key' };
function upgradeHeads(root) {
  $$('.card > h3', root || document).forEach(h => {
    const t = h.textContent.trim();
    const key = Object.keys(HEAD_ICON).find(k => t.indexOf(k) === 0);
    if (!key) return;
    const w = document.createElement('div');
    w.innerHTML = cardHead(HEAD_ICON[key], t, '');
    h.replaceWith(w.firstChild);
  });
}

/* ---------- الشات: العمود الجانبي ---------- */
function renderChatCtx() {
  const box = $('#chatCtx'); if (!box) return; box.innerHTML = '';
  const l = S.active && lectureById(S.active);
  if (!l) return;
  box.innerHTML = '<span class="ctx">' + uiIco('book', 'ico sm') + '<span>' + esc(l.name) + '</span>' +
    '<button class="x" type="button" aria-label="شيل المحاضرة">' + uiIco('x', 'ico sm') + '</button></span>';
  const b = box.querySelector('button');
  if (b) b.onclick = () => { setActive(null); };
}
function renderChatSide() {
  const side = $('#chatSide'); if (!side) return; side.innerHTML = '';
  const today = el('div', 'card');
  today.innerHTML = cardHead('cal', 'خطة النهاردة', 'من خطة المذاكرة');
  let line = '';
  if (S.plan) { const r = buildPlan(S.plan); if (!r.error) { const row = r.rows.find(x => x.date === ymd(new Date())); line = row ? row.text : 'مفيش حاجة في الخطة النهاردة'; } }
  today.insertAdjacentHTML('beforeend', S.plan && line ? '<div class="note">' + esc(line) + '</div>' : '<div class="muted" style="font-size:12px">لسه مفيش خطة. اعمل خطة من تاريخ الامتحان.</div>');
  const b1 = el('button', 'btn full', 'افتح خطة المذاكرة'); b1.style.marginTop = '10px'; b1.onclick = () => go('plan');
  today.append(b1); side.append(today);
  const mis = el('div', 'card');
  mis.innerHTML = cardHead('star', 'أخطائي', 'أسئلة محفوظة من اختباراتك') +
    '<div class="statrow"><b>' + S.wrongs.length + '</b><span>' + arPlural(S.wrongs.length, ['سؤال محفوظ','سؤالين محفوظين','أسئلة محفوظة','سؤال محفوظ']) + '</span></div>';
  const b2 = el('button', 'btn full', 'راجع الأخطاء'); b2.style.marginTop = '12px'; b2.onclick = () => go('hard');
  mis.append(b2); side.append(mis);
}

/* ---------- محاضراتي ---------- */
function renderLec() {
  const box = $('#lecBox'); if (!box) return; box.innerHTML = '';
  const main = el('div', 'col main'), side = el('div', 'col side');
  const c = el('div', 'card');
  c.innerHTML = cardHead('doc', 'محاضراتي', S.lectures.length ? S.lectures.length + ' ' + arPlural(S.lectures.length, ['محاضرة محفوظة','محاضرتين محفوظتين','محاضرات محفوظة','محاضرة محفوظة']) + ' في حسابك' : 'لسه مفيش محاضرات');
  const list = el('div'); list.id = 'lecList'; c.append(list); main.append(c);
  const drop = el('div', 'card');
  drop.innerHTML = '<div class="drop"><div class="di">' + uiIco('cloud') + '</div><b>ارفع محاضرة</b><span>PDF أو صورة أو TXT — تقدر ترفع كذا ملف مع بعض، من غير حد يومي.</span></div>';
  const up = el('button', 'btn full', 'اختار ملف'); up.style.marginTop = '11px'; up.onclick = () => $('#fileIn').click();
  drop.append(up); main.append(drop);
  const info = el('div', 'card');
  info.innerHTML = cardHead('book', 'إيه اللي بيحصل بعد الرفع', 'وردة بتشتغل على الملف نفسه') +
    '<div class="krow"><span>بتتقري وتتلخص</span><span class="end">✓</span></div>' +
    '<div class="krow"><span>الشات بيجاوب منها</span><span class="end">✓</span></div>' +
    '<div class="krow"><span>اختبار من أسئلتها</span><span class="end">✓</span></div>' +
    '<div class="krow"><span>ملفات كتير مع بعض، من غير حد يومي</span><span class="end">✓</span></div>';
  side.append(info);
  const act = el('div', 'card');
  act.innerHTML = cardHead('check', 'المحاضرة النشطة', 'الشات بيرد من المحاضرة دي');
  const al = S.active && lectureById(S.active);
  act.insertAdjacentHTML('beforeend', al ? '<div class="note">' + esc(al.name) + '</div>' : '<div class="muted" style="font-size:12px">مفيش محاضرة نشطة. اختار واحدة من القائمة.</div>');
  if (al) { const b = el('button', 'btn full', 'شيلها من الشات'); b.style.marginTop = '10px'; b.onclick = () => { setActive(null); renderLec(); }; act.append(b); }
  side.append(act);
  box.append(twoCol(main, side));
  renderLectures();
}

/* ---------- أسئلة الصعبة ---------- */
function dueLabel(w) {
  const left = w.due - Date.now();
  if (left <= 0) return 'جاهزة النهاردة';
  const d = Math.ceil(left / DAY);
  return d === 1 ? 'بترجع بكرة' : 'بترجع بعد ' + d + ' يوم';
}
function renderHard() {
  const box = $('#hardBox'); if (!box) return; box.innerHTML = '';
  const due = S.wrongs.filter(w => w.due <= Date.now());
  const often = S.wrongs.filter(w => w.count > 1).length;
  const main = el('div', 'col main'), side = el('div', 'col side');
  const t = el('div', 'tiles t3');
  [['محفوظة', S.wrongs.length, ''], ['جاهزة للمراجعة', due.length, 'pink'], ['غلطت فيها أكتر من مرة', often, '']]
    .forEach(([lab, n, cls]) => { const d = el('div', 'tile ' + cls); d.innerHTML = '<b>' + n + '</b><span>' + lab + '</span>'; t.append(d); });
  main.append(t);
  const c = el('div', 'card');
  c.innerHTML = cardHead('star', 'أسئلة محفوظة', 'بترجعلك حسب جدول المراجعة');
  if (!S.wrongs.length) c.append(el('div', 'muted', 'لسه مفيش. أي سؤال هتغلط فيه بيتحفظ هنا وبيرجعلك بعد يومين.'));
  S.wrongs.slice(0, 8).forEach(w => {
    const d = el('div', 'item');
    d.innerHTML = '<div class="t"><div style="font-size:13.2px;font-weight:600;line-height:1.6">' + inline(String(w.q || '').slice(0, 120), []) + '</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">' +
      (w.lecture ? '<span class="tag">' + esc(w.lecture) + '</span>' : '') +
      '<span class="tag">' + (w.count > 1 ? 'غلطت ' + w.count + ' مرات' : 'مرة') + '</span></div></div>' +
      '<div class="end"><span class="tag">' + esc(dueLabel(w)) + '</span></div>';
    c.append(d);
  });
  if (S.wrongs.length) {
    const r = el('div', 'row-btns'); r.style.marginTop = '13px';
    const b1 = el('button', 'btn p', due.length ? 'راجع الجاهز دلوقتي (' + due.length + ')' : 'راجع كل الأسئلة الغلط');
    b1.onclick = () => startReview(due.length ? due : S.wrongs.slice());
    const b2 = el('button', 'btn', 'مسح كل الأسئلة');
    b2.onclick = () => { if (confirm('تمسح كل الأسئلة الغلط؟')) { S.wrongs.forEach(w => bury('wrongs', w.id)); S.wrongs = []; save('wrongs'); renderHard(); renderChatSide(); } };
    r.append(b1, b2); c.append(r);
  }
  main.append(c);
  const cf = el('div', 'card');
  cf.innerHTML = cardHead('quiz', 'الحاجات اللي مفهمتهاش', S.confused.length ? S.confused.length + ' رد محفوظ من الشات' : 'مفيش حاجة محفوظة');
  if (!S.confused.length) cf.append(el('div', 'muted', 'أي رد في الشات تدوس عليه «مفهمتش» بيتحفظ هنا.'));
  S.confused.slice(0, 4).forEach(x => {
    const d = el('div', 'item');
    d.innerHTML = '<span class="ic pink">' + uiIco('chat') + '</span><div class="t"><b>' + esc(String(x.text || '').slice(0, 70)) + '</b><span>من الشات · محفوظة</span></div>';
    cf.append(d);
  });
  if (S.confused.length) { const bq = el('button', 'btn full', 'اختبرني في اللي مفهمتوش'); bq.style.marginTop = '12px'; bq.onclick = () => startConfusedQuiz(); cf.append(bq); }
  side.append(cf);
  const how = el('div', 'card');
  how.innerHTML = cardHead('info', 'إزاي السؤال بيرجعلك', 'مراجعة متباعدة') +
    '<div class="note">أي سؤال تغلط فيه بيرجعلك بعد يومين، وبعدها ٥، ١٠، ٢٠ يوم. لو جاوبت صح ٤ مرات بيتشال من القائمة لوحده.</div>';
  side.append(how);
  box.append(twoCol(main, side));
}

/* ---------- مذاكرتي ومستواي ---------- */
function renderStats() {
  const box = $('#statsBox'); if (!box) return; box.innerHTML = '';
  const names = Object.keys(S.stats);
  let A = 0, C = 0; names.forEach(k => { A += S.stats[k].a || 0; C += S.stats[k].c || 0; });
  const pct = A ? Math.round(100 * C / A) : 0;
  const main = el('div', 'col main'), side = el('div', 'col side');
  const t = el('div', 'tiles t4');
  [['محاضرات مرفوعة', S.lectures.length, ''], ['أسئلة اتحلت', A, ''], ['نسبة الصح', A ? pct + '%' : '—', 'pink'], ['أسئلة محفوظة', S.wrongs.length, '']]
    .forEach(([lab, n, cls]) => { const d = el('div', 'tile ' + cls); d.innerHTML = '<b>' + n + '</b><span>' + lab + '</span>'; t.append(d); });
  main.append(t);
  const c = el('div', 'card');
  c.innerHTML = cardHead('bars', 'مستواك في كل محاضرة', 'نسبة الإجابات الصح');
  if (!names.length) c.append(el('div', 'muted', 'بعد أول أسئلة هتشوف نسبة الصح لكل محاضرة.'));
  names.forEach(n => {
    const st = S.stats[n], p = Math.round(100 * st.c / st.a);
    const d = el('div'); d.style.marginTop = '12px';
    d.innerHTML = '<div style="display:flex;justify-content:space-between;font-size:12.6px"><span>' + esc(n) + '</span><b style="font-weight:600;direction:ltr">' + p + '% (' + st.c + '/' + st.a + ')</b></div><div class="bar"><i style="width:' + p + '%"></i></div>';
    c.append(d);
  });
  main.append(c);
  side.append(weakCard());
  const pc = el('div', 'card');
  pc.innerHTML = cardHead('check', 'تقدم الخطة', S.plan && S.plan.name ? esc(S.plan.name) : 'خطة المذاكرة');
  let doneN = 0, totalN = 0;
  if (S.plan) { const r = buildPlan(S.plan); if (!r.error) { totalN = r.rows.length; doneN = Object.keys(S.plan.done || {}).length; } }
  pc.insertAdjacentHTML('beforeend', totalN
    ? '<div class="statrow"><b>' + doneN + '</b><span>من ' + totalN + ' يوم</span></div><div class="bar"><i style="width:' + Math.round(100 * doneN / totalN) + '%"></i></div>'
    : '<div class="muted" style="font-size:12px">لسه مفيش خطة معمولة.</div>');
  const pb = el('button', 'btn full', 'افتح خطة المذاكرة'); pb.style.marginTop = '11px'; pb.onclick = () => go('plan');
  pc.append(pb); side.append(pc);
  box.append(twoCol(main, side));
}

/* ---------- إعدادات المذاكرة (تاب) ---------- */
const STYLE_NAMES = { fun: 'ودود ومرح 😄', calm: 'ودود وهادئ 😌', formal: 'رسمي وأكاديمي 🎓' };
function syncStudyPanel() {
  const root = $('#v-settings'); if (!root) return;
  $$('.ms-opt', root).forEach(b => { const on = b.dataset.style === S.style; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
  const sp = $('#msSpiritual', root), dk = $('#msDark', root), ar = $('#msAutoRead', root);
  if (sp) { sp.classList.toggle('on', !!S.spiritual); sp.setAttribute('aria-checked', S.spiritual ? 'true' : 'false'); }
  if (ar) { ar.classList.toggle('on', !!S.autoRead); ar.setAttribute('aria-checked', S.autoRead ? 'true' : 'false'); }
  if (dk) { dk.classList.toggle('on', S.theme === 'dark'); dk.setAttribute('aria-checked', S.theme === 'dark' ? 'true' : 'false'); }
}
function bindStudyPanel() {
  const root = $('#v-settings'); if (!root) return;
  $$('.ms-opt', root).forEach(b => { b.onclick = () => { S.style = b.dataset.style; save('style'); syncStudyPanel(); }; });
  const sp = $('#msSpiritual', root); if (sp) sp.onclick = () => { S.spiritual = S.spiritual ? 0 : 1; save('spiritual'); syncStudyPanel(); };
  const dk = $('#msDark', root); if (dk) dk.onclick = () => { S.theme = S.theme === 'dark' ? 'mix' : 'dark'; save('theme'); applyTheme(); syncStudyPanel(); };
  const ar = $('#msAutoRead', root); if (ar) ar.onclick = () => {
    S.autoRead = S.autoRead ? 0 : 1; save('autoRead'); syncStudyPanel();
    if (!S.autoRead) { ttsStop(); return; }
    if (!ttsOk()) { toast('المتصفح ده مش بيدعم القراءة بالصوت'); return; }
    if (!ttsVoice()) { toast('مفيش صوت عربي على الجهاز — نزّل صوت عربي من إعدادات الجهاز'); return; }
    toast('القراءة التلقائية اتشغلت');
  };
  const kb = $('#msKey', root); if (kb) kb.onclick = () => goKey();
  const sv = $('#msSave', root); if (sv) sv.onclick = () => { save('style', 'spiritual', 'theme', 'autoRead'); go('chat'); toast('اتحفظ ✓'); };
  const ap = $('#msApp', root); if (ap) ap.onclick = () => openAppSettings();
}

/* ---------- إعدادات التطبيق (من زرار الترس فوق) ---------- */
function openAppSettings() {
  const o = $('#asOv'); if (!o) return;
  renderSettings(); o.hidden = false;
  const box = $('#as', o); if (box) box.focus({ preventScroll: true });
}
function closeAppSettings() { const o = $('#asOv'); if (o) o.hidden = true; }
function bindAppSettings() {
  const o = $('#asOv'); if (!o) return;
  const x = $('#asX', o); if (x) x.onclick = closeAppSettings;
  o.onclick = e => { if (e.target === o) closeAppSettings(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !o.hidden) closeAppSettings(); });
}
function renderSettings() {
  const box = $('#asBox'); if (!box) return; box.innerHTML = '';
  const th = el('div', 'card');
  th.innerHTML = cardHead('gear', 'المظهر', S.theme === 'dark' ? 'الوضع الحالي: ليلي' : 'الوضع الحالي: فاتح') +
    '<div class="item"><span class="ic pink">' + uiIco('moon') + '</span><div class="t"><b>الوضع الليلي</b><span>مريح للعين بالليل</span></div>' +
    '<div class="end"><button class="sw' + (S.theme === 'dark' ? ' on' : '') + '" type="button" aria-label="الوضع الليلي"><i></i></button></div></div>';
  th.querySelector('.sw').onclick = () => { S.theme = S.theme === 'dark' ? 'mix' : 'dark'; save('theme'); applyTheme(); renderSettings(); syncStudyPanel(); };
  box.append(th);
  const ac = el('div', 'card');
  const mail = DEMO ? 'وضع تجريبي (من غير حساب)' : (session && session.user ? session.user.email : 'مش داخل بحساب');
  ac.innerHTML = cardHead('user', 'الحساب', DEMO ? 'من غير سيرفر' : 'حسابك متصل') +
    '<div class="item"><span class="ic pink">' + uiIco('user') + '</span><div class="t"><b dir="ltr" style="text-align:right">' + esc(mail) + '</b><span>طلبة هندسة · ليفل زيرو</span></div>' +
    '<div class="end"><button class="btn" id="outBtn">تسجيل الخروج</button></div></div>';
  const ob = ac.querySelector('#outBtn');
  ob.onclick = async () => { if (sb) { await sb.auth.signOut(); } else toast('مفيش حساب في الوضع التجريبي'); };
  if (DEMO) ob.hidden = true;
  box.append(ac);
  const kc = el('div', 'card');
  const hasKey = !!LS.get('key', '');
  kc.innerHTML = cardHead('key', 'المفتاح', 'بيتشغّل الشات والاختبار') +
    '<div class="item"><span class="ic">' + uiIco('key') + '</span><div class="t"><b>' + (hasKey ? 'المفتاح محفوظ على جهازك ✓' : 'لسه مفيش مفتاح') + '</b><span>Gemini · مجاني</span></div>' +
    '<div class="end"><button class="btn" id="keyGo">' + (hasKey ? 'تغيير المفتاح' : 'ضيف مفتاح') + '</button></div></div>';
  kc.querySelector('#keyGo').onclick = () => { closeAppSettings(); goKey(); };
  box.append(kc);
  const data = el('div', 'card');
  data.innerHTML = cardHead('info', 'بياناتك', DEMO ? 'محفوظة على جهازك' : 'على حسابك · بتتزامن بين الأجهزة') +
    '<div class="krow"><span>محاضراتي</span><span class="end">' + S.lectures.length + '</span></div>' +
    '<div class="krow"><span>ملاحظاتي</span><span class="end">' + S.notes.length + '</span></div>' +
    '<div class="krow"><span>أسئلة محفوظة</span><span class="end">' + S.wrongs.length + '</span></div>' +
    '<div class="krow"><span>محادثات في السجل</span><span class="end">' + S.sessions.length + '</span></div>'
    + '<div class="muted" style="font-size:11.6px;margin-top:9px;line-height:1.7">'
    + (DEMO ? 'من غير حساب: البيانات على الجهاز ده بس.' : 'المحاضرات والمهام والملاحظات والخطة بتتزامن مع حسابك، فأي جهاز تدخل منه بتلاقيها. مفتاح Gemini بيتحفظ على الجهاز بس.')
    + '</div>';
  box.append(data);
  const about = el('div', 'card');
  about.innerHTML = cardHead('book', 'عن وردة', 'جامعة حورس') +
    '<div class="note">وردة مساعد مذاكرة لطلبة كلية الهندسة: بترد من لائحة حورس، وبتشتغل على محاضراتك، وبتختبرك قبل الامتحان.</div>';
  box.append(about);
}

/* ---------- خطة: العمود الجانبي ---------- */
function renderPlanSide() {
  const prog = $('#planProg'); if (!prog) return; prog.innerHTML = '';
  const c = el('div', 'card');
  c.innerHTML = cardHead('check', 'تقدمك', 'أيام خلصتها');
  let doneN = 0, totalN = 0, dleft = 0, todayLine = '';
  if (S.plan) {
    const r = buildPlan(S.plan);
    if (!r.error) {
      totalN = r.rows.length; doneN = Object.keys(S.plan.done || {}).length;
      const ex = parseDate(r.exam); if (ex) dleft = Math.max(0, Math.ceil((ex - new Date()) / DAY));
      const row = r.rows.find(x => x.date === ymd(new Date()));
      todayLine = row ? row.text : 'مفيش حاجة في الخطة النهاردة';
    }
  }
  c.insertAdjacentHTML('beforeend', totalN
    ? '<div class="statrow"><b>' + arNum(doneN) + '</b><span>من ' + arNum(totalN) + ' يوم</span></div><div class="bar"><i style="width:' + Math.round(100 * doneN / totalN) + '%"></i></div>' +
      '<div class="muted" style="font-size:11.4px;margin-top:8px">فاضل ' + arCount(dleft, ['يوم','يومين','أيام','يوم']) + ' على الامتحان</div>' +
      '<div class="note" style="margin-top:10px">النهاردة: ' + esc(todayLine) + '</div>'
    : '<div class="muted" style="font-size:12px">اعمل الخطة الأول وهتشوف تقدمك هنا.</div>');
  prog.append(c);
}

/* ---------- التنقل والثيم ---------- */
/* ---------- الرئيسية: لوحة اليوم ---------- */
const arN = n => Number(n || 0).toLocaleString('ar-EG', { maximumFractionDigits: 0 });
function arCount(n, forms) { return n === 2 ? forms[1] : arN(n) + ' ' + arPlural(n, forms); }
function dayGap(from, to) { return Math.round((to - from) / 86400000); }
function homeStats() {
  const plan = S.plan || {}, lecs = S.lectures || [];
  const totalLec = planSubjects(plan).reduce((a, x) => a + (+x.lectures || 0), 0) || +plan.lectures || 0, doneLec = lecs.length;
  const cover = totalLec ? Math.min(1, doneLec / totalLec) : (doneLec ? 1 : 0);
  let right = 0, all = 0;
  Object.keys(S.stats || {}).forEach(k => { const st = S.stats[k] || {}; right += +st.c || 0; all += +st.a || 0; });
  const acc = all ? right / all : null;
  const days = Object.keys(plan.done || {});
  let stick = 0;
  if (days.length) {
    const first = Math.min.apply(null, days.map(d => +new Date(d + 'T00:00:00')));
    const span = Math.max(1, dayGap(first, Date.now()) + 1);
    stick = Math.min(1, days.length / span);
  }
  const ready = all ? Math.round(cover * 40 + acc * 40 + stick * 20) : null;
  let left = null;
  if (plan.exam) { const g = dayGap(Date.now(), +new Date(plan.exam + 'T00:00:00')); if (g >= 0) left = g; }
  return { plan, lecs, totalLec, doneLec, cover, acc, all, right, stick, ready, left };
}
function homeWeak() {
  const st = S.stats || {}; let best = null;
  Object.keys(st).forEach(k => {
    const s = st[k] || {}, a = +s.a || 0, c = +s.c || 0;
    if (a >= 3) { const p = c / a; if (!best || p < best.p) best = { name: k, p: p, a: a, c: c }; }
  });
  if (best) { best.wrong = (S.wrongs || []).filter(x => x.lecture === best.name).length; return best; }
  if ((S.wrongs || []).length) { const w = S.wrongs[0]; return { name: w.lecture || 'أسئلة غلط', p: null, a: 0, c: 0, wrong: S.wrongs.length }; }
  return null;
}
function homeTask() {
  const d = homeStats();
  const lec = lectureById(S.active) || d.lecs[0] || null;
  const name = lec ? lec.name : '';
  const pool = name ? (S.wrongs || []).filter(w => w.lecture === name) : (S.wrongs || []);
  return { lec, name, pool, weakCount: Math.min(20, pool.length) };
}
function renderHome() {
  const box = $('#homeBox'); if (!box) return; box.innerHTML = '';
  const d = homeStats(), t = homeTask(), w = homeWeak();
  const wrap = el('div', 'home-grid');

  const hero = el('div', 'card home-hero');
  hero.append(el('span', 'hbadge', 'مهمتك النهارده'));
  const h3 = el('h3'); h3.textContent = t.name || (d.plan.name || 'ابدأ بمحاضرة'); hero.append(h3);
  const sub = el('p');
  if (t.name && t.weakCount) sub.textContent = arCount(t.weakCount, ['سؤال من نقاط ضعفك', 'سؤالين من نقاط ضعفك', 'أسئلة من نقاط ضعفك', 'سؤال من نقاط ضعفك']) + ' في المحاضرة دي';
  else if (t.name) sub.textContent = 'اختبار سريع من المحاضرة، وبعدها نقطة ضعفك هتبان لوحدها';
  else sub.textContent = 'ارفع أول محاضرة عندك (PDF أو سلايدات)، ووردة هتجهزلك منها مذاكرة كاملة.';
  hero.append(sub);
  const row = el('div', 'hrow');
  const b1 = el('button', 'hbtn', t.name ? 'ابدأ المذاكرة' : 'ارفع محاضرة'); b1.type = 'button';
  b1.onclick = () => { if (!t.name) { go('chat'); const i = $('#chatIn'); if (i) i.focus(); return; } go('quiz'); if (t.weakCount) startReview(t.pool.slice(0, 20)); else startQuiz(t.lec.id, 8); };
  const b2 = el('button', 'hbtn ghost', 'كمل من الشات'); b2.type = 'button';
  b2.onclick = () => { go('chat'); const i = $('#chatIn'); if (i) i.focus(); };
  row.append(b1, b2); hero.append(row);
  if (d.left !== null) hero.append(el('div', 'hmeta', 'فاضل ' + arN(d.left) + ' يوم على الامتحان'));
  wrap.append(hero);

  const c2 = el('div', 'card home-ready');
  c2.innerHTML = cardHead('bars', 'جاهزيتك للامتحان', d.plan.name || 'من محاضراتك واختباراتك');
  if (d.ready === null) {
    c2.insertAdjacentHTML('beforeend', '<div class="hsoon">لسه بدري، اتعمل أول اختبار وأجيبلك رقم</div><div class="muted" style="margin-top:6px;line-height:1.8">الرقم بيطلع من تغطية المنهج ودقة إجاباتك والتزامك بالخطة.</div>');
  } else {
    const big = el('div', 'hbig', arN(d.ready) + '٪');
    const bar = el('div', 'hbar'); bar.innerHTML = '<i style="width:' + d.ready + '%"></i>';
    const line = el('div', 'hform');
    line.textContent = '٤٠٪ تغطية المنهج (' + arN(Math.round(d.cover * 100)) + '٪) + ٤٠٪ دقة الاختبارات (' + arN(Math.round(d.acc * 100)) + '٪) + ٢٠٪ الالتزام بالخطة (' + arN(Math.round(d.stick * 100)) + '٪)';
    const how = el('button', 'hlnk', 'إزاي حسبناها؟'); how.type = 'button';
    const ex = el('div', 'hexp'); ex.hidden = true;
    ex.innerHTML = '<b>تغطية المنهج</b>: المحاضرات اللي رفعتها ÷ محاضرات الخطة (' + arN(d.doneLec) + ' من ' + arN(d.totalLec || d.doneLec) + ').<br><b>دقة الاختبارات</b>: إجاباتك الصح ÷ كل إجاباتك (' + arN(d.right) + ' من ' + arN(d.all) + ').<br><b>الالتزام بالخطة</b>: الأيام اللي عليها «خلصت» ÷ الأيام اللي عدت من أول يوم.';
    how.onclick = () => { ex.hidden = !ex.hidden; };
    c2.append(big, bar, line, how, ex);
  }
  wrap.append(c2);

  const c3 = el('div', 'card home-weak');
  c3.innerHTML = cardHead('target', 'نقطة ضعفك الحالية', w ? (w.p !== null ? arN(Math.round(w.p * 100)) + '٪ في ' + arN(w.a) + ' سؤال' : 'من الأسئلة اللي غلطت فيها') : 'لسه مفيش بيانات');
  if (w) {
    c3.append(el('div', 'hweak-n', esc(w.name)));
    const miss = w.a ? (w.a - w.c) : w.wrong;
    if (miss) c3.append(el('div', 'muted', 'غلطت في ' + arCount(miss, ['سؤال', 'سؤالين', 'أسئلة', 'سؤال']) + (w.a ? ' من ' + arN(w.a) : ' هنا')));
    const bw = el('button', 'hbtn soft', 'اختبر نقاط ضعفي'); bw.type = 'button';
    bw.onclick = () => { const list = (S.wrongs || []).slice(0, 20); go('quiz'); if (list.length) startReview(list); };
    c3.append(bw);
  } else {
    c3.append(el('div', 'muted', 'اتعمل اختبار واحد ووردة هتوريك أضعف نقطة عندك على طول.'));
    const bq = el('button', 'hbtn soft', 'ابدأ اختبار'); bq.type = 'button';
    bq.onclick = () => { go('quiz'); };
    c3.append(bq);
  }
  wrap.append(c3);
  wrap.append(pomoCard());
  box.append(wrap);
}
function go(v, anchor) {
  $$('.view').forEach(x => x.hidden = x.id !== 'v-' + v); $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (v) LS.set('tab', v);
  if (v === 'home') renderHome();
  if (v === 'chat') { const w = $('#upStatus'); if (w && w.className === 'ok') upHide(); }
  if (v === 'chat') { renderChatSide(); scrollDown(); }
  if (v === 'lec') renderLec();
  if (v === 'quiz' && !quiz) renderQuizHome();
  if (v === 'plan') renderPlan();
  if (v === 'tasks') renderTasks();
  if (v === 'hard') renderHard();
  if (v === 'stats') renderStats();
  if (v === 'tools') renderTools();
  if (v === 'key') renderKey();
  if (v === 'settings') { syncStudyPanel(); renderSettingsTab(); }
  if (anchor) { const t = $('#t-' + anchor); if (t) setTimeout(() => t.scrollIntoView({ block: 'start' }), 30); }
}
function applyTheme() { document.body.classList.toggle('dark', S.theme === 'dark'); const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = '#2b1f4d'; }
function renderAll() { renderChat(); renderPending(); renderTodayPlan(); renderChatSide(); renderQuizHome(); const on = $('#tabs button.on'); if (on) go(on.dataset.v); }

/* ---------- تاب المهام ---------- */
const TASK_CATS = [
  { k: 'personal', n: 'شخصي', c: '#D9407F' },
  { k: 'work', n: 'عمل', c: '#7B4FD6' },
  { k: 'wish', n: 'رغبات', c: '#0F9D6B' }
];
const TK_WD = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];
const TK_MON = ['ينا', 'فبر', 'مار', 'أبر', 'ماي', 'يون', 'يول', 'أغس', 'سبت', 'أكت', 'نوف', 'ديس'];
let tkSub = 'list', tkFilter = 'all', tkDate = ymd(new Date()), tkMonth = null, tkCache = null;

function catOf(k) { const f = TASK_CATS.filter(c => c.k === k)[0]; return f || TASK_CATS[0]; }
function tkKey(it) { return it.id + '|' + it.text; }
function tkBust() { tkCache = null; }
function planMap() {
  if (tkCache) return tkCache;
  const out = {};
  if (S.plan) {
    const r = buildPlan(S.plan);
    if (!r.error) (r.days || []).forEach(d => { if (!d.rest) out[d.date] = d.items || []; });
  }
  tkCache = out; return out;
}
function planDone(date, key) {
  const p = S.plan || {};
  if ((p.done || {})[date]) return true;
  return !!(((p.tdone || {})[date] || {})[key]);
}
function setPlanTask(date, key, val) {
  const p = S.plan; if (!p) return;
  p.done = p.done || {}; p.tdone = p.tdone || {};
  const items = planMap()[date] || [];
  const cur = {};
  items.forEach(it => { const k = tkKey(it); if (planDone(date, k)) cur[k] = 1; });
  if (val) cur[key] = 1; else delete cur[key];
  if (Object.keys(cur).length) p.tdone[date] = cur; else delete p.tdone[date];
  if (items.length && items.every(it => cur[tkKey(it)])) p.done[date] = 1; else delete p.done[date];
  tkBust(); save('plan');
}
function ownOn(date) { return (S.tasks || []).filter(t => t.date === date); }
function dayList(date) {
  const out = [];
  (planMap()[date] || []).forEach(it => {
    const k = tkKey(it);
    out.push({ kind: 'plan', key: k, name: it.name, text: it.text, color: it.color, hours: it.hours, cat: 'plan', done: planDone(date, k) });
  });
  ownOn(date).forEach(t => out.push({ kind: 'own', key: t.id, id: t.id, text: t.text, cat: t.cat || 'personal', done: !!t.done }));
  return out;
}
function dayStats(date) {
  const l = dayList(date), done = l.filter(x => x.done).length;
  return { total: l.length, done: done, pct: l.length ? Math.round(100 * done / l.length) : 0 };
}
function tkStreaks() {
  const today = ymd(new Date());
  let start = null;
  Object.keys(planMap()).forEach(k => { if (!start || k < start) start = k; });
  (S.tasks || []).forEach(t => { if (t.date && (!start || t.date < start)) start = t.date; });
  if (!start) return { cur: 0, best: 0 };
  const d0 = parseDate(start) || new Date();
  let run = 0, best = 0;
  for (let d = new Date(d0); ymd(d) <= today; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    const k = ymd(d), s = dayStats(k);
    if (!s.total) continue;
    if (s.done) { run++; if (run > best) best = run; }
    else if (k !== today) run = 0;
  }
  return { cur: run, best: Math.max(best, run) };
}
function tkAdd(text, cat, date) {
  text = (text || '').trim(); if (!text) return false;
  S.tasks = S.tasks || [];
  S.tasks.push({ id: uid(), text: text.slice(0, 160), cat: cat || 'personal', date: date || ymd(new Date()), done: 0, doneAt: 0, created: Date.now() });
  save('tasks'); return true;
}
function tkDel(id) { S.tasks = (S.tasks || []).filter(t => t.id !== id); bury('tasks', id); save('tasks'); }
function tkToggle(t, date) {
  if (t.kind === 'plan') { setPlanTask(date, t.key, !t.done); return; }
  const x = (S.tasks || []).filter(y => y.id === t.id)[0]; if (!x) return;
  x.done = x.done ? 0 : 1; x.doneAt = x.done ? Date.now() : 0; save('tasks');
}
function tkSeg() {
  const w = el('div', 'tk-seg');
  [['list', 'مهام'], ['cal', 'تقويم'], ['me', 'حسابي']].forEach(p => {
    const b = el('button', p[0] === tkSub ? 'on' : '', p[1]);
    b.type = 'button';
    b.onclick = () => { tkSub = p[0]; renderTasks(); };
    w.append(b);
  });
  return w;
}
function tkWeek() {
  const t = new Date(), today = ymd(t);
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 1) % 7));
  const w = el('div', 'tk-week');
  for (let i = 0; i < 7; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const k = ymd(d), s = dayStats(k);
    const cell = el('div', (s.total && s.done === s.total ? 'on' : '') + (k === today ? ' today' : '') + (k === tkDate ? ' sel' : ''));
    cell.innerHTML = '<b>' + TK_WD[i] + '</b><span>' + arNum(d.getDate()) + '</span>';
    cell.onclick = () => { tkDate = k; renderTasks(); };
    w.append(cell);
  }
  return w;
}
function tkStatsCard() {
  const s = dayStats(tkDate), st = tkStreaks(), today = ymd(new Date());
  const c = el('div', 'card');
  c.innerHTML = cardHead('check', 'التزامك', st.cur ? arCount(st.cur, ['يوم', 'يومين', 'أيام', 'يوم']) + ' ورا بعض' : 'لسه محتاج تبدأ سلسلة')
    + '<div class="tk-stats">'
    + '<div class="tk-stat"><b>' + arNum(s.done) + ' من ' + arNum(s.total) + '</b><span>' + (tkDate === today ? 'مهام النهارده' : 'مهام اليوم ده') + '</span></div>'
    + '<div class="tk-stat"><b>' + arNum(s.pct) + '٪</b><span>نسبة الإنجاز</span></div>'
    + '<div class="tk-stat"><b>' + arNum(st.best) + '</b><span>أطول سلسلة</span></div>'
    + '</div>';
  return c;
}
function tkRow(t, date) {
  const r = el('div', 'tk-task' + (t.done ? ' done' : ''));
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.checked = !!t.done;
  cb.setAttribute('aria-label', t.done ? 'شيل علامة الخلاص' : 'علّم إنها خلصت');
  cb.onchange = () => { tkToggle(t, date); renderTasks(); };
  r.append(cb);
  if (t.kind === 'plan') { const d = el('span', 'tk-dot'); d.style.background = t.color || 'var(--pink)'; r.append(d); }
  const tt = el('div', 'tt');
  tt.innerHTML = t.kind === 'plan'
    ? '<b>' + esc(t.name) + '</b> <span class="muted">' + esc(t.text) + '</span>'
    : esc(t.text);
  r.append(tt);
  if (t.kind === 'plan') r.append(el('span', 'tag', arNum(t.hours) + ' س'));
  else {
    r.append(el('span', 'tag', catOf(t.cat).n));
    const x = el('button', 'tk-x', '×');
    x.type = 'button'; x.setAttribute('aria-label', 'امسح المهمة');
    x.onclick = () => { tkDel(t.id); renderTasks(); };
    r.append(x);
  }
  return r;
}
function tkAddRow() {
  const w = el('div', 'tk-add');
  const inp = document.createElement('input');
  inp.type = 'text'; inp.maxLength = 160; inp.placeholder = 'اكتب مهمة جديدة…';
  inp.setAttribute('aria-label', 'مهمة جديدة');
  const sel = document.createElement('select');
  sel.className = 'tk-cat'; sel.setAttribute('aria-label', 'نوع المهمة');
  TASK_CATS.forEach(c => { const o = document.createElement('option'); o.value = c.k; o.textContent = c.n; sel.append(o); });
  const b = el('button', 'tk-plus', '+');
  b.type = 'button'; b.setAttribute('aria-label', 'ضيف المهمة');
  const submit = () => {
    if (!tkAdd(inp.value, sel.value, tkDate)) { toast('اكتب اسم المهمة الأول.'); inp.focus(); return; }
    renderTasks();
  };
  b.onclick = submit;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  w.append(inp, sel, b);
  return w;
}
function tkEmpty() {
  const d = el('div', 'tk-empt');
  d.innerHTML = '<div class="eic">' + uiIco('check') + '</div><b>مفيش مهام النهارده</b>'
    + '<p class="muted">ضيف مهمة بنفسك، أو اعمل خطة مذاكرة ووردة تجهزلك مهام كل يوم لوحدها.</p>';
  const b1 = el('button', 'btn p full', 'ضيف مهمة'); b1.type = 'button';
  b1.onclick = () => { const i = $('.tk-add input'); if (i) i.focus(); };
  const b2 = el('button', 'btn sec full', 'افتح خطة المذاكرة'); b2.type = 'button'; b2.style.marginTop = '8px';
  b2.onclick = () => go('plan');
  d.append(b1, b2);
  return d;
}
function tkListCard() {
  const all = dayList(tkDate), c = el('div', 'card');
  const counts = { all: all.length, plan: all.filter(x => x.kind === 'plan').length };
  TASK_CATS.forEach(cc => { counts[cc.k] = all.filter(x => x.kind === 'own' && x.cat === cc.k).length; });
  const fl = el('div', 'tk-filters');
  [['all', 'الكل'], ['plan', 'من الخطة']].concat(TASK_CATS.map(cc => [cc.k, cc.n])).forEach(p => {
    const b = el('button', 'chip' + (tkFilter === p[0] ? ' p' : ''), p[1] + ' ' + arNum(counts[p[0]] || 0));
    b.type = 'button';
    b.onclick = () => { tkFilter = p[0]; renderTasks(); };
    fl.append(b);
  });
  c.append(fl);
  const list = tkFilter === 'all' ? all : all.filter(x => tkFilter === 'plan' ? x.kind === 'plan' : (x.kind === 'own' && x.cat === tkFilter));
  const planRows = list.filter(x => x.kind === 'plan'), ownRows = list.filter(x => x.kind === 'own');
  const body = el('div');
  if (!list.length) body.append(tkEmpty());
  else {
    if (planRows.length) {
      body.append(el('div', 'tk-lbl', uiIco('cal', 'ico sm') + ' من خطة المذاكرة'));
      planRows.forEach(t => body.append(tkRow(t, tkDate)));
    }
    if (ownRows.length) {
      body.append(el('div', 'tk-lbl', 'مهامك'));
      ownRows.forEach(t => body.append(tkRow(t, tkDate)));
    }
  }
  c.append(body, tkAddRow());
  return c;
}
function tkCalView() {
  const base = tkMonth ? parseDate(tkMonth) : new Date();
  const y = base.getFullYear(), m = base.getMonth();
  const first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate();
  const off = (first.getDay() + 1) % 7, today = ymd(new Date());
  let doneDays = 0, planDays = 0, cells = '';
  TK_WD.forEach((d, i) => { cells += '<div class="hd" style="grid-column:' + (i + 1) + '">' + d + '</div>'; });
  for (let d = 1; d <= days; d++) {
    const k = ymd(new Date(y, m, d)), s = dayStats(k);
    if (s.total) { planDays++; if (s.done === s.total) doneDays++; }
    const col = ((off + d - 1) % 7) + 1;
    const cls = 'tk-day' + (s.total && s.done === s.total ? ' done' : s.total ? ' plan' : '') + (k === today ? ' today' : '');
    cells += '<div class="' + cls + '" style="grid-column:' + col + '" data-d="' + k + '">' + arNum(d) + (s.total && s.done < s.total ? '<i></i>' : '') + '</div>';
  }
  const c = el('div', 'card');
  c.innerHTML = '<div class="tk-calhead"><div><b>' + esc(first.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' })) + '</b>'
    + '<div class="muted" style="font-size:11px">' + arNum(planDays) + ' يوم فيه مهام · ' + arNum(doneDays) + ' أيام كاملة</div></div>'
    + '<div class="tk-nav"><button type="button" data-m="-1" aria-label="الشهر اللي فات">›</button><button type="button" data-m="1" aria-label="الشهر الجاي">‹</button></div></div>'
    + '<div class="tk-cal">' + cells + '</div>'
    + '<div class="tk-mini"><span><i style="background:var(--pink)"></i> يوم خلّصته كله</span>'
    + '<span><i style="background:var(--pink-50);border:1px solid var(--pink-line)"></i> فيه مهام من الخطة</span></div>';
  $$('.tk-nav button', c).forEach(b => { b.onclick = () => { tkMonth = ymd(new Date(y, m + (+b.dataset.m), 1)); renderTasks(); }; });
  $$('.tk-day[data-d]', c).forEach(b => { b.onclick = () => { tkDate = b.dataset.d; tkSub = 'list'; renderTasks(); }; });
  return c;
}
function tkMeView() {
  const wide = window.innerWidth >= 1280, W = wide ? 53 : 27;
  const st = tkStreaks(), today = ymd(new Date());
  let doneAll = 0, leftAll = 0;
  Object.keys(planMap()).forEach(k => { const s = dayStats(k); doneAll += s.done; if (k >= today) leftAll += (s.total - s.done); });
  (S.tasks || []).forEach(t => { if (t.done && !planMap()[t.date]) doneAll++; });
  const nm = (session && session.user && session.user.user_metadata && session.user.user_metadata.full_name) || 'صاحبي';
  const prof = el('div', 'card');
  prof.innerHTML = '<div class="tk-prof"><div class="tk-av">' + esc(String(nm).trim().charAt(0) || 'و') + '</div><div><b>' + esc(nm) + '</b>'
    + '<span>جامعة حورس · هندسة · ليفل زيرو</span></div></div>'
    + '<div class="tk-stats" style="margin-top:14px">'
    + '<div class="tk-stat"><b>' + arNum(doneAll) + '</b><span>مهمة خلصتها</span></div>'
    + '<div class="tk-stat"><b>' + arNum(leftAll) + '</b><span>مهمة فاضلة</span></div>'
    + '<div class="tk-stat"><b>' + arNum(st.cur) + '</b><span>سلسلة حالية</span></div>'
    + '</div>';
  const now = new Date();
  let sat = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  while (sat.getDay() !== 6) sat = new Date(sat.getFullYear(), sat.getMonth(), sat.getDate() - 1);
  const start = new Date(sat.getFullYear(), sat.getMonth(), sat.getDate() - (W - 1) * 7);
  let cells = '', months = '', prevM = -1, prevCol = -9;
  for (let w = 0; w < W; w++) {
    const dd = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7);
    const mm = dd.getMonth();
    if (mm !== prevM) {
      prevM = mm;
      if ((w + 1) - prevCol >= 2) { prevCol = w + 1; months += '<span style="grid-column:' + (w + 1) + '">' + TK_MON[mm] + '</span>'; }
    }
    for (let r = 0; r < 7; r++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + r);
      if (d > now) { cells += '<i class="na"></i>'; continue; }
      const s = dayStats(ymd(d));
      const lv = !s.done ? 0 : s.done < 2 ? 1 : s.done < 4 ? 2 : s.done < 7 ? 3 : 4;
      cells += '<i class="' + (lv ? 'l' + lv : '') + '"></i>';
    }
  }
  const heat = el('div', 'card');
  heat.innerHTML = cardHead('bars', W >= 50 ? 'سنتك' : 'آخر ٦ شهور', 'كل مربع يوم · غامق أكتر يعني شغل أكتر')
    + '<div class="tk-heat2"><div class="hm">'
    + '<div class="hmonths" style="grid-template-columns:repeat(' + W + ',minmax(0,1fr))">' + months + '</div>'
    + '<div class="hg" style="grid-template-columns:repeat(' + W + ',minmax(0,1fr))">' + cells + '</div></div>'
    + '<div class="hl">' + TK_WD.map(d => '<span>' + d + '</span>').join('') + '</div></div>'
    + '<div class="tk-legend"><span>أقل</span><i style="background:var(--line-2)"></i><i style="background:#4A2C3C"></i>'
    + '<i style="background:#7E2B50"></i><i style="background:#B23467"></i><i style="background:#D9407F"></i><span>أكتر</span></div>';
  return [prof, heat];
}
function tkTomorrowCard() {
  const t = new Date(); const k = ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1));
  const list = dayList(k).filter(x => !x.done).slice(0, 5);
  const c = el('div', 'card');
  c.innerHTML = cardHead('cal', 'مهام بكرة', fmtDate(k));
  if (!list.length) c.insertAdjacentHTML('beforeend', '<div class="muted" style="font-size:12px">مفيش حاجة متسجلة لبكرة.</div>');
  list.forEach(x => {
    const r = el('div', 'tk-task');
    if (x.kind === 'plan') { const d = el('span', 'tk-dot'); d.style.background = x.color || 'var(--pink)'; r.append(d); }
    const tt = el('div', 'tt');
    tt.innerHTML = x.kind === 'plan' ? '<b>' + esc(x.name) + '</b> <span class="muted">' + esc(x.text) + '</span>' : esc(x.text);
    r.append(tt);
    if (x.kind === 'own') r.append(el('span', 'tag', catOf(x.cat).n));
    c.append(r);
  });
  return c;
}
function tkCatsCard() {
  const t = new Date(), days = [];
  for (let i = 6; i >= 0; i--) days.push(ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - i)));
  const rows = TASK_CATS.map(cc => ({ n: cc.n, c: cc.c, v: (S.tasks || []).filter(x => x.cat === cc.k && days.indexOf(x.date) >= 0).length }));
  const max = Math.max(1, Math.max.apply(null, rows.map(r => r.v)));
  const c = el('div', 'card');
  c.innerHTML = cardHead('bars', 'تصنيفاتك', 'مهام الأسبوع ده');
  rows.forEach(r => {
    const w = el('div'); w.style.marginTop = '10px';
    w.innerHTML = '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px"><span>' + r.n + '</span><span class="muted">' + arNum(r.v) + '</span></div>'
      + '<div class="bar" style="margin-top:0"><i style="width:' + Math.round(100 * r.v / max) + '%;background:' + r.c + '"></i></div>';
    c.append(w);
  });
  return c;
}
function renderTasks() {
  const box = $('#tasksBox'); if (!box) return;
  box.innerHTML = ''; tkBust();
  const main = [tkSeg()];
  if (tkSub === 'list') {
    const today = ymd(new Date());
    const head = el('div', 'card');
    head.innerHTML = cardHead('check', tkDate === today ? 'مهام النهارده' : 'مهام ' + fmtDate(tkDate),
      tkDate === today ? 'من خطتك واللي تضيفه بنفسك' : 'اضغط على يوم تاني من الشريط فوق');
    head.append(tkWeek());
    main.push(head, tkStatsCard(), tkListCard());
  } else if (tkSub === 'cal') main.push(tkCalView());
  else main.push.apply(main, tkMeView());
  const side = tkSub === 'me' ? [tkCatsCard()] : [tkTomorrowCard(), tkCatsCard()];
  box.append(twoCol(main, side));
}

/* ---------- الدخول (Supabase) ---------- */
let authMode = 'in';
function showAuth() { $('#app').hidden = true; $('#auth').hidden = false; setAuthMode(authMode); }
function setAuthMode(m) {
  authMode = m; $('#aName').hidden = m !== 'up'; $('#aEmail').hidden = m === 'reset'; $('#aEmail').required = m !== 'reset'; $('#aPass').placeholder = m === 'reset' ? 'كلمة السر الجديدة' : 'كلمة السر (8 حروف على الأقل)';
  $('#aGo').textContent = m === 'up' ? 'إنشاء حساب' : m === 'reset' ? 'حفظ كلمة السر' : 'دخول'; $('#aToggle').textContent = m === 'up' ? 'عندي حساب' : 'معنديش حساب'; $('#aToggle').hidden = m === 'reset'; $('#aForgot').hidden = m === 'reset';
}
function authMsg(t, ok) { const m = $('#aMsg'); m.textContent = t; m.className = 'msg' + (ok ? ' ok' : ''); }
let appShown = false;
function showApp() {
  $('#auth').hidden = true; $('#app').hidden = false; applyTheme();
  const nm = session && session.user && session.user.user_metadata && session.user.user_metadata.full_name;
  const h = $('#hello'); if (h) h.textContent = nm ? 'أهلاً يا ' + String(nm).trim().split(' ')[0] : 'أهلاً بيك في وردة';
  renderAll();
  if (!appShown) {   // أول فتحة بس: نرجّع آخر تاب كان واقف عليه، ولو مش موجود نروح للرئيسية
    appShown = true;
    const last = LS.get('tab', 'home');
    go($('#tabs button[data-v="' + last + '"]') ? last : 'home');
  }
}
function authErr(e) { const m = (e && e.message) || ''; if (/Invalid login/i.test(m)) return 'الإيميل أو كلمة السر غلط.'; if (/already registered/i.test(m)) return 'الإيميل ده مسجّل. جرّب تدخل.'; if (/Email not confirmed/i.test(m)) return 'أكّد الإيميل من الرسالة اللي وصلتك الأول.'; if (/rate limit|too many/i.test(m)) return 'محاولات كتير. استنى شوية.'; if (/password/i.test(m)) return 'كلمة السر ضعيفة. 8 حروف على الأقل.'; return 'حصل خطأ. جرّب تاني.'; }
function setupAuth() {
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  $('#aToggle').onclick = e => { e.preventDefault(); setAuthMode(authMode === 'up' ? 'in' : 'up'); authMsg(''); };
  $('#aForgot').onclick = async e => { e.preventDefault(); const em = $('#aEmail').value.trim(); if (!em) { authMsg('اكتب الإيميل الأول.'); return; } const { error } = await sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin }); authMsg(error ? authErr(error) : 'بعتنالك رابط لتغيير كلمة السر على الإيميل.', !error); };
  $('#authForm').onsubmit = async e => {
    e.preventDefault(); authMsg(''); const em = $('#aEmail').value.trim(), pw = $('#aPass').value; $('#aGo').disabled = true;
    try {
      if (authMode === 'reset') { const { error } = await sb.auth.updateUser({ password: pw }); if (error) throw error; authMsg('اتغيّرت كلمة السر ✓', true); setAuthMode('in'); if (session) showApp(); }
      else if (authMode === 'up') { const { data, error } = await sb.auth.signUp({ email: em, password: pw, options: { data: { full_name: $('#aName').value.trim() }, emailRedirectTo: location.origin } }); if (error) throw error; if (!data.session) authMsg('بعتنالك رسالة تأكيد على الإيميل. أكّده وارجع ادخل.', true); }
      else { const { error } = await sb.auth.signInWithPassword({ email: em, password: pw }); if (error) throw error; }
    } catch (er) { authMsg(authErr(er)); }
    $('#aGo').disabled = false;
  };
  sb.auth.onAuthStateChange((ev, s) => { session = s; if (ev === 'PASSWORD_RECOVERY') { $('#auth').hidden = false; $('#app').hidden = true; setAuthMode('reset'); return; }
    if (s && authMode !== 'reset') { if (!appShown || ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION') { showApp(); pullData(); } return; }
    if (!s) showAuth(); });
  sb.auth.getSession().then(({ data }) => { session = data.session; if (!session) showAuth(); });
}

/* ---------- تشغيل ---------- */
function init() {
  syncSession(); S.chat = []; S.curId = null; save('chat', 'curId'); // كل فتحة للتطبيق = محادثة جديدة، والقديمة محفوظة في السجل
  $('#daily').textContent = '«' + QUOTES[dayOfYear(new Date()) % QUOTES.length] + '»';
  renderQuick(); setupMic();
  $('#tabs').onclick = e => { const b = e.target.closest('button'); if (b) go(b.dataset.v); };
  const bind = (sel, fn) => { const n = $(sel); if (n) n.onclick = fn; };
  bindSyncWake();
  bind('#settingsBtn', goSettings);
  setupSettingsTab(); renderSettingsTab(); setupMobileHeader();
  bindStudyPanel(); bindAppSettings();
  bind('#keyBtn', goKey);
  bind('#historyBtn', () => showHistory());
  bind('#uploadBtn', () => $('#fileIn').click());
  bind('#startBtn', () => { go('chat'); $('#chatIn').focus(); });
  bind('#bannerX', () => { $('#banner').hidden = true; LS.set('bannerOff', 1); });
  if (LS.get('bannerOff', 0)) $('#banner').hidden = true;
  $('#themeBtn').onclick = () => { S.theme = S.theme === 'dark' ? 'mix' : 'dark'; save('theme'); applyTheme(); };
  const input = $('#chatIn'); const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight) + 'px'; };
  input.oninput = grow; input.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chatForm').requestSubmit(); } };
  $('#fileIn').onchange = e => { const fs = Array.from(e.target.files); e.target.value = ''; if (!fs.length) return; pendingFiles = pendingFiles.concat(fs).slice(0, 10); renderPending(); if (busy) { toast('استنى ثانية، لسه بنشتغل على اللي قبله'); return; } uploadAndExplain(''); };
  $('#chatForm').onsubmit = e => { e.preventDefault(); const q = input.value.trim(); if (busy) return; if (pendingFiles.length) { input.value = ''; grow(); uploadAndExplain(q); return; } if (!q) return; input.value = ''; grow(); askChat(q); };
  if (DEMO) { showApp(); const t = $('#todayPlan'); }
  else { if (!window.supabase) { document.body.textContent = 'مكتبة الدخول مش متحمّلة.'; return; } setupAuth(); }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  if (DEMO) console.info('وردة: وضع تجريبي. ضيف بيانات Supabase في config.js.');
}
window.__warda = { buildPlan, md, gradeOf, S, go, openAppSettings, closeAppSettings, speakClean, ttsVoice, mergeRemote, pullData, pushNow, ensureLecText, pullLectures, pomo }; // للاختبار
init();
})();
