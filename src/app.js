"use strict";
/* Same file runs in two places: the claude.ai artifact (cloud db) and the offline PWA on GitHub Pages (phone storage only). */
const PWA = !(window.claude && window.claude.use);
const DATA = JSON.parse(document.getElementById('plan-data').textContent);
const LS_EXPORT = 'fd_lastexport_v1';
/*@@HELPERS@@*/
const PERS = ['she','he'];
const MEALS = [['b','Завтрак'],['l','Обед'],['s','Перекус'],['d','Ужин']];
const MEAL_NAME = Object.fromEntries(MEALS);
const WD = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
const WD_LONG = ['понедельник','вторник','среда','четверг','пятница','суббота','воскресенье'];
const wdOf = s => (parseISO(s).getDay()+6)%7;
const hm = ts => { const d = new Date(ts); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); };
const atTime = (date, t) => { const [H,M] = (t||'12:00').split(':').map(Number); const d = parseISO(date); d.setHours(H,M,0,0); return d.getTime(); };
const minsTxt = m => { m = Math.round(m); if (m < 60) return m+' мин'; const hh = Math.floor(m/60), mm = m%60; return hh+' ч'+(mm ? ' '+mm+' мин' : ''); };

/* ---------- store: local cache + outbox, synced to the artifact db (same scheme as the training diary) ---------- */
const COLS = ['config','days','cooks','prices','shop'];
const LS_CACHE = 'fd_cache_v1', LS_OUT = 'fd_outbox_v1', LS_TIMERS = 'fd_timers_v1';
const S = {cache:{}, outbox:{}, seq:0, db:null, dbState:'connecting', flushing:false, syncErr:null, lastSync:null,
  view:'today', arg:null, viewDate:today(), pendingRender:false, ui:{}};
function lsGet(k){ try { return JSON.parse(localStorage.getItem(k)||'null'); } catch(e){ return null; } }
function lsSet(k,v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} }
function loadLocal(){
  S.cache = lsGet(LS_CACHE) || {}; S.outbox = lsGet(LS_OUT) || {};
  for (const c of COLS) S.cache[c] = S.cache[c] || {};
  S.seq = Object.values(S.outbox).reduce((m,i)=>Math.max(m,i.seq||0),0);
}
function saveLocal(){ lsSet(LS_CACHE, S.cache); lsSet(LS_OUT, S.outbox); }
const get = (col,id) => { const d = S.cache[col][id]; return d && !d._del ? d : undefined; };
const all = col => Object.entries(S.cache[col]).filter(([id,d]) => !d._del).map(([id,d]) => ({...d, _id:id}));
function put(col,id,data,keepTime){
  data = clone(data); delete data._id; if (!keepTime || !data.updatedAt) data.updatedAt = Date.now();
  S.cache[col][id] = data;
  if (!PWA) S.outbox[col+'/'+id] = {col,id,data,seq:++S.seq};
  saveLocal(); updateSync(); scheduleRender(); flush(); gistSoon();
}
function del(col,id){
  if (PWA) S.cache[col][id] = {_del:true, updatedAt: Date.now()}; else delete S.cache[col][id];   // offline app keeps a tombstone for the gist sync
  if (!PWA) S.outbox[col+'/'+id] = {col,id,data:null,seq:++S.seq};
  saveLocal(); updateSync(); scheduleRender(); flush(); gistSoon();
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_,rej)=>setTimeout(()=>rej({code:'unavailable',message:'timeout'}), ms))]);
async function flush(){
  if (!S.db || S.flushing) return;
  S.flushing = true; let again = false;
  try {
    for (const path of Object.keys(S.outbox)){
      const it = S.outbox[path]; if (!it) continue;
      const ref = S.db.collection(it.col).doc(it.id);
      try {
        if (it.data===null) await withTimeout(ref.delete(), 20000); else await withTimeout(ref.set(it.data), 20000);
        if (S.outbox[path] && S.outbox[path].seq===it.seq) delete S.outbox[path]; else again = true;
        saveLocal(); S.lastSync = Date.now(); S.syncErr = null;
      } catch(e){ S.syncErr = (e && e.code) || 'unavailable'; break; }
    }
  } finally { S.flushing = false; updateSync(); }
  if (again && !S.syncErr) flush();
}
function applySnap(col, snap){
  if (snap.metadata && snap.metadata.fromCache && snap.empty) return;
  const next = {};
  for (const d of snap.docs) next[d.id] = clone(d.data());
  for (const it of Object.values(S.outbox)) if (it.col===col){ if (it.data===null) delete next[it.id]; else next[it.id] = it.data; }
  S.cache[col] = next; saveLocal(); scheduleRender();
}
async function connect(){
  let db = null;
  try { db = window.claude && window.claude.use ? await window.claude.use('db') : null; } catch(e){ db = null; }
  if (!db){ S.dbState = 'none'; updateSync(); return; }
  S.db = db; S.dbState = 'on';
  for (const col of COLS){
    try { db.collection(col).onSnapshot(s => applySnap(col, s), e => { S.syncErr = e && e.code; updateSync(); }); } catch(e){}
  }
  updateSync(); flush();
}
window.addEventListener('online', () => { S.syncErr = null; flush(); updateSync(); });
window.addEventListener('offline', updateSync);
setInterval(() => { if (Object.keys(S.outbox).length){ S.syncErr = null; flush(); } }, 20000);
function unsentCount(){ const t = lsGet(LS_EXPORT) || 0; let k = 0; for (const c of COLS) for (const d of Object.values(S.cache[c])) if ((d.updatedAt||0) > t) k++; return k; }
function exportTxt(){ return JSON.stringify({kind:'food-diary', from: PWA ? 'offline' : 'cloud', exportedAt: new Date().toISOString(), data: S.cache}); }
function importTxt(txt){
  const j = JSON.parse(txt); const data = j.data || j; let k = 0;
  if (!COLS.some(c => data[c])) throw new Error('not a food diary');
  for (const col of COLS) for (const [id, doc] of Object.entries(data[col]||{})){ const cur = S.cache[col][id]; if (!cur || (doc.updatedAt||0) > (cur.updatedAt||0)){ put(col, id, doc, true); k++; } }
  return k;
}
function updateSync(){
  const el = $('#sync'); if (!el) return;
  const n = Object.keys(S.outbox).length;
  const rec = k => k+' '+plural(k,'запись','записи','записей');
  let cls = 'sync', top, sub;
  if (PWA && gistOn()){ const g = gcfg(); if (S.gs==='busy'){ top = 'Синхронизация…'; sub = 'GitHub Gist'; } else if (g.err || S.gs==='offline'){ cls += ' s-wait'; top = S.gs==='offline' ? 'Нет сети' : 'Gist: ошибка'; sub = S.gs==='offline' ? 'синхр. позже' : 'открой «Ещё»'; } else { cls += ' s-ok'; top = '✓ Gist'; sub = g.last ? 'синхр. '+hm(g.last) : 'подключён'; } }
  else if (PWA){ const k = unsentCount(); cls += k ? ' s-wait' : ' s-ok'; top = 'На телефоне'; sub = k ? rec(k)+' без копии' : 'копия сделана'; }
  else if (S.dbState==='connecting'){ top = 'Подключение…'; sub = n ? rec(n)+' ждут' : 'к облаку'; }
  else if (S.dbState==='none'){ cls += ' s-wait'; top = 'Не в облаке'; sub = 'записи только здесь'; }
  else if (n){ const off = navigator.onLine===false || S.syncErr; cls += ' s-wait'; top = off ? 'Нет сети' : 'Сохраняю…'; sub = off ? rec(n)+' ждут сети' : rec(n); }
  else { cls += ' s-ok'; top = '✓ Сохранено'; sub = 'в облаке'; }
  el.className = cls; el.replaceChildren(h('b',{}, top), h('small',{}, sub));
}


