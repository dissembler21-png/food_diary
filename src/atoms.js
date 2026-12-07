function card(title, ...kids){ return h('section',{class:'card'}, title ? (typeof title==='string' ? h('h2',{},title) : title) : null, ...kids); }
function num(label, val, onSave, o={}){
  const id = 'f_' + (o.id || label).replace(/[^\wа-яё]/gi,'_');
  const inp = h('input',{id, class:'in', type:'text', inputmode: o.int ? 'numeric' : 'decimal', autocomplete:'off', value: fmtIn(val), placeholder: o.ph || '',
    onchange: e => { const v = parseNum(e.target.value); onSave(v); }});
  return h('label',{class:'fld', for:id}, label ? h('span',{class:'fl'}, label) : null, h('span',{class:'fi'}, inp, o.unit ? h('span',{class:'fu'}, o.unit) : null));
}
function text(label, val, onSave, o={}){
  const id = 'f_' + (o.id || label).replace(/[^\wа-яё]/gi,'_');
  const inp = o.area ? h('textarea',{id, class:'in', placeholder:o.ph||'', onchange: e => onSave(e.target.value.trim() || null)}) : h('input',{id, class:'in', type:'text', placeholder:o.ph||'', onchange: e => onSave(e.target.value.trim() || null)});
  inp.value = val || '';
  return h('label',{class:'fld', for:id}, label ? h('span',{class:'fl'}, label) : null, h('span',{class:'fi'}, inp));
}
function scale(label, val, min, max, onSave, hint){
  return h('div',{class:'fld'}, h('span',{class:'fl'}, label, hint ? ' · '+hint : ''),
    h('div',{class:'scale', style:'--n:'+(max-min+1), role:'group', 'aria-label':label}, range(min,max).map(n => h('button',{type:'button', class:'sc'+(val===n?' on':''), 'aria-pressed': String(val===n), onclick: () => onSave(val===n ? null : n)}, n))));
}
function chips(opts, val, onPick, sug){ return h('div',{class:'chips'}, opts.map(o => { const [v,l] = Array.isArray(o) ? o : [o,o]; return h('button',{type:'button', class:'chip'+(v===val?' on':'')+(v===sug?' sug':''), 'aria-pressed':String(v===val), onclick: () => onPick(v)}, l); })); }
function tog(label, on, onSet){ const id = 't_'+label.replace(/[^\wа-яё]/gi,'_'); return h('label',{class:'tog', for:id}, h('input',{type:'checkbox', id, checked:on, onchange: e => onSet(e.target.checked)}), label); }
function stat(v, l){ return h('div',{class:'stat'}, h('b',{}, v), h('span',{}, l)); }
function dateNav(){
  const d = S.viewDate, t = today();
  return h('div',{class:'datenav'},
    h('button',{class:'btn sm', type:'button', 'aria-label':'Предыдущий день', onclick: () => { S.viewDate = addDays(d,-1); render(); }}, '‹'),
    h('button',{class:'d link', type:'button', style:'text-decoration:none;color:inherit', onclick: () => { S.viewDate = t; render(); }}, d===t ? 'Сегодня, '+dShort(d) : dLong(d)),
    h('button',{class:'btn sm', type:'button', 'aria-label':'Следующий день', onclick: () => { S.viewDate = addDays(d,1); render(); }}, '›'));
}
function confirmBtn(label, onYes){
  const b = h('button',{class:'btn sm danger', type:'button'}, label);
  b.addEventListener('click', () => { if (b.dataset.arm){ onYes(); } else { b.dataset.arm = '1'; b.textContent = 'Точно? Нажми ещё раз'; setTimeout(() => { if (b.isConnected){ delete b.dataset.arm; b.textContent = label; } }, 4000); } });
  return b;
}
