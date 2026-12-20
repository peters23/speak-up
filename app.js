'use strict';
/* Speak Up: spaced-repetition trainer for spoken English phrases. */

const STORE_KEY = 'speakup.v1';
const MASTERED_DAYS = 21;
const MAX_REVIEWS = 30;

let DATA = null;          // {categories, phrases}
let BY_ID = {};
let S = null;             // persisted state
let session = null;       // current session
let currentTab = 'home';
let libFilter = { q: '', cat: 'all' };

/* ---------------- utils ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const dayStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dayStr();
const addDays = (n, from = new Date()) => { const d = new Date(from); d.setDate(d.getDate() + n); return dayStr(d); };
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = a => a[Math.floor(Math.random() * a.length)];
const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };

function plural(n, one, few, many) {
  if (n === 1) return one;
  const d = n % 10, t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}
function fmtInterval(days) {
  if (days <= 0) return '< 1 min';
  if (days < 14) return `${days} ${plural(days, 'dzień', 'dni', 'dni')}`;
  if (days < 60) return `${Math.round(days / 7)} tyg.`;
  return `${Math.round(days / 30)} mies.`;
}
function highlight(text, key) {
  const i = text.toLowerCase().indexOf(key.toLowerCase());
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + key.length)) + '</mark>' + esc(text.slice(i + key.length));
}

const ICON = {
  speak: '<svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  search: '<svg viewBox="0 0 24 24" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'
};

/* ---------------- storage ---------------- */
function load() {
  try { S = JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { S = null; }
  if (!S || typeof S !== 'object') S = {};
  S.cards = S.cards || {};
  S.log = S.log || {};          // date -> reviews done
  S.newLog = S.newLog || {};    // date -> new phrases introduced
  S.settings = Object.assign({ newPerDay: 6 }, S.settings || {});
}
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(S)); }