/* ---------- GitHub Gist sync for the offline app: one secret gist, merged per record by updatedAt (newer wins) ---------- */
const LS_GIST = 'fd_gist_v1', GIST_FILE = 'food-diary.json', GIST_DESC = 'Дневник питания — синхронизация (food-diary-sync)';
const gcfg = () => lsGet(LS_GIST) || {};
const gistOn = () => PWA && !!gcfg().token;
async function gh(path, opt){
  opt = opt || {};
  const r = await fetch('https://api.github.com'+path, Object.assign({}, opt, {cache:'no-store', headers: Object.assign({'Accept':'application/vnd.github+json', 'Authorization':'Bearer '+gcfg().token, 'X-GitHub-Api-Version':'2022-11-28'}, opt.body ? {'Content-Type':'application/json'} : {})}));
  if (!r.ok){ const e = new Error(r.status===401 ? 'токен не подходит или истёк' : r.status===403 || r.status===404 ? 'у токена нет доступа к Gist' : 'GitHub ответил '+r.status); e.status = r.status; throw e; }
  return r.status===204 ? null : r.json();
}
async function gistFind(){
  for (let p=1; p<=5; p++){ const list = await gh('/gists?per_page=100&page='+p); const f = list.find(x => x.description===GIST_DESC && x.files && x.files[GIST_FILE]); if (f) return f.id; if (list.length < 100) break; }
  return null;
}
async function gistRead(id){
  const j = await gh('/gists/'+id); const f = (j.files||{})[GIST_FILE]; if (!f) return {};
  let txt = f.content; if (f.truncated) txt = await (await fetch(f.raw_url, {cache:'no-store'})).text();
  const d = JSON.parse(txt || '{}'); return d.data || {};
}
function gistSoon(){ if (!gistOn()) return; clearTimeout(S.gst); S.gst = setTimeout(gistSync, 4000); }
async function gistSync(){
  if (!gistOn()) return;
  if (S.gsBusy){ S.gsAgain = true; return; }
  if (navigator.onLine===false){ S.gs = 'offline'; updateSync(); return; }
  S.gsBusy = true; S.gs = 'busy'; updateSync();
  const g = gcfg();
  try {
    if (!g.id) g.id = await gistFind();
    const remote = g.id ? await gistRead(g.id) : {};
    let changed = false, push = !g.id;
    for (const col of COLS){
      const R = remote[col] || {}, L = S.cache[col];
      for (const id in R) if (!L[id] || (R[id].updatedAt||0) > (L[id].updatedAt||0)){ L[id] = R[id]; changed = true; }
      for (const id in L) if (!R[id] || (L[id].updatedAt||0) > (R[id].updatedAt||0)) push = true;
    }
    if (changed){ saveLocal(); scheduleRender(); }
    if (push){
      const body = {description: GIST_DESC, files: {[GIST_FILE]: {content: exportTxt()}}};
      if (g.id) await gh('/gists/'+g.id, {method:'PATCH', body: JSON.stringify(body)});
      else { body.public = false; g.id = (await gh('/gists', {method:'POST', body: JSON.stringify(body)})).id; }
    }
    g.last = Date.now(); g.err = null; S.gs = 'ok'; lsSet(LS_EXPORT, Date.now());
  } catch(e){ g.err = (e && e.message) || 'нет связи с GitHub'; S.gs = 'err'; }
  finally {
    const cur = gcfg(); if (cur.token===g.token) lsSet(LS_GIST, g);   // not if it was switched off meanwhile
    S.gsBusy = false; updateSync(); scheduleRender();
    if (S.gsAgain){ S.gsAgain = false; gistSync(); }
  }
}
window.addEventListener('online', () => gistSync());
document.addEventListener('visibilitychange', () => { if (document.visibilityState==='visible') gistSync(); });
setInterval(() => { if (document.visibilityState==='visible') gistSync(); }, 120000);
function gistCard(){
  if (!PWA) return card('Синхронизация между телефонами', h('div',{class:'small'}, 'Синхронизация через GitHub Gist работает в установленном приложении (GitHub Pages). Здесь, на claude.ai, записи и так хранятся в облаке.'));
  const g = gcfg();
  if (!g.token){
    const tk = h('input',{class:'in', type:'password', autocomplete:'off', placeholder:'github_pat_… или ghp_…'});
    return card('Синхронизация через GitHub Gist',
      h('div',{class:'small'}, 'Записи будут храниться в вашем секретном Gist и сами синхронизироваться между телефонами и браузерами, где вставлен этот же токен.'),
      h('ol',{class:'ul small'},
        h('li',{}, 'На GitHub: Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.'),
        h('li',{}, 'Срок — до года. В разделе Account permissions для «Gists» выберите Read and write. Больше ничего не включайте.'),
        h('li',{}, 'Скопируйте токен и вставьте ниже. На втором телефоне вставьте тот же токен — он найдёт ту же копию сам.')),
      h('div',{class:'fieldrow'}, h('span',{class:'fi'}, tk), h('button',{class:'btn primary', type:'button', onclick: () => { const v = tk.value.trim(); if (!v) return; lsSet(LS_GIST, {token: v}); S.gs = null; render(); gistSync(); }}, 'Подключить')),
      h('div',{class:'tiny muted'}, 'Токен хранится только в этом приложении на этом устройстве. Секретный Gist не виден в поиске, но его может открыть тот, у кого есть ссылка — не пересылайте её.'));
  }
  const st = S.gs==='busy' ? 'Синхронизация…' : g.err ? 'Ошибка: '+g.err : g.last ? 'Синхронизировано в '+hm(g.last)+(dShort(today())!==dShort(iso(new Date(g.last))) ? ', '+dShort(iso(new Date(g.last))) : '') : 'Ещё не синхронизировано';
  return card('Синхронизация через GitHub Gist',
    h('div',{class:'note small'+(g.err?' bad':'')}, st),
    g.id ? h('div',{class:'tiny muted'}, 'Gist: ', h('a',{href:'https://gist.github.com/'+g.id, target:'_blank', rel:'noopener'}, g.id.slice(0,8)+'…')) : null,
    h('div',{class:'row'}, h('button',{class:'btn primary', type:'button', onclick: () => gistSync()}, 'Синхронизировать сейчас'),
      confirmBtn('Отключить', () => { lsSet(LS_GIST, {}); S.gs = null; render(); updateSync(); })),
    h('div',{class:'tiny muted'}, 'Синхронизация идёт сама: через несколько секунд после изменений, при открытии приложения и каждые 2 минуты. Отключение не удаляет записи ни здесь, ни в Gist.'));
}

/* ---------- config & nutrition ---------- */
const DEFAULT_TIMES = {b:'08:30', l:'13:30', s:'16:30', d:'19:00'};
function cfg(){
  const c = clone(get('config','main') || {});
  c.times = Object.assign({}, DEFAULT_TIMES, c.times||{});
  c.targets = c.targets || {};
  for (const p of PERS) c.targets[p] = Object.assign({}, DATA.persons[p], c.targets[p]||{});
  return c;
}
function saveCfg(patch){ const c = clone(get('config','main') || {}); Object.assign(c, patch); put('config','main', c); }
const pname = p => cfg().targets[p].n;
function nut(id, q){ const f = DATA.foods[id]; if (!f) return [0,0,0,0]; const m = f.u==='шт' ? q : q/100; return [f.k*m, f.p*m, f.f*m, f.c*m]; }
const addN = (a,b) => a.map((x,i) => x + (b[i]||0));
function planItems(date, m, p){ return (DATA.week[wdOf(date)][m] || {})[p] || []; }
function planNut(date, m, p){ return planItems(date, m, p).reduce((s,[id,q]) => addN(s, nut(id,q)), [0,0,0,0]); }
function qtyTxt(id, q){ const f = DATA.foods[id]; if (!f) return id; if (id==='banana') return 'банан'; if (id==='kiwi') return 'киви'; return f.n+' '+fmt(q,0)+' '+(f.u==='шт' ? 'шт' : f.u); }
function itemsTxt(list){ const s = list.map(([id,q]) => qtyTxt(id,q)).join(', '); return s ? s[0].toUpperCase()+s.slice(1) : ''; }
const dayDoc = date => get('days', date) || {date};
function mealLog(date, p, m){ const d = dayDoc(date); return ((d[p]||{})[m]) || {}; }
function setMeal(date, p, m, patch){ const d = clone(dayDoc(date)); d.date = date; d[p] = d[p] || {}; d[p][m] = Object.assign({}, d[p][m]||{}, patch); put('days', date, d); }
function eatenNut(date, p){
  let s = [0,0,0,0];
  for (const [m] of MEALS){ const L = mealLog(date,p,m);
    if (L.done){ const k = (isNum(L.pct) ? L.pct : 100)/100; s = addN(s, planNut(date,m,p).map(x => x*k)); }
    for (const e of (L.extra||[])) s = addN(s, [e.k||0, e.p||0, 0, 0]);
  }
  return s;
}
/* fish dinners can use another fish: rebuild the week from the base plan with the chosen fish */
const BASE_WEEK = clone(DATA.week), BASE_EV = clone(DATA.evenings);
let fishSig = '';
function fishChoice(){ const f = cfg().fish || {}; return DATA.slots.map((s,i) => f[i] && DATA.fish[f[i]] ? f[i] : 'salmon'); }
function applyFish(){
  const ch = fishChoice(), sig = ch.join();
  if (sig===fishSig) return; fishSig = sig;
  const week = clone(BASE_WEEK), ev = clone(BASE_EV);
  DATA.slots.forEach((s,i) => {
    const from = DATA.fish.salmon[s.kind], fv = DATA.fish[ch[i]], to = fv[s.kind];
    for (const p of PERS) week[s.wd].d[p] = week[s.wd].d[p].map(([id,q]) => id===from ? [to, p==='he' ? Math.round(q*fv.he/10)*10 : q] : [id,q]);
    ev[String(s.wd)].dinner = ev[String(s.wd)].dinner.map(id => id===from ? to : id);
  });
  DATA.week = week; DATA.evenings = ev;
}
const recipesOf = list => [...new Set(list.map(([id]) => id).filter(id => DATA.recipes[id]))];

