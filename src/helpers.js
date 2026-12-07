/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
function h(tag, props, ...kids){
  const el = document.createElement(tag); let val;
  if (props) for (const [k,v] of Object.entries(props)){
    if (v==null || v===false) continue;
    if (k==='class') el.className = v;
    else if (k==='style') el.style.cssText = v;
    else if (k==='value') val = v;
    else if (k==='checked') el.checked = !!v;
    else if (k.startsWith('on') && typeof v==='function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v===true ? '' : v);
  }
  for (const c of kids.flat(9)){ if (c==null || c===false) continue; el.append(c.nodeType ? c : String(c)); }
  if (val!==undefined) el.value = val;
  return el;
}
const frag = (...k) => h('div',{style:'display:contents'},...k);
const clone = o => o==null ? o : JSON.parse(JSON.stringify(o));
const isNum = v => typeof v==='number' && isFinite(v);
const r1 = n => Math.round(n*10)/10;
const fmt = (n, d=1) => !isNum(n) ? '—' : String(Math.round(n*10**d)/10**d).replace('.',',');
const fmtIn = n => n==null ? '' : String(n).replace('.',',');
const parseNum = s => { if (s==null) return null; s = String(s).trim().replace(',','.').replace(/\s/g,''); if (s==='') return null; const n = Number(s); return isFinite(n) ? n : null; };
const iso = d => { const z = new Date(d); return z.getFullYear()+'-'+String(z.getMonth()+1).padStart(2,'0')+'-'+String(z.getDate()).padStart(2,'0'); };
const parseISO = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y,m-1,d); };
const addDays = (s,n) => { const d = parseISO(s); d.setDate(d.getDate()+n); return iso(d); };
const diffDays = (a,b) => Math.round((parseISO(a)-parseISO(b))/864e5);
const today = () => iso(new Date());
const dShort = s => parseISO(s).toLocaleDateString('ru-RU',{day:'numeric',month:'short'}).replace('.','');
const dLong = s => parseISO(s).toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long'});
const mmss = sec => { sec = Math.max(0, Math.round(sec)); const m = Math.floor(sec/60), s = sec%60; return m+':'+String(s).padStart(2,'0'); };
const hmmss = sec => { sec = Math.max(0, Math.floor(sec)); const hh = Math.floor(sec/3600); return hh ? hh+':'+mmss(sec%3600).padStart(5,'0') : mmss(sec); };
const rid = () => Math.random().toString(36).slice(2,8);
const range = (a,b) => Array.from({length:b-a+1},(_,i)=>a+i);
const avg = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : null;
const plural = (n, a, b, c) => { n = Math.abs(n)%100; const n1 = n%10; if (n>10&&n<20) return c; if (n1>1&&n1<5) return b; if (n1===1) return a; return c; };