/* ---------------- SRS ---------------- */
function status(id) {
  const c = S.cards[id];
  if (!c) return 'new';
  return c.i >= MASTERED_DAYS ? 'mastered' : 'learning';
}
function nextState(c, grade) {
  c = Object.assign({ r: 0, i: 0, e: 2.5, l: 0 }, c);
  if (grade === 'again') { c.l++; c.r = 0; c.i = 0; c.e = Math.max(1.3, c.e - 0.2); }
  else if (grade === 'hard') { c.i = c.r === 0 ? 1 : Math.max(c.i + 1, Math.round(c.i * 1.2)); c.e = Math.max(1.3, c.e - 0.15); c.r++; }
  else if (grade === 'good') { c.i = c.r === 0 ? 2 : c.r === 1 ? 4 : Math.max(c.i + 1, Math.round(c.i * c.e)); c.r++; }
  else if (grade === 'easy') { c.i = c.r === 0 ? 4 : Math.max(c.i + 2, Math.round(c.i * c.e * 1.3)); c.e += 0.15; c.r++; }
  c.d = addDays(c.i);
  return c;
}
function dueIds() {
  const t = today();
  return DATA.phrases.filter(p => S.cards[p.id] && S.cards[p.id].d <= t).map(p => p.id);
}
function newLeftToday() {
  const left = S.settings.newPerDay - (S.newLog[today()] || 0);
  const unseen = DATA.phrases.filter(p => !S.cards[p.id]).length;
  return Math.max(0, Math.min(left, unseen));
}
function streak() {
  let n = 0, d = new Date();
  if (!S.log[dayStr(d)]) d.setDate(d.getDate() - 1);
  while (S.log[dayStr(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function counts() {
  let m = 0, l = 0, n = 0;
  for (const p of DATA.phrases) { const s = status(p.id); s === 'mastered' ? m++ : s === 'learning' ? l++ : n++; }
  return { m, l, n };
}

/* ---------------- speech (text to speech only) ---------------- */
let voice = null;
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  voice = vs.find(v => /en[-_]US/i.test(v.lang) && /Google|Natural|Neural/i.test(v.name)) || vs.find(v => /en[-_]US/i.test(v.lang)) || vs.find(v => /^en/i.test(v.lang)) || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function speak(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[…"]/g, ''));
  u.lang = 'en-US'; u.rate = 0.95; if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}

/* ---------------- navigation ---------------- */
function setTab(tab) {
  currentTab = tab;
  session = null;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tabbar').hidden = false;
  $('#app').classList.remove('session-mode');
  render();
  window.scrollTo({ top: 0 });
}
function render() {
  if (session) return renderSession();
  if (currentTab === 'home') renderHome();
  else if (currentTab === 'library') renderLibrary();
  else renderStats();
}

/* ---------------- HOME ---------------- */
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Dobranoc' : h < 12 ? 'Dzień dobry' : h < 18 ? 'Cześć' : 'Dobry wieczór';
}
function renderHome() {
  const due = dueIds().length;
  const nw = newLeftToday();
  const doneToday = S.log[today()] || 0;
  const total = doneToday + due + nw;
  const pct = total ? doneToday / total : 1;
  const C = 2 * Math.PI * 50;
  const c = counts();
  const st = streak();
  const seen = DATA.phrases.filter(p => S.cards[p.id]);
  const podPool = seen.length ? seen : DATA.phrases;
  const pod = podPool[(new Date().getDate() * 7) % podPool.length];
  const allDone = due + nw === 0;

  $('#app').innerHTML = `
    <div class="top">
      <div class="brand"><img src="icons/icon-192.png" alt="">Speak Up</div>
      <div class="chip fire">🔥 ${st} ${plural(st, 'dzień', 'dni', 'dni')}</div>
    </div>
    <h1>${greeting()}!</h1>
    <p class="sub">${allDone ? 'Na dziś wszystko zrobione. Świetna robota.' : 'Kilka minut dziennie i zwroty same wejdą do mowy.'}</p>

    <section class="card hero">
      <div class="hero-row">
        <div class="ring">
          <svg viewBox="0 0 120 120">
            <defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7b5cff"/><stop offset=".5" stop-color="#c45cff"/><stop offset="1" stop-color="#ff5ca8"/></linearGradient></defs>
            <circle class="track" cx="60" cy="60" r="50" fill="none" stroke-width="12"/>
            <circle class="val" cx="60" cy="60" r="50" fill="none" stroke="url(#rg)" stroke-width="12" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C * (1 - pct)}"/>
          </svg>
          <div class="ring-label"><div><b>${Math.round(pct * 100)}%</b><small>dzisiaj</small></div></div>
        </div>
        <div class="hero-info">
          <div class="big">${allDone ? 'Plan wykonany ✨' : 'Dzisiejsza sesja'}</div>
          <div class="pills">
            <span class="pill due">${due} do powtórki</span>
            <span class="pill new">${nw} ${plural(nw, 'nowy', 'nowe', 'nowych')}</span>
            ${doneToday ? `<span class="pill ok">${doneToday} zrobione</span>` : ''}
          </div>
        </div>
      </div>
      ${allDone
        ? `<button class="btn cool mt" data-act="free">⚡ Dodatkowy trening</button>`
        : `<button class="btn primary mt" data-act="start">▶ Zacznij sesję</button>`}
    </section>

    <div class="tiles">
      <div class="tile t1"><b>${c.m}</b><span>opanowane</span></div>
      <div class="tile t2"><b>${c.l}</b><span>w nauce</span></div>
      <div class="tile t3"><b>${c.n}</b><span>nowe</span></div>
    </div>

    <h2>Zwrot dnia</h2>
    <section class="card pod">
      <div style="flex:1;min-width:0">
        <div class="kicker">${esc(DATA.categories[pod.cat])}</div>
        <div class="pod-en">${esc(pod.en)}</div>
        <div class="pod-pl">${esc(pod.pl)}</div>
      </div>
      <button class="icon-btn" data-say="${esc(pod.en)}" aria-label="Odsłuchaj">${ICON.speak}</button>
    </section>
    ${!allDone ? `<button class="btn ghost small mt" data-act="free">⚡ Szybki trening (bez wpływu na plan)</button>` : ''}
  `;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const v = $('.ring .val'); if (v) v.style.strokeDashoffset = v.dataset.off;
  }));
}

/* ---------------- SESSION ---------------- */
function startSession(free = false) {
  let queue = [];
  if (free) {
    const pool = DATA.phrases.filter(p => S.cards[p.id]);
    const src = pool.length >= 6 ? pool : DATA.phrases;
    queue = shuffle(src.slice()).slice(0, 10).map(p => ({ id: p.id, kind: 'review' }));
  } else {
    const reviews = shuffle(dueIds()).slice(0, MAX_REVIEWS).map(id => ({ id, kind: 'review' }));
    const fresh = DATA.phrases.filter(p => !S.cards[p.id]).slice(0, newLeftToday()).map(p => ({ id: p.id, kind: 'new' }));
    // spread new phrases between reviews
    const step = fresh.length ? Math.max(1, Math.floor(reviews.length / fresh.length)) : 0;
    let r = 0;
    for (const f of fresh) { queue.push(...reviews.slice(r, r + step)); r += step; queue.push(f); }
    queue.push(...reviews.slice(r));
  }
  if (!queue.length) return;
  session = { free, queue, pos: 0, total: queue.length, stats: { again: 0, hard: 0, good: 0, easy: 0, newCount: 0 }, step: null };
  $('#tabbar').hidden = true;
  $('#app').classList.add('session-mode');
  nextCard();
}

function chooseType(p, item) {
  if (item.forceType) return item.forceType;
  const c = S.cards[p.id];
  const reps = c ? c.r : 0;
  const types = [];
  if (p.wrong) types.push('fix', 'fix');
  if (reps <= 1) types.push('cloze', 'cloze', 'pl', 'sit');
  else types.push('sit', 'sit', 'pl', 'cloze');
  return pick(types);
}

function nextCard() {
  if (session.pos >= session.queue.length) return finishSession();
  const item = session.queue[session.pos];
  const p = BY_ID[item.id];
  session.step = { item, p, type: item.kind === 'new' ? 'new' : chooseType(p, item), revealed: false, answered: null };
  if (session.step.type === 'cloze') session.step.options = clozeOptions(p);
  renderSession();
  window.scrollTo({ top: 0 });
}

function clozeOptions(p) {
  const same = DATA.phrases.filter(x => x.id !== p.id && x.cat === p.cat);
  const other = DATA.phrases.filter(x => x.id !== p.id && x.cat !== p.cat);
  const picks = shuffle(same).slice(0, 2).concat(shuffle(other).slice(0, 3));
  const keys = [];
  for (const x of picks) if (!keys.includes(x.k.toLowerCase()) && x.k.toLowerCase() !== p.k.toLowerCase()) keys.push(x.k);
  return shuffle([p.k, ...keys.slice(0, 3)]);
}

const TYPE_LABEL = {
  new: '✦ Nowy zwrot',
  sit: '💬 Co powiesz?',
  pl: '🇵🇱 Po angielsku',
  cloze: '🧩 Uzupełnij',
  fix: '🛠 Popraw błąd'
};

function answerBlock(p) {
  return `
    <div class="answer">
      <div class="answer-en"><b>${esc(p.en)}</b><button class="icon-btn" data-say="${esc(p.en)}" aria-label="Odsłuchaj">${ICON.speak}</button></div>
      <div class="answer-pl">${esc(p.pl)}</div>
      ${examplesBlock(p)}
    </div>`;
}
function examplesBlock(p) {
  return `<ul class="examples">${p.ex.map(e => `<li><span>${highlight(e, p.k)}</span><button class="say" data-say="${esc(e)}" aria-label="Odsłuchaj">${ICON.speak}</button></li>`).join('')}</ul>
      ${p.note ? `<div class="note">💡 ${esc(p.note)}</div>` : ''}`;
}

function rateButtons(p) {
  const c = S.cards[p.id];
  const prev = g => session.free ? '' : `<small>${fmtInterval(nextState(c, g).i)}</small>`;
  return `<div class="rate sticky">
    <button class="again" data-rate="again">Znowu${prev('again')}</button>
    <button class="hard" data-rate="hard">Trudne${prev('hard')}</button>
    <button class="good" data-rate="good">Dobrze${prev('good')}</button>
    <button class="easy" data-rate="easy">Łatwe${prev('easy')}</button>
  </div>`;
}

function renderSession() {
  const st = session.step;
  const { p, type } = st;
  const prog = Math.min(1, session.pos / session.total);
  let body = '';

  if (type === 'new') {
    body = `
      <div class="prompt pl-big">${esc(p.en)}</div>
      <div class="hint">${esc(p.pl)}</div>
      <div class="sit-box">🎬 ${esc(p.sit)}</div>
      <div style="display:flex;justify-content:flex-end;margin-top:12px"><button class="icon-btn" data-say="${esc(p.en)}" aria-label="Odsłuchaj">${ICON.speak}</button></div>
      ${examplesBlock(p)}
      <div class="spacer"></div>
      <div class="btn-row">
        <button class="btn ghost small" data-new="known">Znam to już</button>
        <button class="btn primary small" data-new="learn">Uczę się ✦</button>
      </div>`;
  } else if (type === 'cloze') {
    const ex = p.ex[0];
    const i = ex.toLowerCase().indexOf(p.k.toLowerCase());
    const sentence = esc(ex.slice(0, i)) + '<span class="gap">' + (st.answered ? esc(ex.slice(i, i + p.k.length)) : '&nbsp;') + '</span>' + esc(ex.slice(i + p.k.length));
    body = `
      <div class="cloze">${sentence}</div>
      <div class="hint">${esc(p.pl)}</div>
      <div class="options">${st.options.map(o => {
        let cls = 'opt';
        if (st.answered) {
          if (o === p.k) cls += ' correct';
          else if (o === st.answered) cls += ' incorrect';
          else cls += ' dim';
        }
        return `<button class="${cls}" data-opt="${esc(o)}" ${st.answered ? 'disabled' : ''}>${esc(o)}</button>`;
      }).join('')}</div>
      ${st.answered ? answerBlock(p) + `<div class="spacer"></div><button class="btn primary mt sticky" data-act="cloze-next">Dalej →</button>` : '<div class="spacer"></div>'}`;
  } else {
    let prompt = '';
    if (type === 'sit') prompt = `<div class="prompt">${esc(p.sit)}</div><div class="hint">Powiedz na głos, co byś odpowiedział.</div>`;
    if (type === 'pl') prompt = `<div class="prompt pl-big">${esc(p.pl)}</div><div class="hint">Jak to powiesz naturalnie po angielsku?</div>`;
    if (type === 'fix') prompt = `<div class="wrong">${esc(p.wrong)}</div><div class="hint">Powiedz to poprawnie i naturalnie.</div>`;
    body = `${prompt}
      ${st.revealed ? answerBlock(p) : ''}
      <div class="spacer"></div>
      ${st.revealed ? rateButtons(p) : `<button class="btn primary mt sticky" data-act="reveal">Pokaż odpowiedź</button>`}`;
  }

  $('#app').innerHTML = `
    <div class="sbar">
      <button class="icon-btn" data-act="quit" aria-label="Zakończ">${ICON.close}</button>
      <div class="progress"><i style="width:${prog * 100}%"></i></div>
      <div class="scount">${Math.min(session.pos + 1, session.total)}/${session.total}</div>
    </div>
    <section class="card ex-card ${st.shown ? '' : 'anim'}">
      <span class="type ${type}">${TYPE_LABEL[type]}</span>
      ${body}
    </section>`;
  st.shown = true;
}

function grade(g) {
  const { p, item } = session.step;
  session.stats[g]++;
  buzz(g === 'again' ? [20, 40, 20] : 12);
  if (!session.free) {
    S.cards[p.id] = nextState(S.cards[p.id], g);
    S.log[today()] = (S.log[today()] || 0) + 1;
    save();
  }
  if (g === 'again') requeue(p.id, 'cloze');
  session.pos++;
  nextCard();
}

function requeue(id, forceType) {
  const at = Math.min(session.queue.length, session.pos + 4);
  session.queue.splice(at, 0, { id, kind: 'review', forceType });
  session.total++;
}

function newDecision(kind) {
  const { p } = session.step;
  session.stats.newCount++;
  S.newLog[today()] = (S.newLog[today()] || 0) + 1;
  if (kind === 'known') {
    S.cards[p.id] = { r: 2, i: 7, e: 2.6, l: 0, d: addDays(7) };
  } else {
    S.cards[p.id] = { r: 0, i: 0, e: 2.5, l: 0, d: today() };
    requeue(p.id, 'cloze');
  }
  S.log[today()] = (S.log[today()] || 0) + 1;
  save();
  buzz(12);
  session.pos++;
  nextCard();
}

function finishSession() {
  const s = session.stats;
  const reviewed = s.again + s.hard + s.good + s.easy;
  const st = streak();
  $('#app').innerHTML = `
    <section class="card done ex-card anim">
      <div class="trophy">🏆</div>
      <h1>${session.free ? 'Trening zaliczony!' : 'Sesja ukończona!'}</h1>
      <p class="sub">${reviewed} ${plural(reviewed, 'powtórka', 'powtórki', 'powtórek')}${s.newCount ? ` · ${s.newCount} ${plural(s.newCount, 'nowy zwrot', 'nowe zwroty', 'nowych zwrotów')}` : ''}</p>
      <div class="done-stats">
        <span class="pill ok">✓ ${s.good + s.easy} dobrze</span>
        <span class="pill" style="background:rgba(255,197,92,.18);color:#ffd59e">${s.hard} trudne</span>
        <span class="pill due">${s.again} do poprawy</span>
      </div>
      <div class="chip fire" style="margin:14px auto 0">🔥 Seria: ${st} ${plural(st, 'dzień', 'dni', 'dni')}</div>
      <div class="spacer"></div>
      <button class="btn primary mt" data-act="home">Gotowe</button>
    </section>`;
  confetti();
  buzz([15, 60, 15]);
  session = null;
}

function confetti() {
  const colors = ['#7b5cff', '#ff5ca8', '#38e1c9', '#ffc55c', '#5ab8ff'];
  for (let i = 0; i < 60; i++) {
    const c = document.createElement('i');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = pick(colors);
    c.style.animationDuration = 1.8 + Math.random() * 1.8 + 's';
    c.style.animationDelay = Math.random() * 0.5 + 's';
    c.style.transform = `rotate(${Math.random() * 360}deg)`;
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 4500);
  }
}