/* ---------- timers (several at once: two burners), wake lock, sound ---------- */
let AC = null, wakeLock = null, wantWake = false;
function beep(){ try { AC = AC || new (window.AudioContext||window.webkitAudioContext)(); const t = AC.currentTime; [0,0.25,0.5,0.9,1.15,1.4].forEach(o => { const g = AC.createGain(), os = AC.createOscillator(); os.frequency.value = 880; g.gain.setValueAtTime(0.0001,t+o); g.gain.exponentialRampToValueAtTime(0.3,t+o+0.02); g.gain.exponentialRampToValueAtTime(0.0001,t+o+0.18); os.connect(g).connect(AC.destination); os.start(t+o); os.stop(t+o+0.2); }); } catch(e){} try { navigator.vibrate && navigator.vibrate([300,120,300,120,300]); } catch(e){} }
document.addEventListener('pointerdown', () => { try { AC = AC || new (window.AudioContext||window.webkitAudioContext)(); if (AC.state==='suspended') AC.resume(); } catch(e){} }, {once:true});
async function wake(on){ wantWake = on; try { if (on && !wakeLock && navigator.wakeLock){ wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } if (!on && wakeLock){ await wakeLock.release(); wakeLock = null; } } catch(e){} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState==='visible' && wantWake) wake(true); });
let TM = lsGet(LS_TIMERS) || [];
const saveTM = () => lsSet(LS_TIMERS, TM);
function startTimer(sec, label){ TM.push({id: rid(), end: Date.now()+sec*1000, total: sec, label, beeped:false}); saveTM(); tickT(true); }
function stopTimer(id){ TM = TM.filter(t => t.id!==id); saveTM(); tickT(true); }
let tmSig = '';
function tickT(force){
  const el = $('#timer'); const now = Date.now();
  TM = TM.filter(t => now - t.end < 15*60000);
  if (!TM.length){ el.hidden = true; el.replaceChildren(); tmSig = ''; document.documentElement.style.setProperty('--tmh','0px'); return; }
  el.hidden = false;
  const sig = TM.map(t => t.id).join();
  if (force || sig!==tmSig){
    tmSig = sig;
    el.replaceChildren(...TM.map(t => h('div',{class:'in2', id:'tm_'+t.id},
      h('b',{class:'tl'}), h('div',{style:'flex:1;min-width:0;display:grid;gap:4px'}, h('span',{class:'tiny tlab'}), h('div',{class:'bar'}, h('i',{}))),
      h('button',{type:'button', onclick: () => { t.end += 60000; t.total += 60; t.beeped = false; saveTM(); tickT(true); }}, '+1 мин'),
      h('button',{type:'button', 'aria-label':'Убрать таймер', onclick: () => stopTimer(t.id)}, '✕'))));
    requestAnimationFrame(() => document.documentElement.style.setProperty('--tmh', el.offsetHeight+'px'));
  }
  for (const t of TM){
    const box = document.getElementById('tm_'+t.id); if (!box) continue;
    const left = (t.end - now)/1000;
    if (left<=0 && !t.beeped){ t.beeped = true; saveTM(); beep(); }
    box.classList.toggle('over', left<=0);
    box.querySelector('.tl').textContent = left>0 ? hmmss(left) : '+'+mmss(-left);
    box.querySelector('.tlab').textContent = left>0 ? t.label : 'Готово: '+t.label;
    box.querySelector('.bar i').style.width = Math.max(0, Math.min(100, 100*(1 - left/t.total)))+'%';
  }
}
setInterval(() => tickT(false), 250);

/* ---------- UI atoms ---------- */
/*@@ATOMS@@*/
function bar(label, val, target, unit){
  const pct = target ? Math.min(100, 100*val/target) : 0;
  return h('div',{class:'barrow'}, h('span',{}, label), h('div',{class:'track'}, h('i',{class: pct>=90 ? 'in-range' : '', style:'width:'+pct+'%'})), h('span',{class:'tiny'}, fmt(val,0)+' / '+fmt(target,0)+' '+unit));
}
function backBtn(label, href){ return h('a',{class:'btn sm', href}, '← '+label); }

/* ---------- Today: food diary ---------- */
function nextMeal(){
  const c = cfg(), now = Date.now(), t = today();
  for (const [m,l] of MEALS){ const at = atTime(t, c.times[m]); const done = PERS.every(p => mealLog(t,p,m).done); if (!done && at > now - 45*60000) return {m, l, at}; }
  return null;
}
function teaHint(date){
  let last = null;
  for (const m of ['l','d']){ const L = mealLog(date,'she',m); if (L.done && L.at && (!last || L.at > last)) last = L.at; }
  if (!last) return null;
  const ok = last + 60*60000;
  if (date!==today()) return null;
  return Date.now() < ok ? h('div',{class:'note warn small'}, 'Чай ей — не раньше '+hm(ok)+': через час после еды железо усвоится лучше.') : null;
}
function vToday(){
  const date = S.viewDate, c = cfg(), wd = wdOf(date), isT = date===today();
  const nm = isT ? nextMeal() : null;
  const head = card(h('div',{class:'row between'}, h('h2',{}, 'Меню: '+WD_LONG[wd]), h('a',{class:'btn sm', href:'#cook'}, 'Готовка →')),
    dateNav(),
    nm ? h('div',{class:'note small'}, h('b',{}, 'Следующий приём: '+nm.l+' в '+c.times[nm.m]), nm.at > Date.now() ? ' · через '+minsTxt((nm.at-Date.now())/60000) : ' · пора') : null,
    teaHint(date),
    isT && bagsForThaw(date).length ? h('div',{class:'note small'}, h('b',{}, 'Вечером из морозилки в холодильник: '), bagsForThaw(date).map(b => MEAT[b.sid].toLowerCase()+' '+b.g+' г').join(', '), h('a',{href:'#prep', style:'margin-left:6px'}, 'подробнее')) : null);
  const totals = card('Итог дня', ...PERS.map(p => { const e = eatenNut(date,p), T = c.targets[p];
    return h('div',{style:'display:grid;gap:6px'}, h('h3',{}, T.n), h('div',{class:'bars'}, bar('Калории', e[0], T.kcal, 'ккал'), bar('Белок', e[1], T.p, 'г'))); }));
  const meals = MEALS.map(([m,l]) => {
    const recs = recipesOf([...planItems(date,m,'she'), ...planItems(date,m,'he')]).concat((DATA.week[wd][m]||{}).rec || []);
    const rows = PERS.map(p => {
      const L = mealLog(date,p,m), list = planItems(date,m,p), n = planNut(date,m,p), who = c.targets[p].n;
      const toggle = () => setMeal(date, p, m, L.done ? {done:false} : {done:true, at: isT ? Date.now() : atTime(date, c.times[m]), pct: L.pct || 100});
      return h('div',{class:'meal'+(L.done?' eaten':'')},
        h('div',{class:'row between', style:'align-items:flex-start;flex-wrap:nowrap'},
          h('div',{class:'grow', style:'display:grid;gap:2px;min-width:0'}, h('b',{}, who), h('span',{class:'small'}, itemsTxt(list)), h('span',{class:'tiny muted'}, fmt(n[0],0)+' ккал · Б '+fmt(n[1],0)+' / Ж '+fmt(n[2],0)+' / У '+fmt(n[3],0))),
          h('button',{type:'button', class:'ok'+(L.done?' on':''), 'aria-label': (L.done?'Отменить: ':'Отметить: ')+who, onclick: toggle}, '✓')),
        L.done ? h('div',{class:'row'},
          h('label',{class:'fld', style:'width:128px'}, h('span',{class:'fl'}, 'Время'), h('span',{class:'fi'}, h('input',{class:'in', type:'time', value: hm(L.at||Date.now()), onchange: e => e.target.value && setMeal(date,p,m,{at: atTime(date, e.target.value)})}))),
          h('div',{class:'fld'}, h('span',{class:'fl'}, 'Съедено'), chips([[100,'всё'],[75,'¾'],[50,'½'],[25,'¼']], L.pct||100, v => setMeal(date,p,m,{pct:v})))) : null,
        (L.extra||[]).length ? h('div',{class:'list'}, L.extra.map((x,i) => h('div',{class:'li', style:'cursor:default'}, h('span',{class:'grow small'}, '+ '+x.t), h('span',{class:'tiny muted'}, fmt(x.k,0)+' ккал'+(x.p?' · Б '+fmt(x.p,0):'')),
          h('button',{class:'link tiny', type:'button', onclick: () => { const e = clone(L.extra); e.splice(i,1); setMeal(date,p,m,{extra:e}); }}, 'убрать')))) : null,
        extraForm(date,p,m,L));
    });
    return card(h('div',{class:'row between'}, h('h2',{}, l+' · '+c.times[m]), h('div',{class:'row', style:'gap:4px'}, recs.map(r => h('a',{class:'btn sm', href:'#recipe-'+r}, recName(r))))), ...rows);
  });
  const d = dayDoc(date);
  const note = card(null, text('Заметка дня', d.note, v => { const x = clone(dayDoc(date)); x.date = date; x.note = v || ''; put('days', date, x); }, {area:true, id:'d_note_'+date, ph:'что ели вне меню, самочувствие, изжога'}));
  return frag(head, totals, ...meals, note);
}
function extraForm(date, p, m, L){
  const k = date+p+m; const open = S.ui.extra===k;
  if (!open) return h('button',{class:'link tiny', type:'button', style:'justify-self:start', onclick: () => { S.ui.extra = k; render(); }}, '+ съел(а) что-то другое');
  const t = h('input',{class:'in', type:'text', placeholder:'что съели'}), kk = h('input',{class:'in', type:'text', inputmode:'decimal', placeholder:'ккал'}), pp = h('input',{class:'in', type:'text', inputmode:'decimal', placeholder:'белок, г'});
  return h('div',{class:'grid3'}, h('span',{class:'fi', style:'grid-column:1/-1'}, t), h('span',{class:'fi'}, kk), h('span',{class:'fi'}, pp),
    h('button',{class:'btn sm primary', type:'button', onclick: () => { if (!t.value.trim()) return; S.ui.extra = null; setMeal(date,p,m,{extra:[...(L.extra||[]), {t:t.value.trim(), k:parseNum(kk.value)||0, p:parseNum(pp.value)||0}]}); }}, 'Добавить'));
}


/* ---------- Prep: portion raw meat for the freezer, straight from the menu ---------- */
const MEAT = {thigh:'Бедро куриное (филе)', loin:'Свиная корейка', shoulder:'Свиная лопатка', salmon:'Горбуша, филе', mackerel:'Скумбрия', hake:'Хек', pollock:'Минтай'};
const CUT = {kur_tush:'целые бёдра', kur_syr:'целые бёдра', plov:'кубик 2 см', kur_ovosh:'полоски 1 см', kur_kuk:'кубик 2 см', kur_kap:'кубик 2 см',
  otbivnye:'4 куска по 1,5 см, можно сразу отбить', svin_kap:'кубик 2 см', gulyash:'кубик 2 см', zharkoe:'кубик 2 см', shashlyk:'куски по 4 см',
  gorb_tush:'порционные куски', gorb_smet:'порционные куски'};
const cutOf = id => CUT[id] || (id.startsWith('fish_') ? 'порционные куски' : 'как в рецепте');
function freezerBags(){
  // one bag per dish per cooking evening: what goes in, how to cut, when to move it to the fridge
  const bags = [];
  const order = [6,0,1,2,3,4,5]; // the week's cooking starts on Sunday evening
  for (const wd of order){
    const e = DATA.evenings[String(wd)], tmr = (wd+1)%7;
    const both = (w, m, id) => PERS.reduce((s,p) => s + (DATA.week[w][m][p]||[]).filter(x => x[0]===id).reduce((a,x) => a+x[1], 0), 0);
    const list = [...e.dinner.map(id => [id, both(wd,'d',id), 'ужин '+WD[wd]]), ...e.lunch.map(id => [id, both(tmr,'l',id), 'обед '+WD[tmr]])];
    for (const [id, q, why] of list){
      const r = DATA.raw[id] || {};
      for (const [sid, k] of Object.entries(r)) if (MEAT[sid] && k*q > 1){
        const canned = sid==='salmon_can';
        if (canned) continue;
        bags.push({key: wd+':'+id+':'+sid, sid, g: Math.round(k*q/10)*10, dish: id, why, wd, cut: cutOf(id), out: wd===5 && id==='shashlyk' ? 'в пятницу вечером (в субботу утром — маринад)' : 'накануне вечером ('+WD[(wd+6)%7]+')'});
      }
    }
  }
  return bags;
}
function bagsForThaw(date){ const wdTomorrow = (wdOf(date)+1)%7; return freezerBags().filter(b => b.wd===wdTomorrow || (b.dish==='shashlyk' && b.wd===(wdOf(date)+1)%7)); }
function vPrep(){
  // from Friday on, packing is for the coming week
  const twd = wdOf(today()), wk = twd>=4 ? addDays(today(), 7-twd) : weekKey(today());
  const key = 'prep-'+wk; const doc = get('shop', key) || {packed:{}};
  const upd = fn => { const x = clone(get('shop', key) || {packed:{}}); x.packed = x.packed || {}; fn(x); put('shop', key, x); };
  const bags = freezerBags();
  const byMeat = {}; for (const b of bags) (byMeat[b.sid] = byMeat[b.sid] || []).push(b);
  const packed = bags.filter(b => (doc.packed||{})[b.key]).length;
  const thaw = bagsForThaw(today());
  return frag(
    card(h('div',{class:'row between'}, h('h2',{}, 'Заготовки в морозилку'), h('span',{class:'pill'}, 'неделя с '+dShort(wk))),
      h('div',{class:'small'}, 'После большой закупки разложите мясо по пакетам: один пакет — одно блюдо. Накануне готовки пакет переезжает в холодильник, вечером остаётся только приготовить.'),
      h('div',{class:'kpis'}, stat(packed+'/'+bags.length, 'пакетов готово'), stat(fmt(bags.reduce((s,b)=>s+b.g,0)/1000,1)+' кг', 'мяса и рыбы'), stat(Object.keys(byMeat).length, 'видов')),
      thaw.length ? h('div',{class:'note warn small'}, h('b',{}, 'Сегодня вечером в холодильник: '), thaw.map(b => MEAT[b.sid].toLowerCase()+' '+b.g+' г ('+recName(b.dish)+')').join('; ')) : null),
    ...Object.entries(byMeat).map(([sid, list]) => card(h('div',{class:'row between'}, h('h2',{}, MEAT[sid]), h('span',{class:'pill acc'}, fmt(list.reduce((s,b)=>s+b.g,0)/1000,2)+' кг · '+list.length+' пак.')),
      h('div',{class:'list'}, list.map(b => { const on = !!(doc.packed||{})[b.key];
        return h('div',{class:'shoprow'+(on?' on':'')}, h('div',{class:'row', style:'flex-wrap:nowrap;align-items:flex-start'},
          h('button',{type:'button', class:'ok'+(on?' on':''), 'aria-label': on ? 'Не упаковано' : 'Упаковано', onclick: () => upd(x => { if (x.packed[b.key]) delete x.packed[b.key]; else x.packed[b.key] = Date.now(); })}, '✓'),
          h('div',{class:'grow', style:'display:grid;gap:2px'}, h('span',{class:on?'struck':''}, h('b',{}, b.g+' г'), ' — '+recName(b.dish)), h('span',{class:'tiny muted'}, b.why+' · нарезка: '+b.cut), h('span',{class:'tiny muted'}, 'в холодильник: '+b.out)))); })))),
    card('Ещё можно заготовить', h('ul',{class:'ul small'},
      h('li',{}, 'Лук и морковь для тушёных блюд: нарезать на неделю (≈ 0,5 кг лука и 0,45 кг моркови), разложить по пакетам на одно блюдо. В морозилке до 2 месяцев, кладутся в кастрюлю без разморозки.'),
      h('li',{}, 'Зелень: мелко порубить, плоский пакет. Отламывать нужное, до 3 месяцев.'),
      h('li',{}, 'Сырники: слепить сразу двойную партию, заморозить сырыми на доске, потом в пакет. Жарить без разморозки: +3–4 минуты под крышкой.'),
      h('li',{}, 'Ленивые вареники: нарезанные подушечки заморозить так же. Варить из морозилки 4–5 минут после всплытия.'),
      h('li',{}, 'Отбивные можно отбить и посолить до заморозки, бёдра для тушения — натереть специями. Шашлык мариновать уже после разморозки.'))),
    card('Как замораживать', h('ul',{class:'ul small'},
      h('li',{}, 'Плоский пакет толщиной 1–2 см, воздух выдавить: так мясо быстрее замерзает и за ночь размораживается.'),
      h('li',{}, 'Подписать маркером: блюдо, граммы, дата.'),
      h('li',{}, 'Хранить при −18 °C: курица до 3–4 месяцев, свинина до 4–6, жирная рыба (скумбрия) до 2–3, нежирная до 4–6.'),
      h('li',{}, 'Размораживать в холодильнике на нижней полке, в миске: плоский пакет — 8–12 часов. Срочно — в закрытом пакете в холодной воде, меняя воду каждые 30 минут, около часа.'),
      h('li',{}, 'Повторно не замораживать. Рыбу, купленную замороженной, не перефасовывать с разморозкой — делить, пока она твёрдая, или брать в порционной упаковке.')))
  );
}
/* fish choice card for the Menu tab */
function fishCard(){
  const ch = fishChoice();
  const set = (i, v) => { const f = clone(cfg().fish || {}); f[i] = v; saveCfg({fish: f}); };
  const opts = Object.entries(DATA.fish).map(([k,v]) => [k, v.name]);
  return card('Рыба в меню',
    h('div',{class:'tiny muted'}, 'Если горбуши нет, выберите замену — калории, рецепты и покупки пересчитаются.'),
    ...DATA.slots.map((s,i) => h('div',{class:'fld'}, h('span',{class:'fl'}, s.label+' — '+(s.kind==='smet' ? 'в сметане' : 'тушёная')), chips(opts, ch[i], v => set(i, v)))),
    h('button',{class:'btn sm', type:'button', onclick: () => saveCfg({fish: {0:'mackerel', 1:'hake', 2:'salmon_can'}})}, 'Как советует план: скумбрия · хек · горбуша-консервы'));
}

/* ---------- Menu & recipes ---------- */
function vMenu(){
  const wd = S.ui.menuDay!=null ? S.ui.menuDay : wdOf(today());
  const c = cfg();
  const day = DATA.week[wd];
  const tot = p => MEALS.reduce((s,[m]) => addN(s, (day[m][p]||[]).reduce((a,[id,q]) => addN(a, nut(id,q)), [0,0,0,0])), [0,0,0,0]);
  const meals = MEALS.map(([m,l]) => h('div',{class:'meal'}, h('b',{}, l+' · '+c.times[m]),
    ...PERS.map(p => h('div',{class:'small'}, h('span',{class:'muted'}, c.targets[p].n+': '), itemsTxt(day[m][p]||[])))));
  const ids = Object.keys(DATA.recipes);
  return frag(
    fishCard(),
    card(h('h2',{}, 'Меню недели'), chips(WD.map((d,i) => [i, d]), wd, v => { S.ui.menuDay = v; render(); }, wdOf(today())),
      ...meals,
      h('div',{class:'kpis'}, ...PERS.map(p => { const t = tot(p); return stat(fmt(t[0],0), c.targets[p].n+': ккал · Б '+fmt(t[1],0)); }))),
    card('Рецепты', h('div',{class:'list'}, ids.map(id => h('a',{class:'li', href:'#recipe-'+id, style:'text-decoration:none;color:inherit'},
      h('span',{class:'grow'}, recName(id)), h('span',{class:'tiny muted'}, '≈ '+DATA.recipes[id].t+' мин'))))));
}
const recName = id => DATA.foods[id] ? DATA.foods[id].n : (id==='kasha' ? 'Овсяная каша на молоке' : id);
function usedIn(id){
  const out = [];
  DATA.week.forEach((day,i) => MEALS.forEach(([m,l]) => { const q = PERS.map(p => (day[m][p]||[]).filter(x => x[0]===id).reduce((s,x) => s+x[1],0)); if (q[0]||q[1] || (day[m].rec||[]).includes(id)) out.push({wd:i, m, l, q}); }));
  return out;
}
function vRecipe(id){
  const r = DATA.recipes[id]; if (!r) return card('Рецепт не найден', backBtn('Меню', '#menu'));
  const f = DATA.foods[id], u = f ? (f.u==='шт' ? 'шт' : 'г') : 'г';
  const uses = usedIn(id);
  return frag(
    card(h('div',{class:'row between'}, backBtn('Меню', '#menu'), h('span',{class:'pill'}, '≈ '+r.t+' мин')),
      h('h2',{}, recName(id)),
      f ? h('div',{class:'small muted'}, (u==='шт' ? 'На 1 шт: ' : 'На 100 г: ')+fmt(f.k,0)+' ккал · Б '+fmt(f.p,1)+' / Ж '+fmt(f.f,1)+' / У '+fmt(f.c,1)) : null,
      uses.length ? h('div',{class:'small'}, 'В меню: '+uses.map(x => WD[x.wd]+' '+x.l.toLowerCase()+(x.q[0]||x.q[1] ? ' ('+pname('she')+' '+fmt(x.q[0],0)+', '+pname('he')+' '+fmt(x.q[1],0)+' '+u+')' : '')).join('; ')) : null),
    card('Продукты на двоих', h('ul',{class:'ul'}, r.ing.map(x => h('li',{}, x)))),
    card('Шаги', h('ol',{class:'steps'}, r.steps.map(([t,mins]) => h('li',{}, h('div',{class:'stepline'}, h('span',{}, t), mins ? h('button',{class:'btn sm', type:'button', onclick: () => startTimer(mins*60, recName(id)+': '+shortStep(t))}, '⏱ '+mins+' мин') : null)))),
      h('button',{class:'btn primary', type:'button', onclick: () => startCook({kind:'custom', dishes:[id], label: recName(id)})}, 'Начать готовку этого блюда'))
  );
}
const shortStep = t => t.replace(/^\(.*?\)\s*/,'').split(/[,.—]/)[0].slice(0,40);