/* ---------------- LIBRARY ---------------- */
function renderLibrary() {
  const cats = Object.entries(DATA.categories);
  $('#app').innerHTML = `
    <div class="top"><h1 style="margin:0">Zwroty</h1><div class="chip">${DATA.phrases.length}</div></div>
    <label class="search">${ICON.search}<input id="q" type="search" placeholder="Szukaj po angielsku lub po polsku" value="${esc(libFilter.q)}" autocomplete="off"></label>
    <div class="chips">
      <button class="fchip ${libFilter.cat === 'all' ? 'on' : ''}" data-cat="all">Wszystkie</button>
      ${cats.map(([k, v]) => `<button class="fchip ${libFilter.cat === k ? 'on' : ''}" data-cat="${k}">${esc(v)}</button>`).join('')}
    </div>
    <div id="list"></div>`;
  renderList();
  $('#q').addEventListener('input', e => { libFilter.q = e.target.value; renderList(); });
}
function renderList() {
  const q = libFilter.q.trim().toLowerCase();
  const items = DATA.phrases.filter(p =>
    (libFilter.cat === 'all' || p.cat === libFilter.cat) &&
    (!q || (p.en + ' ' + p.pl + ' ' + p.ex.join(' ')).toLowerCase().includes(q)));
  $('#list').innerHTML = items.length ? `
    <div class="list">${items.map(p => `
      <button class="item" data-open="${p.id}">
        <span class="dot ${status(p.id)}"></span>
        <span class="txt"><b>${esc(p.en)}</b><small>${esc(p.pl)}</small></span>
      </button>`).join('')}</div>
    <div class="count">${items.length} ${plural(items.length, 'zwrot', 'zwroty', 'zwrotów')}</div>`
    : `<div class="empty">Nic nie znaleziono 🤷</div>`;
}
function openSheet(id) {
  const p = BY_ID[id];
  const c = S.cards[id];
  const st = status(id);
  const stLabel = { new: 'Nowy', learning: 'W nauce', mastered: 'Opanowany' }[st];
  const stCls = { new: 'new', learning: 'due', mastered: 'ok' }[st];
  $('#sheet-body').innerHTML = `
    <div class="kicker">${esc(DATA.categories[p.cat])}</div>
    <div class="answer-en" style="display:flex;gap:12px;align-items:flex-start;justify-content:space-between">
      <h3>${esc(p.en)}</h3>
      <button class="icon-btn" data-say="${esc(p.en)}" aria-label="Odsłuchaj">${ICON.speak}</button>
    </div>
    <div class="answer-pl">${esc(p.pl)}</div>
    <div class="meta">
      <span class="pill ${stCls}">${stLabel}</span>
      ${c ? `<span class="pill">następna powtórka: ${c.d <= today() ? 'dziś' : esc(c.d)}</span>` : ''}
    </div>
    ${p.wrong ? `<div class="sit-box" style="background:rgba(255,106,136,.12);border-color:rgba(255,106,136,.35)">✗ <s>${esc(p.wrong)}</s></div>` : ''}
    <div class="sit-box">🎬 ${esc(p.sit)}</div>
    ${examplesBlock(p)}
    ${c ? `<button class="btn ghost small mt" data-reset="${p.id}">↺ Ucz się od nowa</button>` : ''}`;
  $('#sheet').hidden = false;
}
function closeSheet() { $('#sheet').hidden = true; }