/* ---------- Cooking: start → prep products → steps with timers → finish + timer ---------- */
function evPlan(ev){ return DATA.evenings[String(ev)]; }
function evDishes(ev){ const e = evPlan(ev); return [...e.dinner, ...e.lunch, ...e.prep]; }
function estMin(ids){ const ts = ids.map(id => DATA.recipes[id].t); const sum = ts.reduce((a,b)=>a+b,0); return Math.max(Math.max(...ts), Math.round(sum*0.5/5)*5); }
const activeCook = () => all('cooks').find(c => c.status==='active');
function startCook(o){
  const id = today()+'-'+rid();
  const dishes = o.dishes.slice().sort((a,b) => DATA.recipes[b].t - DATA.recipes[a].t);
  put('cooks', id, {date: today(), kind:o.kind, ev:o.ev, label:o.label, dishes, est: estMin(dishes), startedAt: Date.now(), status:'active', stage:'prep', prep:{}, steps:{}});
  wake(true); location.hash = 'cook'; window.scrollTo(0,0);
}
function portionsFor(cook){
  // who eats how much of each cooked dish: dinner tonight, lunch and breakfast tomorrow (evening cooking), or today's meals (single dish)
  const rows = [];
  if (cook.kind==='evening'){
    const ev = cook.ev, e = evPlan(ev), tmr = (ev+1)%7;
    const pick = (wd, m, ids, where) => { for (const id of ids){ const q = PERS.map(p => (DATA.week[wd][m][p]||[]).filter(x => x[0]===id).reduce((s,x)=>s+x[1],0)); if (q[0]||q[1]) rows.push({id, where, q}); } };
    pick(ev, 'd', e.dinner, 'Ужин сейчас'); pick(tmr, 'l', e.lunch, 'Обед завтра — в контейнеры'); pick(tmr, 'b', e.prep, 'Завтрак завтра');
  } else {
    const wd = wdOf(cook.date);
    for (const id of cook.dishes) for (const [m,l] of MEALS){ const q = PERS.map(p => (DATA.week[wd][m][p]||[]).filter(x => x[0]===id).reduce((s,x)=>s+x[1],0)); if (q[0]||q[1]) rows.push({id, where:l, q}); }
  }
  return rows;
}
function vCook(){
  const ac = activeCook();
  if (ac) return cookView(ac._id);
  if (S.ui.openCook && get('cooks', S.ui.openCook)) return cookView(S.ui.openCook);
  const ev = S.ui.ev!=null ? S.ui.ev : wdOf(today());
  const e = evPlan(ev), tmr = (ev+1)%7;
  const dl = ids => h('div',{class:'list'}, ids.map(id => h('a',{class:'li', href:'#recipe-'+id, style:'text-decoration:none;color:inherit'}, h('span',{class:'grow'}, recName(id)), h('span',{class:'tiny muted'}, DATA.recipes[id].t+' мин'))));
  const ids = evDishes(ev);
  const brk = recipesOf([...planItems(today(),'b','she'), ...planItems(today(),'b','he')]).concat(DATA.week[wdOf(today())].b.rec || []);
  const hist = all('cooks').filter(c => c.status==='done').sort((a,b) => b.startedAt - a.startedAt).slice(0, 20);
  return frag(
    card(h('div',{class:'row between'}, h('h2',{}, 'Вечерняя готовка'), h('span',{class:'pill acc'}, '≈ '+minsTxt(estMin(ids)))),
      chips(WD.map((d,i) => [i, d]), ev, v => { S.ui.ev = v; render(); }, wdOf(today())),
      ev===5 ? h('div',{class:'note small'}, 'Суббота: ужин на мангале. Мясо замаринуй утром (6+ часов).') : null,
      h('h3',{}, 'Ужин сегодня ('+WD[ev]+')'), dl(e.dinner),
      h('h3',{}, 'Обед на завтра ('+WD[tmr]+') — в контейнеры'), dl(e.lunch),
      e.prep.length ? frag(h('h3',{}, 'Завтрак на завтра'), dl(e.prep)) : null,
      h('div',{class:'tiny muted'}, 'Сначала подготовка продуктов, потом шаги по блюдам. Самое долгое блюдо стоит первым: пока оно тушится, делай остальные. Таймеры работают одновременно.'),
      h('button',{class:'btn primary big', type:'button', onclick: () => startCook({kind:'evening', ev, dishes: ids, label: 'Вечер '+WD[ev]+': ужин + обед на '+WD[tmr]})}, 'Начать готовку')),
    brk.length ? card('Завтрак сейчас', dl(brk), h('button',{class:'btn', type:'button', onclick: () => startCook({kind:'custom', dishes: brk, label:'Завтрак'})}, 'Начать готовку завтрака')) : null,
    card('История готовки', hist.length ? h('div',{class:'list'}, hist.map(c => { const dur = c.finishedAt ? Math.round((c.finishedAt-c.startedAt)/60000) : null;
      return h('button',{class:'li', type:'button', onclick: () => { S.ui.openCook = c._id; render(); window.scrollTo(0,0); }}, h('span',{class:'grow'}, h('span',{}, c.label), h('span',{class:'tiny muted', style:'display:block'}, dLong(c.date))),
        h('span',{class:'tiny'}, dur!=null ? minsTxt(dur) : '—', c.est ? h('span',{class:'muted'}, ' / план '+c.est) : null)); }))
      : h('div',{class:'empty'}, 'Здесь появятся прошедшие готовки и сколько они заняли.'))
  );
}
function cookView(id){
  const c = get('cooks', id); const done = c.status==='done';
  const upd = fn => { const x = clone(get('cooks', id)); fn(x); put('cooks', id, x); };
  const elapsed = ((done ? c.finishedAt : Date.now()) - c.startedAt)/1000;
  const clock = h('div',{class:'clock'+(done?'':' live'), id:'cookclock', 'data-start': c.startedAt}, hmmss(elapsed));
  const head = card(h('div',{class:'row between'}, h('h2',{}, c.label), h('span',{class:'pill'+(done?' good':' acc')}, done ? 'готово' : 'идёт')),
    clock, h('div',{class:'tiny muted', style:'text-align:center'}, done ? 'Готовка заняла '+minsTxt(elapsed/60)+(c.est ? ' (по плану ≈ '+c.est+' мин)' : '') : 'Идёт готовка · план ≈ '+c.est+' мин'),
    done ? h('button',{class:'btn', type:'button', onclick: () => { S.ui.openCook = null; render(); }}, '← К готовке') : null);
  // stage 1: products
  const prepAll = c.dishes.flatMap(d => DATA.recipes[d].ing.map((t,i) => d+':'+i));
  const prepDone = prepAll.filter(k => c.prep[k]).length;
  const prep = h('details',{class:'card', open: c.stage==='prep' && !done ? true : null},
    h('summary',{}, h('span',{class:'row between', style:'display:inline-flex;width:calc(100% - 20px)'}, h('span',{class:'h2like'}, '1. Подготовка продуктов'), h('span',{class:'pill'+(prepDone===prepAll.length?' good':'')}, prepDone+'/'+prepAll.length))),
    h('div',{class:'tiny muted'}, 'Достань всё, взвесь, разморозь рыбу, помой овощи. Отмечай по мере готовности.'),
    ...c.dishes.map(d => h('div',{class:'meal'}, h('b',{}, recName(d)), ...DATA.recipes[d].ing.map((t,i) => { const k = d+':'+i;
      return tog2(t, !!c.prep[k], v => upd(x => { x.prep[k] = v || undefined; if (!v) delete x.prep[k]; })); }))),
    !done && c.stage==='prep' ? h('button',{class:'btn primary', type:'button', onclick: () => upd(x => { x.stage = 'steps'; x.prepAt = Date.now(); })}, 'Продукты готовы → к шагам') : null);
  // stage 2: steps
  const stepCards = (c.stage==='steps' || done) ? c.dishes.map((d,di) => {
    const r = DATA.recipes[d]; const keys = r.steps.map((s,i) => d+':'+i); const nDone = keys.filter(k => c.steps[k]).length; const cur = keys.findIndex(k => !c.steps[k]);
    return h('div',{class:'ex'+(nDone===keys.length?' done':'')},
      h('div',{class:'exhead'}, h('span',{class:'exn'}, di+1), h('div',{style:'flex:1;min-width:0;display:grid;gap:2px'}, h('h3',{}, recName(d)), h('div',{class:'tiny muted'}, nDone+' из '+keys.length+' шагов · ≈ '+r.t+' мин')), h('a',{class:'tiny', href:'#recipe-'+d}, 'Рецепт')),
      h('div',{class:'list'}, r.steps.map(([t,mins],i) => { const k = keys[i], on = !!c.steps[k];
        return h('div',{class:'step'+(on?' on':'')+(i===cur && !done?' cur':'')},
          h('button',{type:'button', class:'ok'+(on?' on':''), 'aria-label': on ? 'Отменить шаг' : 'Шаг сделан', onclick: () => {
            upd(x => { if (x.steps[k]) delete x.steps[k]; else x.steps[k] = Date.now(); });
          }}, '✓'),
          h('div',{class:'grow small'}, t),
          mins && !done ? h('button',{class:'btn sm', type:'button', onclick: () => startTimer(mins*60, recName(d)+': '+shortStep(t))}, '⏱ '+mins+' мин') : (mins ? h('span',{class:'tiny muted'}, mins+' мин') : null)); })));
  }) : [];
  const allSteps = c.dishes.flatMap(d => DATA.recipes[d].steps.map((s,i) => d+':'+i));
  const left = allSteps.filter(k => !c.steps[k]).length;
  const rows = portionsFor(c);
  const portions = rows.length ? card(done ? 'Разложить порции' : 'Порции (после готовки)', h('div',{class:'tbl'}, h('table',{},
    h('thead',{}, h('tr',{}, h('th',{}, 'Блюдо'), h('th',{}, pname('she')), h('th',{}, pname('he')))),
    h('tbody',{}, rows.map(r => { const u = DATA.foods[r.id] && DATA.foods[r.id].u==='шт' ? ' шт' : ' г'; return h('tr',{}, h('td',{style:'white-space:normal'}, recName(r.id), h('div',{class:'tiny muted'}, r.where)), h('td',{}, fmt(r.q[0],0)+u), h('td',{}, fmt(r.q[1],0)+u)); })))),
    done && c.kind==='evening' ? h('div',{class:'small'}, 'Обед на завтра остуди и убери в холодильник в течение 2 часов. Таймер остывания уже запущен.') : null) : null;
  const foot = card(null,
    done ? null : (c.stage==='steps' ? h('button',{class:'btn primary big', type:'button', onclick: () => {
        upd(x => { x.status = 'done'; x.finishedAt = Date.now(); });
        wake(false); S.ui.openCook = id;
        if (c.kind==='evening') startTimer(30*60, 'Остудить обед и убрать в холодильник');
        window.scrollTo(0,0);
      }}, 'Завершить готовку'+(left ? ' (осталось шагов: '+left+')' : '')) : null),
    text('Заметки', c.notes, v => upd(x => { x.notes = v || ''; }), {area:true, id:'c_notes_'+id, ph:'что изменить в рецепте, сколько реально заняло'}),
    h('div',{class:'row'}, confirmBtn(done ? 'Удалить из истории' : 'Отменить готовку', () => { del('cooks', id); S.ui.openCook = null; wake(false); })));
  return frag(head, done ? portions : null, prep, ...stepCards, done ? null : portions, foot);
}
function tog2(label, on, onSet){ const id = 't_'+rid(); return h('label',{class:'tog big', for:id}, h('input',{type:'checkbox', id, checked:on, onchange: e => onSet(e.target.checked)}), h('span',{class:on?'struck':''}, label)); }
setInterval(() => { const el = document.querySelector('#cookclock.live'); if (el) el.textContent = hmmss((Date.now() - Number(el.dataset.start))/1000); }, 1000);