/* ---------------- STATS ---------------- */
function renderStats() {
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(d); }
  const vals = days.map(d => S.log[dayStr(d)] || 0);
  const max = Math.max(5, ...vals);
  const wd = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'so'];
  const c = counts();
  const totalReviews = Object.values(S.log).reduce((a, b) => a + b, 0);
  const n = S.settings.newPerDay;

  $('#app').innerHTML = `
    <div class="top"><h1 style="margin:0">Postęp</h1><div class="chip fire">🔥 ${streak()}</div></div>
    <div class="tiles" style="margin-top:0">
      <div class="tile t1"><b>${c.m}</b><span>opanowane</span></div>
      <div class="tile t2"><b>${c.l}</b><span>w nauce</span></div>
      <div class="tile t3"><b>${totalReviews}</b><span>powtórek</span></div>
    </div>

    <h2>Ostatnie 7 dni</h2>
    <section class="card">
      <div class="week">${days.map((d, i) => `
        <div class="bar ${i === 6 ? 'today' : ''}"><em>${vals[i] || ''}</em><i style="height:${Math.max(4, vals[i] / max * 100)}%"></i><small>${wd[d.getDay()]}</small></div>`).join('')}
      </div>
    </section>

    <h2>Kategorie</h2>
    <section class="card">
      <div class="legend"><span><i style="background:#3be8b0"></i>opanowane</span><span><i style="background:#ffc55c"></i>w nauce</span></div>
      ${Object.entries(DATA.categories).map(([k, v]) => {
        const ps = DATA.phrases.filter(p => p.cat === k);
        const m = ps.filter(p => status(p.id) === 'mastered').length;
        const l = ps.filter(p => status(p.id) === 'learning').length;
        return `<div class="catrow"><div class="lab"><b>${esc(v)}</b><span>${m + l}/${ps.length}</span></div>
          <div class="meter"><i class="m" style="width:${m / ps.length * 100}%"></i><i class="l" style="width:${l / ps.length * 100}%"></i></div></div>`;
      }).join('')}
    </section>

    <h2>Ustawienia</h2>
    <section class="card">
      <div class="setting"><div><b>Nowe zwroty dziennie</b><div class="hint" style="margin:2px 0 0">Ile nowych na sesję</div></div>
        <div class="seg">${[3, 6, 10].map(x => `<button class="${x === n ? 'on' : ''}" data-newper="${x}">${x}</button>`).join('')}</div>
      </div>
      <div class="setting"><div><b>Postęp nauki</b><div class="hint" style="margin:2px 0 0">Zapisany tylko w tym telefonie</div></div>
        <button class="btn ghost small danger" style="width:auto" data-act="reset-all">Wyczyść</button>
      </div>
    </section>
    <p class="count" style="text-align:center;margin-top:22px">Speak Up · ${DATA.phrases.length} zwrotów · baza v${DATA.version}</p>`;
}

/* ---------------- events ---------------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button, [data-close]');
  if (!t) return;
  const d = t.dataset;
  if (d.say) { speak(d.say); return; }
  if (d.tab) return setTab(d.tab);
  if (d.close !== undefined) return closeSheet();
  if (d.open) return openSheet(d.open);
  if (d.cat) { libFilter.cat = d.cat; return renderLibrary(); }
  if (d.rate) return grade(d.rate);
  if (d.new) return newDecision(d.new);
  if (d.opt) {
    const st = session.step;
    st.answered = d.opt;
    const ok = d.opt === st.p.k;
    buzz(ok ? 12 : [20, 40, 20]);
    st.result = ok ? 'good' : 'again';
    renderSession();
    return;
  }
  if (d.newper) { S.settings.newPerDay = +d.newper; save(); return renderStats(); }
  if (d.reset) { delete S.cards[d.reset]; save(); closeSheet(); return renderList(); }
  switch (d.act) {
    case 'start': return startSession(false);
    case 'free': return startSession(true);
    case 'reveal': session.step.revealed = true; return renderSession();
    case 'cloze-next': return grade(session.step.result);
    case 'quit': return setTab('home');
    case 'home': return setTab('home');
    case 'reset-all':
      if (confirm('Wyczyścić cały postęp nauki? Tego nie da się cofnąć.')) { S.cards = {}; S.log = {}; S.newLog = {}; save(); renderStats(); }
      return;
  }
});

/* ---------------- boot ---------------- */
async function boot() {
  load();
  try {
    const res = await fetch('data/phrases.json', { cache: 'no-cache' });
    DATA = await res.json();
  } catch (e) {
    $('#app').innerHTML = '<div class="card empty">Nie udało się wczytać zwrotów. Sprawdź połączenie i spróbuj ponownie.</div>';
    return;
  }
  BY_ID = Object.fromEntries(DATA.phrases.map(p => [p.id, p]));
  for (const id of Object.keys(S.cards)) if (!BY_ID[id]) delete S.cards[id];
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