/* ---------- Shopping list with price tracking ---------- */
function weekKey(date){ const wd = wdOf(date); return wd===6 ? addDays(date, 1) : addDays(date, -wd); }
const BASIS = {'г':['кг',1000], 'мл':['л',1000], 'шт':['шт',1]};
function normUnit(u){ return u==='кг' ? ['г',1000] : u==='л' ? ['мл',1000] : [u,1]; }
function pricesOf(item){ return all('prices').filter(p => p.item===item).sort((a,b) => a.date < b.date ? 1 : a.date > b.date ? -1 : (b.updatedAt||0)-(a.updatedAt||0)); }
function perBasis(p){ const [u] = normUnit(p.u); const amt = p.amt * normUnit(p.u)[1]; const b = BASIS[u]; return b ? {v: p.price/amt*b[1], unit: '₽/'+b[0], u} : null; }
function estCost(it){ const last = pricesOf(it.id)[0]; if (last){ const pb = perBasis(last); if (pb && pb.u===it.u) return {v: pb.v*it.need/BASIS[it.u][1], real:true}; } return {v: it.est, real:false}; }

/* ---------- buy for one day: what gets cooked or eaten raw on that date ---------- */
function dayNeeds(date){
  const wd = wdOf(date), tmr = (wd+1)%7, prev = (wd+6)%7, e = evPlan(wd), why = {};
  const need = {};
  const addDish = (id, q, reason) => { const r = DATA.raw[id]; if (!r || !q) return;
    for (const [sid, k] of Object.entries(r)){ need[sid] = (need[sid]||0) + k*q; (why[sid] = why[sid] || new Set()).add(reason); }
    for (const [sid, v] of Object.entries((DATA.extra||{})[id] || {})){ need[sid] = (need[sid]||0) + v; (why[sid] = why[sid] || new Set()).add(reason); } };
  const both = (w, m, id) => PERS.reduce((s,p) => s + (DATA.week[w][m][p]||[]).filter(x => x[0]===id).reduce((a,x) => a+x[1], 0), 0);
  // evening cooking on this date: dinner tonight, lunch and breakfast prep for tomorrow (salad is cut for tomorrow's lunch too)
  for (const id of e.dinner) addDish(id, both(wd,'d',id), 'ужин');
  const lunchIds = [...e.lunch, ...(both(tmr,'l','salat') ? ['salat'] : [])];
  for (const id of lunchIds) addDish(id, both(tmr,'l',id), 'обед на завтра');
  for (const id of e.prep) addDish(id, both(tmr,'b',id), 'завтрак на завтра');
  // eaten on this date without evening cooking: morning-cooked breakfast and everything raw (bread, kefir, fruit, cottage cheese…)
  const prepYesterday = evPlan(prev).prep;
  for (const [m,l] of MEALS){
    const ids = new Set(PERS.flatMap(p => (DATA.week[wd][m][p]||[]).map(x => x[0])));
    for (const id of ids){
      const cookedEarlier = m==='b' ? prepYesterday.includes(id) : (DATA.recipes[id] && m!=='b');
      if (cookedEarlier) continue;
      if (m!=='b' && id==='salat') continue;
      addDish(id, both(wd,m,id), l.toLowerCase());
    }
    for (const r of (DATA.week[wd][m].rec || [])) if (r==='kasha'){} // oats and milk already counted as raw items
  }
  return {need, why};
}
const PANTRY = new Set(['buckwheat','rice','bulgur','pasta','oats','flour','paste','oil','spices','corn']);
const G_PER_PC = {greens:50, bread:400, bread_w:400};   // day amounts of these come in grams, the week list counts pieces
function qtyFmt(it, q){
  if (G_PER_PC[it.id]){ const g = Math.ceil(q/10)*10, part = q/G_PER_PC[it.id]; return g+' г'+(it.id==='greens' ? '' : ' (≈ '+(part<=0.3 ? '¼' : part<=0.6 ? '½' : fmt(Math.ceil(part*2)/2,1))+' '+(it.id==='bread' ? 'батона' : 'буханки')+')'); }
  if (it.u==='шт'){ const r = it.id==='eggs' ? Math.ceil(q-0.01) : Math.ceil(q*2-0.01)/2; return fmt(r, r%1 ? 1 : 0)+' шт'; }
  const r = q>=50 ? Math.ceil(q/10)*10 : Math.ceil(q);
  return it.u==='мл' ? (r>=1000 ? fmt(r/1000,2)+' л' : r+' мл') : (r>=1000 ? fmt(r/1000,2)+' кг' : r+' г');
}
function costOf(it, q){ if (G_PER_PC[it.id]) q = q/G_PER_PC[it.id]; const last = pricesOf(it.id)[0]; const pb = last && perBasis(last); if (pb && pb.u===it.u) return {v: pb.v*q/BASIS[it.u][1], real:true}; return {v: (it.eu||0)*q, real:false}; }
function vShopDay(date){
  const key = 'day-'+date; const doc = get('shop', key) || {checked:{}};
  const upd = fn => { const x = clone(get('shop', key) || {checked:{}}); fn(x); put('shop', key, x); };
  const {need, why} = dayNeeds(date);
  const items = DATA.shop.filter(it => need[it.id] > 0.01 && it.id!=='spices');
  const buy = items.filter(it => !PANTRY.has(it.id)), pantry = items.filter(it => PANTRY.has(it.id));
  const total = buy.reduce((s,it) => s + costOf(it, need[it.id]).v, 0);
  const bought = buy.filter(it => doc.checked[it.id]).length;
  const wd = wdOf(date), e = evPlan(wd);
  const row = it => { const on = !!doc.checked[it.id]; const c = costOf(it, need[it.id]); const open = S.ui.shopOpen===it.id; const last = pricesOf(it.id)[0]; const pb = last && perBasis(last);
    return h('div',{class:'shoprow'+(on?' on':'')},
      h('div',{class:'row', style:'flex-wrap:nowrap;align-items:flex-start'},
        h('button',{type:'button', class:'ok'+(on?' on':''), 'aria-label': on ? 'Не куплено' : 'Куплено', onclick: () => { upd(x => { if (x.checked[it.id]) delete x.checked[it.id]; else x.checked[it.id] = Date.now(); }); if (!on && !pricesOf(it.id).some(p => p.date===today())) S.ui.shopOpen = it.id; }}, '✓'),
        h('button',{type:'button', class:'grow shopmain', onclick: () => { S.ui.shopOpen = open ? null : it.id; render(); }},
          h('span',{class:on?'struck':''}, it.n+' — ', h('b',{}, qtyFmt(it, need[it.id]))), h('span',{class:'tiny muted', style:'display:block'}, 'для: '+[...why[it.id]].join(', '))),
        h('div',{class:'shopprice'}, pb ? h('span',{class:'small num'}, fmt(pb.v, pb.v<100?1:0)+' '+pb.unit) : null, h('span',{class:'tiny muted'}, (c.real?'≈ ':'~ ')+fmt(c.v,0)+' ₽'))),
      open ? priceForm(it, weekKey(date)) : null); };
  return frag(
    card(h('div',{class:'row between'}, h('h2',{}, 'Закупка на '+(date===today() ? 'сегодня' : date===addDays(today(),1) ? 'завтра' : WD[wd])), h('span',{class:'pill'}, dShort(date)+', '+WD[wd])),
      h('div',{class:'small'}, 'Вечером готовим: '+e.dinner.map(recName).join(', ')+'; на обед завтра: '+e.lunch.map(recName).join(', ')+(e.prep.length ? '; к завтраку: '+e.prep.map(recName).join(', ') : '')+'. Плюс всё, что едим в этот день без готовки: хлеб, кефир, фрукты, творог.'),
      h('div',{class:'kpis'}, stat(bought+'/'+buy.length, 'куплено'), stat(fmt(total,0)+' ₽', 'примерно'), stat(pantry.length, 'проверить дома')),
      h('div',{class:'tiny muted'}, 'Количество — сырой вес на двоих. Сегодняшний обед уже приготовлен вчера вечером, его здесь нет.')),
    card('Купить', buy.length ? h('div',{class:'list'}, buy.map(row)) : h('div',{class:'empty'}, 'На этот день покупать нечего.')),
    pantry.length ? card('Проверить, есть ли дома', h('div',{class:'list'}, pantry.map(it => h('div',{class:'li', style:'cursor:default'}, h('span',{class:'grow'}, it.n), h('b',{class:'small'}, qtyFmt(it, need[it.id])))))) : null
  );
}
function vShop(){
  const mode = S.ui.shopMode || 'week';
  const modeChips = card(null, chips([['week','На неделю'],['today','На сегодня'],['tomorrow','На завтра']], mode, v => { S.ui.shopMode = v; S.ui.shopOpen = null; render(); }));
  if (mode!=='week') return frag(modeChips, vShopDay(mode==='today' ? today() : addDays(today(),1)));
  return frag(modeChips, vShopWeek());
}
function weekNeeds(wk){
  const s = {}; for (let i=0;i<7;i++){ const n = dayNeeds(addDays(wk, i)).need; for (const k in n) s[k] = (s[k]||0) + n[k]; }
  for (const it of DATA.shop){ if (G_PER_PC[it.id] && s[it.id]) s[it.id] = Math.ceil(s[it.id]/G_PER_PC[it.id]); }
  s.spices = 1; if (s.coal) s.coal = Math.ceil(s.coal);
  return s;
}
function vShopWeek(){
  const wk = weekKey(today()); const doc = get('shop', wk) || {checked:{}, extra:[]};
  const upd = fn => { const x = clone(get('shop', wk) || {checked:{}, extra:[]}); fn(x); put('shop', wk, x); };
  const filt = S.ui.shopWhen || 'all';
  const wn = weekNeeds(wk);
  const shopItems = DATA.shop.filter(it => (wn[it.id]||0) > 0.01).map(it => Object.assign({}, it, {need: wn[it.id], est: (it.eu||0)*wn[it.id], buy: it.n.startsWith('Горбуша') || ['mackerel','hake','pollock'].includes(it.id) ? qtyFmt(it, wn[it.id]) : it.buy}));
  const items = shopItems.filter(it => filt==='all' || it.when.includes(filt));
  const cats = [...new Set(items.map(it => it.cat))];
  const bought = shopItems.filter(it => doc.checked[it.id]).length;
  const total = shopItems.reduce((s,it) => s + estCost(it).v, 0), real = shopItems.filter(it => estCost(it).real).length;
  const spent = all('prices').filter(p => p.week===wk).reduce((s,p) => s+p.price, 0);
  const row = it => {
    const on = !!doc.checked[it.id]; const open = S.ui.shopOpen===it.id; const last = pricesOf(it.id)[0]; const pb = last && perBasis(last); const ec = estCost(it);
    return h('div',{class:'shoprow'+(on?' on':'')},
      h('div',{class:'row', style:'flex-wrap:nowrap;align-items:flex-start'},
        h('button',{type:'button', class:'ok'+(on?' on':''), 'aria-label': on ? 'Не куплено' : 'Куплено', onclick: () => { upd(x => { if (x.checked[it.id]) delete x.checked[it.id]; else x.checked[it.id] = Date.now(); }); if (!on && !pricesOf(it.id).some(p => p.week===wk)) S.ui.shopOpen = it.id; }}, '✓'),
        h('button',{type:'button', class:'grow shopmain', onclick: () => { S.ui.shopOpen = open ? null : it.id; render(); }},
          h('span',{class:on?'struck':''}, it.n), h('span',{class:'tiny muted', style:'display:block'}, it.buy+' · '+it.when)),
        h('div',{class:'shopprice'}, pb ? h('span',{class:'small num'}, fmt(pb.v, pb.v<100?1:0)+' '+pb.unit) : null, h('span',{class:'tiny muted'}, (ec.real?'≈ ':'~ ')+fmt(ec.v,0)+' ₽'))),
      open ? priceForm(it, wk) : null);
  };
  return frag(
    card(h('div',{class:'row between'}, h('h2',{}, 'Покупки на неделю'), h('span',{class:'pill'}, 'с '+dShort(wk))),
      h('div',{class:'kpis'}, stat(bought+'/'+shopItems.length, 'куплено'), stat(fmt(total/1000,1)+' т.₽', 'оценка недели'), stat(fmt(spent,0)+' ₽', 'потрачено')),
      h('div',{class:'tiny muted'}, real ? 'Оценка по вашим ценам: '+real+' из '+shopItems.length+' позиций, остальные по средним (~).' : 'Пока оценка по средним ценам (~). Отмечая покупку, вводите цену — оценка станет точной.'),
      chips([['all','Все'],['Вс','Воскресенье'],['Чт','Четверг']], filt, v => { S.ui.shopWhen = v; render(); })),
    ...cats.map(cat => card(cat, h('div',{class:'list'}, items.filter(it => it.cat===cat).map(row)))),
    card('Своё', h('div',{class:'list'}, (doc.extra||[]).map((x,i) => h('div',{class:'shoprow'+(x.done?' on':'')}, h('div',{class:'row', style:'flex-wrap:nowrap'},
      h('button',{type:'button', class:'ok'+(x.done?' on':''), onclick: () => upd(y => { y.extra[i].done = !y.extra[i].done; })}, '✓'), h('span',{class:'grow'+(x.done?' struck':'')}, x.n),
      h('button',{class:'link tiny', type:'button', onclick: () => upd(y => { y.extra.splice(i,1); })}, 'убрать'))))),
      (() => { const inp = h('input',{class:'in', type:'text', placeholder:'например, губки для посуды'}); const add = () => { const v = inp.value.trim(); if (v) upd(y => { y.extra = y.extra||[]; y.extra.push({n:v, done:false}); }); };
        inp.addEventListener('keydown', e => { if (e.key==='Enter') add(); });
        return h('div',{class:'fieldrow'}, h('span',{class:'fi'}, inp), h('button',{class:'btn', type:'button', onclick: add}, 'Добавить')); })()),
    card('Цены', h('div',{class:'small muted'}, 'Цена сохраняется в пересчёте на килограмм, литр или штуку, поэтому разные упаковки можно сравнивать. Нажмите на продукт, чтобы увидеть историю цен.'))
  );
}
function priceForm(it, wk){
  const hist = pricesOf(it.id);
  const defU = it.u==='г' ? 'г' : it.u==='мл' ? 'мл' : 'шт';
  const pr = h('input',{class:'in', type:'text', inputmode:'decimal', placeholder:'₽'}), am = h('input',{class:'in', type:'text', inputmode:'decimal', placeholder:'сколько'});
  const un = h('select',{class:'in unit'}, ['г','кг','шт','мл','л'].map(u => h('option',{value:u, selected: u===defU ? true : null}, u)));
  const st = h('input',{class:'in', type:'text', placeholder:'магазин (необязательно)', value: S.ui.lastStore || ''});
  const save = () => { const price = parseNum(pr.value), amt = parseNum(am.value); if (!price || !amt) { am.focus(); return; } S.ui.lastStore = st.value.trim(); put('prices', rid()+rid(), {item: it.id, price, amt, u: un.value, store: st.value.trim(), date: today(), week: wk}); };
  const vals = hist.map(perBasis).filter(Boolean);
  const mn = vals.length ? Math.min(...vals.map(v => v.v)) : null, av = vals.length ? avg(vals.map(v => v.v)) : null;
  const chg = vals.length > 1 ? (vals[0].v/vals[1].v - 1)*100 : null;
  return h('div',{class:'pricebox'},
    h('div',{class:'grid2'}, h('label',{class:'fld'}, h('span',{class:'fl'}, 'Заплатили'), h('span',{class:'fi'}, pr, h('span',{class:'fu'}, '₽'))),
      h('label',{class:'fld'}, h('span',{class:'fl'}, 'За количество'), h('span',{class:'fi'}, am, un))),
    h('div',{class:'fieldrow'}, h('span',{class:'fi'}, st), h('button',{class:'btn primary', type:'button', onclick: save}, 'Сохранить цену')),
    vals.length ? h('div',{class:'row small'}, h('span',{}, 'Сейчас: ', h('b',{}, fmt(vals[0].v, vals[0].v<100?1:0)+' '+vals[0].unit)), chg!=null ? h('span',{class:'pill '+(chg>0.5?'bad':chg<-0.5?'good':'')}, (chg>0?'+':'')+fmt(chg,0)+'%') : null,
      h('span',{class:'muted'}, 'мин '+fmt(mn, mn<100?1:0)+' · средн. '+fmt(av, av<100?1:0))) : null,
    hist.length ? h('div',{class:'tbl'}, h('table',{}, h('thead',{}, h('tr',{}, h('th',{}, 'Дата'), h('th',{}, 'Цена'), h('th',{}, 'За ед.'), h('th',{}, ''))),
      h('tbody',{}, hist.slice(0,12).map(p => { const pb = perBasis(p); return h('tr',{}, h('td',{}, dShort(p.date)+(p.store?' · '+p.store:'')), h('td',{}, fmt(p.price,0)+' ₽ / '+fmt(p.amt,0)+' '+p.u), h('td',{}, pb ? fmt(pb.v, pb.v<100?1:0)+' '+pb.unit : '—'),
        h('td',{}, h('button',{class:'link tiny', type:'button', onclick: () => del('prices', p._id)}, '✕'))); })))) : h('div',{class:'tiny muted'}, 'Цен ещё нет. Пример: 389 ₽ за 1,3 кг → 299 ₽/кг.'));
}

/* ---------- More: settings, backup ---------- */
function importBlock(label){
  const ta = h('textarea',{class:'in', placeholder:'вставь сюда скопированный текст', style:'min-height:70px;background:var(--sunk);border:1px solid var(--line);border-radius:8px'});
  const msg = h('div',{class:'tiny muted'});
  return h('div',{style:'display:grid;gap:6px'}, ta, h('div',{class:'row'}, h('button',{class:'btn', type:'button', onclick: () => { try { const k = importTxt(ta.value); msg.textContent = 'Перенесено записей: '+k; ta.value = ''; } catch(e){ msg.textContent = 'Не похоже на копию дневника питания.'; } }}, label)), msg);
}
async function copyOut(btn){
  const txt = exportTxt();
  try { await navigator.clipboard.writeText(txt); btn.textContent = 'Скопировано'; lsSet(LS_EXPORT, Date.now()); updateSync(); }
  catch(err){ const ta = $('#exp'); ta.value = txt; ta.hidden = false; ta.focus(); ta.select(); btn.textContent = 'Выдели и скопируй текст ниже'; lsSet(LS_EXPORT, Date.now()); }
}
function vMore(){
  const c = cfg();
  const svTime = m => e => { const t = clone(cfg().times); t[m] = e.target.value || DEFAULT_TIMES[m]; saveCfg({times: t}); };
  const svT = (p,k) => v => { const t = clone((get('config','main')||{}).targets || {}); t[p] = Object.assign({}, t[p]||{}); if (v==null) delete t[p][k]; else t[p][k] = v; saveCfg({targets: t}); };
  const n = Object.keys(S.outbox).length;
  return frag(
    card('Время приёмов пищи', h('div',{class:'grid2'}, MEALS.map(([m,l]) => h('label',{class:'fld'}, h('span',{class:'fl'}, l), h('span',{class:'fi'}, h('input',{class:'in', type:'time', value: c.times[m], onchange: svTime(m)}))))),
      h('div',{class:'tiny muted'}, 'Ужин — за 2,5–3 часа до сна: так меньше изжоги.')),
    card('Цели', ...PERS.map(p => { const T = c.targets[p]; return h('div',{style:'display:grid;gap:6px'},
      text('Имя', T.n, v => svT(p,'n')(v), {id:'t_n_'+p}),
      h('div',{class:'grid2'}, num('Калории', T.kcal, svT(p,'kcal'), {unit:'ккал', int:true, id:'t_k_'+p}), num('Белок', T.p, svT(p,'p'), {unit:'г', int:true, id:'t_p_'+p}))); })),
    gistCard(),
    card(PWA ? 'Копия данных' : 'Синхронизация и копия',
      h('div',{class:'small'}, PWA ? 'Записи хранятся только на этом телефоне. Делайте копию раз в неделю: если телефон сбросится, её можно вставить обратно.'
        : (S.dbState==='on' ? 'Записи хранятся в облаке и на этом устройстве. ' : 'Облако сейчас недоступно, записи только на этом устройстве. ') + (n ? 'Ждут отправки: '+n+'.' : 'Всё отправлено.')),
      h('div',{class:'row'}, h('button',{class:'btn primary', type:'button', onclick: e => copyOut(e.target)}, 'Скопировать все данные'), !PWA ? h('button',{class:'btn', type:'button', onclick: () => { S.syncErr = null; flush(); }}, 'Отправить сейчас') : null),
      h('textarea',{id:'exp', class:'in', hidden:true, style:'min-height:100px;background:var(--sunk);border:1px solid var(--line);border-radius:8px', readonly:true}),
      importBlock('Вставить копию')),
    card('Об этом дневнике', h('div',{class:'small'}, 'Меню, рецепты и список покупок собраны по плану питания на двоих: она — плавный набор веса, он — снижение жира с сохранением мышц. Готовка на варочной панели, в субботу мангал.'),
      h('div',{class:'tiny muted'}, 'Это не медицинская рекомендация. Дефицит железа и витамина D лечит врач по анализам.')));
}

/* ---------- tabs, router, render ---------- */
const ICONS = {
  today:'<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg>',
  cook:'<svg viewBox="0 0 24 24"><path d="M4 10h16v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/><path d="M2 10h20M9 6c0-1 1-1 1-2M14 6c0-1 1-1 1-2"/></svg>',
  menu:'<svg viewBox="0 0 24 24"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/></svg>',
  prep:'<svg viewBox="0 0 24 24"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5"/></svg>',
  shop:'<svg viewBox="0 0 24 24"><path d="M3 4h2l2.5 11h11L21 7H6.2"/><circle cx="9" cy="19" r="1.4"/><circle cx="17" cy="19" r="1.4"/></svg>',
  more:'<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>'
};
const TABS = [['today','Сегодня'],['cook','Готовка'],['menu','Меню'],['shop','Покупки'],['prep','Заготовки'],['more','Ещё']];
function renderTabs(){
  const cur = S.view==='recipe' ? 'menu' : S.view;
  $('#tabs').replaceChildren(...TABS.map(([k,l]) => { const a = h('a',{href:'#'+k, 'aria-current': cur===k ? 'page' : null}); a.innerHTML = ICONS[k]; a.append(h('span',{}, l)); return a; }));
}
const VIEWS = {today:vToday, cook:vCook, menu:vMenu, shop:vShop, prep:vPrep, more:vMore, recipe: () => vRecipe(S.arg)};
function route(){ const k = (location.hash||'').slice(1); if (k.startsWith('recipe-')){ S.view = 'recipe'; S.arg = k.slice(7); } else S.view = VIEWS[k] ? k : 'today'; render(); }
function render(){
  S.pendingRender = false; applyFish();
  const app = $('#app'); let view;
  try { view = VIEWS[S.view](); } catch(e){ console.error(e); view = h('div',{class:'note bad'}, 'Ошибка на экране: '+(e && e.message)+'. Записи не потеряны.'); }
  const y = window.scrollY; app.replaceChildren(view); window.scrollTo(0, y);
  renderTabs();
  const ac = activeCook();
  $('#hdrsub').textContent = (ac ? 'идёт готовка · ' : '') + WD_LONG[wdOf(today())] + ', ' + dShort(today());
}
const isTyping = () => { const a = document.activeElement; return a && $('#app').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type!=='checkbox'; };
function scheduleRender(){ S.pendingRender = true; clearTimeout(S.rt); S.rt = setTimeout(flushRender, 0); }
function flushRender(){ if (S.pendingRender && !isTyping() && !S.pointerDown) render(); }
$('#app').addEventListener('focusout', () => { if (S.pendingRender) setTimeout(flushRender, 30); });
document.addEventListener('pointerdown', () => { S.pointerDown = true; }, true);
const releasePtr = () => setTimeout(() => { S.pointerDown = false; flushRender(); }, 60);
document.addEventListener('pointerup', releasePtr, true);
document.addEventListener('pointercancel', releasePtr, true);
$('#sync').addEventListener('click', () => { location.hash = 'more'; });
window.addEventListener('hashchange', () => { route(); window.scrollTo(0,0); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState==='visible'){ flush(); if (S.viewDate < today() && !S.ui.pinnedDate) S.viewDate = today(); scheduleRender(); } });
setInterval(() => { if (S.view==='today' && !isTyping()) scheduleRender(); }, 60000);

loadLocal();
if (activeCook()) wantWake = true;
route(); updateSync(); tickT(true);
connect();
gistSync();
if (PWA){ try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch(e){}
  if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('sw.js').catch(() => {}); }
