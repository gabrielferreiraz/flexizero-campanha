'use strict';
/* FlexiZero: front-end. O caminho da URL escolhe a tela:
   /i/CODIGO  associado   |  /consultor  consultor  |  /gestao  gestor e financeiro  |  /sair  exclusao de quem foi indicado */

const enc = encodeURIComponent;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const brl = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const ico = (n) => `<svg class="i"><use href="#i-${n}"/></svg>`;
const ini = (n) => n.trim().split(/\s+/).slice(0, 2).map((x) => Array.from(x)[0] || '').join('').toUpperCase();
/* Uma linha de lista colada: acha o celular (aceita nome terminando em número, como "Ana 2 67 98111-2222") e usa o resto como nome. */
function lerLinha(linha) {
  const m = linha.match(/\+?\(?\d[\d\s().-]{8,}\d/); if (!m) return null;
  let num = m[0]; let resto = linha.replace(num, ' ');
  const dig = (t) => t.replace(/\D/g, '').length;
  const limite = (t) => (t.replace(/\D/g, '').startsWith('55') && dig(t) >= 12 ? 13 : 11);
  while (dig(num) > limite(num) && num.length > 1) { resto += ' ' + num[0]; num = num.slice(1); }
  const nome = resto.replace(/[,;:|\t-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return { nome, telefone: num.trim() };
}
const primeiro = (n) => String(n || '').trim().split(/\s+/)[0];
const mesNome = (iso) => { const [y, m] = iso.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long' }); };
const mesAno = (iso) => { const [y, m] = iso.split('-').map(Number); const t = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).replace(' de ', ' · '); return t.charAt(0).toUpperCase() + t.slice(1); };
const fmtTel = (t) => { const d = String(t).replace(/^55/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d; };
const horas = (iso) => (Date.now() - new Date(iso).getTime()) / 36e5;
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 6e4);
  if (m < 60) return `há ${Math.max(m, 1)} min`;
  const h = Math.round(m / 60);
  return h < 24 ? `há ${h} h` : `há ${Math.round(h / 24)} d`;
}

let toastT;
function toast(msg) {
  const e = $('#toast'); e.textContent = msg; e.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 2600);
}

async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    const e = new Error('Sem conexão. Confira a internet e tente de novo.'); e.status = 0; throw e;
  }
  let j = null; try { j = await r.json(); } catch { /* sem corpo */ }
  if (!r.ok) { const e = new Error(j?.erro || 'Algo deu errado. Tente de novo.'); e.status = r.status; e.codigo = j?.codigo; e.dados = j; throw e; }
  return j;
}

function mostrar(id) { ['m-login', 'm-x', 'm-s', 'm-a', 'm-c', 'm-g'].forEach((s) => $('#' + s).classList.toggle('hide', s !== id)); document.body.dataset.tela = id; window.scrollTo(0, 0); }
/* mascara de celular (11 digitos) para qualquer campo */
function maskTel(el) { if (!el) return; el.addEventListener('input', (e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 11); e.target.value = d.length > 7 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d; }); }

/* ---------- folhas de pergunta e escolha (usam #stSheet) ---------- */
/* gavetas: foco, Esc, fundo inerte e retorno do foco (acessibilidade) */
let focoAntes = null;
function trava(on) { const ph = document.getElementById('phone'); if (ph) ph.inert = on; }
function abrirSt(focar) {
  focoAntes = document.activeElement; $('#stSheet').classList.remove('hide'); trava(true);
  setTimeout(() => { const f = focar ? $(focar) : $('#stBox button, #stBox input'); if (f) f.focus(); }, 60);
}
function fechaSt() { $('#stSheet').classList.add('hide'); trava(false); if (focoAntes && focoAntes.focus) focoAntes.focus(); focoAntes = null; }
document.addEventListener('keydown', (e) => {
  const st = !$('#stSheet').classList.contains('hide'); const sh = $('#sheet').classList.contains('open');
  if (e.key === 'Escape') { if (st) { e.preventDefault(); const n = $('#stNo'); if (n) n.click(); else fechaSt(); } else if (sh) { e.preventDefault(); $('#shX').click(); } return; }
  if (e.key !== 'Tab' || (!st && !sh)) return;
  const raiz = st ? $('#stBox') : $('#sheet'); // mantem o Tab dentro da gaveta aberta
  const fs = [...raiz.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea,select,summary,a[href]')].filter((x) => x.offsetParent !== null);
  if (!fs.length) return; const a = fs[0]; const z = fs[fs.length - 1];
  if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
});
$('#stSheet').addEventListener('click', (e) => { if (e.target.id === 'stSheet') fechaSt(); });

function perguntar({ titulo, texto, rotulo, tipo = 'text', placeholder = '', valorInicial = '', confirmar = 'Confirmar' }) {
  return new Promise((ok) => {
    $('#stBox').innerHTML = `<h4 id="stT">${esc(titulo)}</h4>${texto ? `<p>${esc(texto)}</p>` : ''}
      <label class="hint" for="stIn">${esc(rotulo)}</label>
      <input class="in" id="stIn" type="${tipo}" ${tipo === 'number' ? 'inputmode="decimal" step="0.01" min="0"' : ''} placeholder="${esc(placeholder)}" value="${esc(valorInicial)}" autocomplete="off">
      <div class="err hide" id="stErr"></div>
      <button class="btn or" id="stOk" style="margin-top:6px">${esc(confirmar)}</button>
      <button class="o" id="stNo" style="justify-content:center">Cancelar</button>`;
    abrirSt('#stIn');
    const fim = (v) => { fechaSt(); ok(v); };
    $('#stNo').onclick = () => fim(null);
    $('#stOk').onclick = () => {
      const v = $('#stIn').value.trim().replace(',', '.');
      if (!v) { $('#stErr').textContent = 'Preencha o campo.'; $('#stErr').classList.remove('hide'); return; }
      fim(tipo === 'number' ? Number(v) : v);
    };
  });
}

function escolher({ titulo, texto, opcoes }) {
  return new Promise((ok) => {
    $('#stBox').innerHTML = `<h4 id="stT">${esc(titulo)}</h4>${texto ? `<p>${esc(texto)}</p>` : ''}` +
      opcoes.map((o, i) => `<button class="o ${o.perigo ? 'dg' : ''}" data-i="${i}">${esc(o.rotulo)}</button>`).join('') +
      `<button class="o" id="stNo" style="justify-content:center">Cancelar</button>`;
    abrirSt();
    $$('#stBox [data-i]').forEach((b) => (b.onclick = () => { fechaSt(); ok(opcoes[+b.dataset.i].valor); }));
    $('#stNo').onclick = () => { fechaSt(); ok(null); };
  });
}

/* =====================================================================
   ASSOCIADO
   ===================================================================== */
async function initAssociado(opts) {
  const nacional = (raw) => {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
    if (d.length === 10 && /^[6-9]/.test(d[2])) d = d.slice(0, 2) + '9' + d.slice(2);
    return d;
  };
  const celularOk = (d) => /^[1-9][1-9]9\d{8}$/.test(d) && !/^(\d)\1+$/.test(d.slice(2));
  const fmt = (d) => (d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d);

  // opts.code: link pessoal do associado | opts.consultor: link do consultor ('geral' ou codigo)
  let cred = opts.code || null; let info = null; let MAX = 20;
  const LS = 'fz_eu'; // { token, nome } de quem ja se identificou neste aparelho
  const lerEu = () => { try { return JSON.parse(localStorage.getItem(LS)); } catch { return null; } };
  try {
    if (opts.consultor) {
      const c = await api('GET', `/api/public/c/${enc(opts.consultor)}`);
      MAX = c.maxPorEnvio || 20;
      const eu = lerEu();
      if (eu?.token) { try { info = await api('GET', `/api/public/associado/${enc(eu.token)}`); info.nome = info.nome || eu.nome; cred = eu.token; } catch { localStorage.removeItem(LS); } }
    } else {
      info = await api('GET', `/api/public/associado/${enc(cred)}`); MAX = info.maxPorEnvio || 20;
    }
  } catch (e) { $('#xMsg').textContent = e.message; mostrar('m-x'); return; }
  mostrar('m-a');
  const saudacao = () => { $('#hi').innerHTML = (info ? `${esc(info.nome)}, para` : 'Para') + ' cada indicado que fechar, você ganha <b>10% de desconto</b> em uma mensalidade.'; };
  saudacao();

  /* simulador */
  const proxMes = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString('pt-BR', { month: 'long' });
  $('#mesNome').textContent = proxMes; $('#okMes').textContent = proxMes;
  $('#bars').innerHTML = '<i></i>'.repeat(10);
  const calc = () => {
    const m = +$('#sMens').value, n = +$('#sInd').value, d = Math.min(1, n * 0.1) * m;
    $('#oMens').textContent = brl(m).replace(',00', ''); $('#oInd').textContent = n;
    [...$('#bars').children].forEach((b, i) => b.classList.toggle('on', i < n));
    $('#rOld').textContent = brl(m); $('#rNew').textContent = brl(m - d);
    $('#rSv').textContent = n === 0 ? 'Indique para começar a economizar' : n >= 10 ? 'Mensalidade zerada' : `Você economiza ${brl(d)}`;
  };
  $('#sMens').oninput = calc; $('#sInd').oninput = calc; calc();

  /* abas */
  const aba = (t) => {
    $('#a-home').classList.toggle('hide', t !== 'home'); $('#a-mine').classList.toggle('hide', t !== 'mine');
    $$('#dockA .tab').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    window.scrollTo(0, 0); if (t === 'mine') carregarMeus();
  };
  $$('#dockA .tab').forEach((b) => (b.onclick = () => aba(b.dataset.t)));

  async function carregarMeus() {
    if (!cred) { $('#aStat').innerHTML = ''; $('#aPrize').innerHTML = '<small>Seu desconto</small><b>Indique para começar</b><small>Você se identifica uma vez só</small>'; $('#aList').innerHTML = '<div class="empty">Quando você indicar, os seus indicados aparecem aqui.</div>'; return; }
    $('#aList').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
    try {
      const d = await api('GET', `/api/public/associado/${enc(cred)}/indicados`);
      const emConversa = d.indicados.filter((x) => ['contatado', 'negociacao'].includes(x.status)).length;
      $('#aStat').innerHTML = `<div><b>${d.indicados.length}</b><span>Indicados</span></div><div><b>${emConversa}</b><span>Em conversa</span></div><div class="hot"><b>${d.fechadas}</b><span>Fecharam</span></div>`;
      const mes = mesNome(d.competencia);
      $('#aPrize').innerHTML = d.fechadas
        ? `<small>Seu desconto em ${esc(mes)}</small><b>${d.valorPrevisto ? brl(d.valorPrevisto) : '10% por indicado que fechou'}</b><small>Sujeito à confirmação do financeiro</small>`
        : `<small>Seu desconto em ${esc(mes)}</small><b>Indique mais para começar</b><small>Cada indicado que fechar vale 10%</small>`;
      const bd = $('#aBadge'); bd.textContent = d.indicados.length; bd.classList.toggle('hide', !d.indicados.length);
      $('#aList').innerHTML = d.indicados.length
        ? d.indicados.map((l) => `<div class="card ${l.status === 'fechou' ? 'won' : ''}"><div class="hd"><div><h3>${esc(l.nome)}</h3><div class="mt">Indicado ${ago(l.criadoEm)}</div></div><span class="pill ${l.status === 'fechou' ? 'g' : ''}">${esc(l.rotulo)}</span></div></div>`).join('')
        : '<div class="empty">Você ainda não indicou ninguém.<br>Toque em <b>Indicar</b> e comece por 3 pessoas.</div>';
    } catch (e) { $('#aList').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }

  /* fluxo de indicação */
  const RASCUNHO = () => `fz_rascunho_${String(cred || 'novo').slice(0, 10)}`;
  let sel = []; let enviando = false; let chave = '';
  try { sel = (JSON.parse(localStorage.getItem(RASCUNHO())) || []).slice(0, MAX); } catch { sel = []; }
  const salvaRascunho = () => { try { sel.length ? localStorage.setItem(RASCUNHO(), JSON.stringify(sel)) : localStorage.removeItem(RASCUNHO()); } catch { /* sem storage */ } };

  const temAgenda = 'contacts' in navigator && 'ContactsManager' in window;
  const demo = new URLSearchParams(location.search).has('demo');
  if (temAgenda) $('#pick').classList.remove('hide');
  else { $('#noPick').classList.remove('hide'); if (demo) $('#sim').classList.remove('hide'); }

  const telMask = (el) => { el.oninput = (e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 11); e.target.value = d.length > 7 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d; }; };
  const mostrarLista = () => {
    $('#shId').classList.add('hide'); $('#shForm').classList.remove('hide'); $('#shDone').classList.add('hide'); $('#shFoot').classList.remove('hide');
    $('#shT').innerHTML = 'Quem você<br>vai indicar?';
    const eu = $('#comoEu');
    if (opts.consultor && info) { eu.innerHTML = `Indicando como <b>${esc(info.nome)}</b>. <a href="#" id="naoSou" style="color:var(--navy);font-weight:800">Não sou eu</a>`; eu.classList.remove('hide'); $('#naoSou').onclick = (ev) => { ev.preventDefault(); localStorage.removeItem(LS); Object.keys(localStorage).filter((k) => k.startsWith('fz_rascunho')).forEach((k) => localStorage.removeItem(k)); location.reload(); }; }
    else eu.classList.add('hide');
    render();
  };
  const abrir = () => {
    chave = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    focoAntes = document.activeElement; $('#sheet').classList.add('open'); document.body.style.overflow = 'hidden'; trava(true); setTimeout(() => $('#shT').focus(), 340);
    if (cred) mostrarLista();
    else { $('#shForm').classList.add('hide'); $('#shDone').classList.add('hide'); $('#shFoot').classList.add('hide'); $('#shId').classList.remove('hide'); $('#shT').innerHTML = 'Quem está<br>indicando?'; setTimeout(() => $('#idNome').focus(), 350); }
  };
  telMask($('#idTel'));
  $('#fId').onsubmit = async (ev) => {
    ev.preventDefault(); $('#idErr').classList.add('hide'); $('#idGo').disabled = true;
    try {
      const r = await api('POST', `/api/public/c/${enc(opts.consultor)}/identificar`, { nome: $('#idNome').value, telefone: $('#idTel').value });
      try { localStorage.setItem(LS, JSON.stringify({ token: r.token, nome: r.nome })); } catch { /* sem storage */ }
      cred = r.token; info = { nome: r.nome, forte: false }; saudacao(); mostrarLista(); carregarMeus();
    } catch (e) { $('#idErr').textContent = e.message; $('#idErr').classList.remove('hide'); }
    finally { $('#idGo').disabled = false; }
  };
  const fechar = () => { $('#sheet').classList.remove('open'); document.body.style.overflow = ''; trava(false); if (focoAntes && focoAntes.focus) focoAntes.focus(); focoAntes = null; };
  $$('[data-open]').forEach((b) => (b.onclick = abrir)); $('#shX').onclick = fechar;

  const erro = (t) => { const e = $('#err'); if (!t) { e.classList.add('hide'); return; } e.textContent = t; e.classList.remove('hide'); };
  const add = (nome, raw) => {
    nome = (nome || '').trim().slice(0, 80); const t = nacional(raw);
    if (!nome) return 'Falta o nome da pessoa.';
    if (!celularOk(t)) return `O número de ${nome} está incompleto. Use DDD e celular, como (67) 99999-9999.`;
    if (sel.some((x) => x.tel === t)) return `${nome} já está na sua lista.`;
    if (sel.length >= MAX) return `O máximo é ${MAX} indicações por envio.`;
    sel.push({ nome, tel: t }); return null;
  };
  function render() {
    const n = sel.length;
    $('#lst').innerHTML = n
      ? `<h4><span>${n} na lista</span><button id="clr">Remover todos</button></h4>` + sel.map((c, i) => `<div class="ct"><div class="av">${esc(ini(c.nome))}</div><div class="tx"><b>${esc(c.nome)}</b><span>${fmt(c.tel)}</span></div><button class="rm" data-i="${i}" aria-label="Remover ${esc(c.nome)}">${ico('x')}</button></div>`).join('')
      : '<div class="empty">Sua lista está vazia. A meta é indicar uns 10 contatos.</div>';
    $$('#lst .rm').forEach((b) => (b.onclick = () => { sel.splice(+b.dataset.i, 1); render(); }));
    const c = $('#clr'); if (c) c.onclick = () => { sel = []; render(); };
    $('#rg').style.strokeDashoffset = 131.9 * (1 - Math.min(1, n / 10)); $('#rgN').textContent = n;
    const btn = $('#enviar'); btn.disabled = !(n && $('#okc').checked) || enviando;
    btn.textContent = enviando ? 'Enviando…' : !n ? 'Adicione contatos' : !$('#okc').checked ? 'Confirme o aviso para enviar' : `Enviar ${n} indicaç${n > 1 ? 'ões' : 'ão'}`;
    salvaRascunho();
  }
  $('#okc').onchange = render;
  $('#mt').oninput = (e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 11); e.target.value = d.length > 7 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d; };
  const manual = () => { const r = add($('#mn').value, $('#mt').value); if (r) { erro(r); return; } erro(''); $('#mn').value = ''; $('#mt').value = ''; $('#mn').focus(); render(); };
  $('#madd').onclick = manual;
  $('#mt').onkeydown = (e) => { if (e.key === 'Enter') manual(); };
  $('#mn').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#mt').focus(); } };
  $('#pick').onclick = async () => {
    try {
      const achados = await navigator.contacts.select(['name', 'tel'], { multiple: true }); let fora = 0;
      for (const c of achados) {
        const nome = (c.name && c.name[0]) || ''; const t = (c.tel || []).map(nacional).find(celularOk);
        if (!nome || !t || add(nome, t)) fora++;
      }
      render(); erro(fora ? `${fora} contato(s) ficaram de fora: sem celular válido, repetidos ou fora do limite.` : '');
    } catch { /* o usuario cancelou */ }
  };
  $('#colarGo').onclick = () => {
    const linhas = $('#colar').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean); let fora = 0; let ok = 0; const nomes = [];
    for (const l of linhas) {
      const c = lerLinha(l);
      if (!c) { fora++; nomes.push(l.slice(0, 30)); continue; }
      const t = nacional(c.telefone);
      if (add(c.nome || `Contato final ${t.slice(-4)}`, t)) { fora++; nomes.push(c.nome || t); } else ok++;
    }
    render(); $('#colar').value = '';
    erro(fora ? `${fora} linha(s) ficaram de fora (${nomes.slice(0, 3).join(', ')}${nomes.length > 3 ? '…' : ''}): sem celular válido, repetidas ou fora do limite.` : ''); if (ok && !fora) toast(`${ok} contato${ok > 1 ? 's adicionados' : ' adicionado'}`);
  };
  $('#sim').onclick = () => { [['Ricardo Menezes', '(67) 99812-3344'], ['Patrícia Gomes', '+55 67 99701-8899'], ['Diego Falcão', '6799655-1020'], ['Camila Torres', '(67) 99877-2211']].forEach(([n, t]) => { const r = add(n, t); if (r) erro(r); }); render(); };

  $('#enviar').onclick = async () => {
    if (enviando || !sel.length || !$('#okc').checked) return;
    enviando = true; render(); erro('');
    try {
      const r = await api('POST', `/api/public/associado/${enc(cred)}/indicar`, { contatos: sel.map((c) => ({ nome: c.nome, tel: c.tel })), consentimento: true, chave });
      const n = (m) => r.ignorados.filter((i) => i.motivo === m).length;
      $('#okT').textContent = r.enviados ? `${r.enviados} indicaç${r.enviados > 1 ? 'ões enviadas' : 'ão enviada'}!` : 'Nada novo para enviar';
      const avisos = [];
      if (n('ja_recebido')) avisos.push(`${n('ja_recebido')} contato${n('ja_recebido') > 1 ? 's já estavam' : ' já estava'} em atendimento`);
      if (n('proprio')) avisos.push('o seu próprio número não conta');
      if (n('invalido')) avisos.push(`${n('invalido')} número${n('invalido') > 1 ? 's eram inválidos' : ' era inválido'}`);
      const aviso = $('#okSkip');
      aviso.textContent = avisos.length ? `Ficaram de fora: ${avisos.join('; ')}.` : '';
      aviso.classList.toggle('hide', !avisos.length);
      $('#shForm').classList.add('hide'); $('#shDone').classList.remove('hide'); $('#shFoot').classList.add('hide'); $('#shT').innerHTML = 'Tudo<br>certo';
      sel = []; $('#okc').checked = false;
    } catch (e) {
      erro(e.message);
    } finally { enviando = false; render(); }
  };
  $('#avisar').onclick = () => {
    const msg = 'Oi! Passei o seu contato para a FlexiAuto CG Proteção Veicular, porque acho que a proteção do seu carro ou moto pode te interessar. Um consultor deve te chamar pelo WhatsApp. Se não quiser receber contato, é só avisar a ele.';
    window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank', 'noopener');
  };
  $('#okVer').onclick = () => { fechar(); aba('mine'); };
  render();
  carregarMeus();
}

/* =====================================================================
   EXCLUSÃO (quem foi indicado)
   ===================================================================== */
function initSair() {
  mostrar('m-s');
  $('#sTel').oninput = (e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 11); e.target.value = d.length > 7 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d; };
  $('#sGo').onclick = async () => {
    $('#sErr').classList.add('hide');
    if ($('#sTel').value.replace(/\D/g, '').length < 10) { $('#sErr').textContent = 'Informe o número com DDD, como (67) 99999-9999.'; $('#sErr').classList.remove('hide'); return; }
    try { await api('POST', '/api/public/exclusao', { telefone: $('#sTel').value }); $('#sForm').classList.add('hide'); $('#sOk').classList.remove('hide'); }
    catch (e) { $('#sErr').textContent = e.message; $('#sErr').classList.remove('hide'); }
  };
}

/* =====================================================================
   LOGIN
   ===================================================================== */
async function entrar(destino) {
  let eu = null;
  try { eu = (await api('GET', '/api/auth/me')).usuario; } catch { /* sem sessao */ }
  if (!eu) {
    mostrar('m-login');
    return new Promise((ok) => {
      let forte = false;
      const alterna = (f) => {
        forte = f;
        $('#lRapido').style.display = f ? 'none' : 'grid'; $('#lForte').style.display = f ? 'grid' : 'none';
        $('#lNome').required = $('#lTel').required = !f; $('#lEmail').required = $('#lSenha').required = f;
        $('#lTroca').textContent = f ? 'Sou consultor' : 'Sou da gestão ou do financeiro';
        $('#lTxt').textContent = f ? 'Entre com o e-mail e a senha que a gestão te passou.' : 'Digite seu nome e seu celular. Só na primeira vez: este aparelho fica lembrado.';
        $('#lErr').classList.add('hide');
      };
      $('#lTroca').onclick = () => alterna(!forte);
      maskTel($('#lTel'));
      alterna(location.pathname === '/gestao');
      $('#fLogin').onsubmit = async (ev) => {
        ev.preventDefault(); $('#lErr').classList.add('hide'); $('#lGo').disabled = true;
        try {
          const r = forte ? await api('POST', '/api/auth/login', { email: $('#lEmail').value, senha: $('#lSenha').value })
            : await api('POST', '/api/auth/login-rapido', { nome: $('#lNome').value, telefone: $('#lTel').value });
          ok(r.usuario);
        }
        catch (e) { $('#lErr').textContent = e.message; $('#lErr').classList.remove('hide'); }
        finally { $('#lGo').disabled = false; }
      };
    }).then((u) => direciona(u, destino));
  }
  return direciona(eu, destino);
}
function direciona(u, destino) {
  const casa = u.papel === 'consultor' ? '/consultor' : '/gestao';
  if (casa !== destino) { location.replace(casa); return null; }
  return u;
}
async function sair() { try { await api('POST', '/api/auth/logout', {}); } catch { /* segue */ } location.href = location.pathname; }
$$('[data-sair]').forEach((b) => (b.onclick = sair));

/* =====================================================================
   CONSULTOR
   ===================================================================== */
async function initConsultor() {
  const u = await entrar('/consultor'); if (!u) return;
  mostrar('m-c');
  $('#cOi').innerHTML = `Oi, ${esc(primeiro(u.nome))}.<br>Quem chamar agora?`;
  // Filtros da fila: cada um junta as etapas do funil que pedem a mesma atitude do consultor.
  const GRUPOS = { novas: ['Novas', ['nova']], andamento: ['Em andamento', ['negociacao', 'contatado']], encerradas: ['Encerradas', ['fechou', 'perdida', 'optout']] };
  const ROT1 = { nova: 'Nova', contatado: 'Contatado', negociacao: 'Em negociação', fechou: 'Fechou', perdida: 'Perdida', optout: 'Não quer contato' };
  let leads = []; let contagem = {}; let assoc = []; let filtro = 'novas'; let base = 'indicado'; let meuLink = null; let ab7 = 0; let aEscolheu = false; let aFiltro = 'abriu';

  async function carregar() {
    const pedido = filtro;
    try {
      const [r, a, ...ls] = await Promise.all([api('GET', '/api/consultor/resumo'), api('GET', '/api/consultor/associados'), ...GRUPOS[pedido][1].map((s) => api('GET', `/api/consultor/leads?status=${s}`))]);
      if (pedido !== filtro) return; // trocou de filtro enquanto carregava: vale a busca mais nova
      leads = ls.flatMap((l) => l.leads); contagem = r.contagem || {}; assoc = a.associados; base = r.creditoBase; meuLink = r.meuLink; ab7 = r.aberturas7d; desenhar();
    } catch (e) { if (e.status === 401) location.reload(); else toast(e.message); }
  }
  function desenhar() {
    const cnt = (k) => contagem[k] || 0;
    const nb = $('#cBadge'); nb.textContent = cnt('nova'); nb.classList.toggle('hide', !cnt('nova'));
    $('#cSeg').innerHTML = Object.entries(GRUPOS).map(([k, [l, sts]]) => `<button role="tab" aria-selected="${filtro === k}" class="${filtro === k ? 'on' : ''}" data-k="${k}">${l}<em>${sts.reduce((n, s) => n + cnt(s), 0)}</em></button>`).join('');
    $$('#cSeg button').forEach((b) => (b.onclick = () => { filtro = b.dataset.k; carregar(); }));
    const linhas = leads.filter((x) => GRUPOS[filtro][1].includes(x.status));
    $('#cList').innerHTML = linhas.length ? linhas.map((l) => {
      const prosp = l.origem === 'prospeccao';
      const atrasada = l.status === 'nova' && !prosp && horas(l.criadoEm) > 2;
      const pill = l.status === 'nova' ? `<span class="pill ${atrasada ? 'r' : prosp ? '' : 'o'}">${prosp ? 'Prospecção' : ago(l.criadoEm)}</span>` : `<span class="pill ${l.status === 'fechou' ? 'g' : ''}">${ROT1[l.status]}</span>`;
      const podeMudar = l.proximos.length;
      return `<article class="card ${l.status === 'nova' ? (atrasada ? 'late' : 'new') : ''} ${l.status === 'fechou' ? 'won' : ''}"><div class="hd"><div><h3>${esc(l.nome)}</h3><div class="mt">${esc(fmtTel(l.telefone))} · ${prosp ? '<b>Prospecção própria</b>' : `indicado por <b>${esc(l.indicadoPor)}</b>`}</div>${l.motivo && l.status === 'perdida' ? `<div class="mt">Motivo: ${esc(l.motivo)}</div>` : ''}</div>${pill}</div>
        ${['fechou', 'optout'].includes(l.status) ? '' : `<div class="acts"><button class="btn wa" data-wa="${l.id}">${ico('wa')}WhatsApp</button>${podeMudar ? `<button class="btn sm" data-sts="${l.id}">Status</button>` : '<span></span>'}</div>`}</article>`;
    }).join('') : `<div class="empty">${filtro === 'novas' ? 'Nenhuma indicação nova agora.<br>Envie seu link na aba <b>Associados</b> para receber mais.' : `Nada em “${GRUPOS[filtro][0]}” por enquanto.`}</div>`;
    $$('[data-wa]').forEach((b) => (b.onclick = () => chamar(+b.dataset.wa)));
    $$('[data-sts]').forEach((b) => (b.onclick = () => status(+b.dataset.sts)));

    const msgUniversal = `Olá! Aqui é ${primeiro(u.nome)}, da FlexiAuto CG. Criamos o FlexiZero: a cada pessoa que você indicar e fechar com a gente, você ganha 10% de desconto na mensalidade seguinte. Indique por aqui: ${meuLink}`;
    $('#cLink').innerHTML = meuLink ? `<h3>Seu link FlexiZero</h3><div class="hint">O mesmo link serve para todos os seus associados. ${ab7} abertura${ab7 === 1 ? '' : 's'} nos últimos 7 dias.</div>
      <div class="acts"><button class="btn wa" id="lkWa">${ico('wa')}Enviar</button><button class="btn sm" id="lkCopia">${ico('link')}Copiar</button></div>` : '';
    if (meuLink) {
      const copiar = async (t, ok) => { try { await navigator.clipboard.writeText(t); toast(ok); } catch { toast('Não consegui copiar. Selecione o texto e copie.'); } };
      $('#lkCopia').onclick = () => copiar(meuLink, 'Link copiado');
      $('#lkWa').onclick = () => window.open(`https://wa.me/?text=${enc(msgUniversal)}`, '_blank', 'noopener');
    }
    const semInd = (a) => a.aberturas > 0 && a.indicacoes === 0;
    const nAbriu = assoc.filter(semInd).length; const nInd = assoc.filter((a) => a.indicacoes > 0).length;
    if (!aEscolheu) aFiltro = nAbriu ? 'abriu' : nInd ? 'indicou' : 'todos'; // abre na primeira aba que tem gente
    $('#aSeg').innerHTML = [['abriu', 'Abriram e não indicaram', nAbriu], ['indicou', 'Indicaram', nInd], ['todos', 'Todos', assoc.length]].map(([k, l, n]) => `<button role="tab" aria-selected="${aFiltro === k}" class="${aFiltro === k ? 'on' : ''}" data-k="${k}">${l}<em>${n}</em></button>`).join('');
    $$('#aSeg button').forEach((b) => (b.onclick = () => { aFiltro = b.dataset.k; aEscolheu = true; desenhar(); }));
    const vis = assoc.filter((a) => aFiltro === 'todos' || (aFiltro === 'abriu' ? semInd(a) : a.indicacoes > 0));
    $('#cAssoc').innerHTML = vis.length ? vis.map((a) => {
      const b = [];
      if (a.aberturas) b.push(`<span class="pill o">Abriu ${a.aberturas}x${a.ultimaAberturaEm ? ' · ' + ago(a.ultimaAberturaEm) : ''}</span>`);
      if (a.indicacoes) b.push(`<span class="pill g">Indicou ${a.indicacoes}x</span>`);
      if (a.linkEnviadoEm) b.push('<span class="pill">Link enviado</span>');
      if (!a.verificado) b.push('<span class="pill w">Não verificado</span>');
      return `<article class="card ${a.indicacoes ? 'won' : ''}"><div class="hd"><div><h3>${esc(a.nome)}</h3><div class="mt">${esc(fmtTel(a.telefone))}</div></div></div><div class="badges">${b.join('')}</div>
      <button class="btn wa" data-lk="${a.id}">${ico('wa')}${semInd(a) ? 'Lembrar de indicar' : 'Enviar link do FlexiZero'}</button></article>`;
    }).join('') : `<div class="empty">${assoc.length ? 'Ninguém nesta lista agora.' : 'Ainda não há associados. Mande seu link, cadastre um cliente novo ou marque uma indicação como Fechou.'}</div>`;
        $$('[data-lk]').forEach((b) => (b.onclick = () => enviarLink(+b.dataset.lk)));
  }
  async function chamar(id) {
    const l = leads.find((x) => x.id === id);
    const msg = l.origem === 'prospeccao'
      ? `Olá, ${primeiro(l.nome)}! Aqui é ${primeiro(u.nome)}, da FlexiAuto CG Proteção Veicular. Tudo bem? Posso te explicar rapidinho como funciona a proteção para carro e moto? Se preferir não receber contato, é só responder SAIR.`
      : `Olá, ${primeiro(l.nome)}! Aqui é ${primeiro(u.nome)}, da FlexiAuto CG Proteção Veicular. ${primeiro(l.indicadoPor)} indicou você para conhecer a proteção do seu carro ou moto. Posso te explicar rapidinho? Se preferir não receber contato, é só responder SAIR.`;
    window.open(`https://wa.me/${l.telefone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    if (l.status === 'nova') { try { await api('PATCH', `/api/consultor/leads/${id}/status`, { status: 'contatado' }); toast('Marcado como contatado'); await carregar(); } catch (e) { toast(e.message); } }
  }
  async function status(id) {
    const l = leads.find((x) => x.id === id);
    const v = await escolher({ titulo: l.nome, texto: 'Como está essa indicação?', opcoes: l.proximos.map((k) => ({ rotulo: ROT1[k], valor: k, perigo: k === 'optout' })) });
    if (!v) return;
    const corpo = { status: v };
    if (v === 'perdida') { const m = await perguntar({ titulo: 'Por que não avançou?', rotulo: 'Motivo', placeholder: 'Ex.: já tem proteção, sem interesse' }); if (!m) return; corpo.motivo = m; }
    if (v === 'fechou' && base === 'indicado' && l.origem === 'indicacao') { const m = await perguntar({ titulo: 'Fechou!', texto: 'Informe a mensalidade do indicado para calcular o desconto.', rotulo: 'Mensalidade (R$)', tipo: 'number', placeholder: '150,00' }); if (!m) return; corpo.mensalidade = m; }
    let r = null;
    try { r = await api('PATCH', `/api/consultor/leads/${id}/status`, corpo); toast(v === 'fechou' ? 'Enviado ao financeiro para confirmar' : 'Status atualizado'); } catch (e) { toast(e.message); }
    await carregar();
    if (v === 'fechou' && r?.associado) {
      const novo = assoc.find((x) => x.id === r.associado.id);
      const go = await escolher({ titulo: `${primeiro(r.associado.nome)} agora é associado`, texto: 'Envie o link FlexiZero para que também indique amigos.', opcoes: [{ rotulo: 'Enviar link FlexiZero agora', valor: 'sim' }] });
      if (go === 'sim') enviarLink(r.associado.id, novo || { ...r.associado, aberturas: 0, indicacoes: 0 });
    }
  }
  async function enviarLink(id, dado) {
    const a = dado || assoc.find((x) => x.id === id);
    const msg = a.aberturas > 0 && a.indicacoes === 0
      ? `Oi, ${primeiro(a.nome)}! Aqui é ${primeiro(u.nome)}, da FlexiAuto CG. Vi que você abriu o FlexiZero. Indicar leva 1 minuto: coloque o nome e o WhatsApp de quem pode se interessar e, se fechar, você ganha 10% na mensalidade seguinte. Seu link: ${a.link}`
      : `Olá, ${primeiro(a.nome)}! Aqui é ${primeiro(u.nome)}, da FlexiAuto CG. Bem-vindo(a)! Criamos o FlexiZero: a cada pessoa que você indicar e fechar com a gente, você ganha 10% de desconto na mensalidade seguinte. Indique pelo seu link: ${a.link}`;
    window.open(`https://wa.me/${a.telefone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    try { await api('POST', `/api/consultor/associados/${id}/link-enviado`, {}); } catch { /* nao bloqueia */ }
    carregar();
  }
  $('#addAssoc').onclick = async () => {
    const v = await escolher({ titulo: 'Adicionar', texto: 'Quem você quer adicionar?', opcoes: [{ rotulo: 'Um cliente novo', valor: 'um' }, { rotulo: 'Vários contatos da agenda', valor: 'agenda' }] });
    if (v === 'um') novoAssociado(); else if (v === 'agenda') importarAgenda();
  };
  function novoAssociado() {
    $('#stBox').innerHTML = `<h4>Novo associado</h4><p>Cliente que acabou de fechar. Vamos abrir o WhatsApp com o link dele.</p>
      <label class="hint" for="naNome">Nome</label><input class="in" id="naNome" autocomplete="off" placeholder="Nome do cliente">
      <label class="hint" for="naTel">WhatsApp</label><input class="in" id="naTel" type="tel" inputmode="tel" autocomplete="off" placeholder="(67) 99999-9999">
      <div class="err hide" id="stErr"></div><button class="btn or" id="stOk" style="margin-top:6px">Gerar link e abrir WhatsApp</button><button class="o" id="stNo" style="justify-content:center">Cancelar</button>`;
    abrirSt('#naNome');
    $('#naTel').oninput = (e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 11); e.target.value = d.length > 7 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d; };
    $('#stNo').onclick = fechaSt;
    $('#stOk').onclick = async () => {
      try {
        const r = await api('POST', '/api/consultor/associados', { nome: $('#naNome').value, telefone: $('#naTel').value });
        fechaSt(); await carregar();
        enviarLink(r.associado.id, { ...(assoc.find((x) => x.id === r.associado.id) || {}), ...r.associado, aberturas: 0, indicacoes: 0 });
      } catch (e) { $('#stErr').textContent = e.message; $('#stErr').classList.remove('hide'); }
    };
  }
  /* importação em massa: seletor de contatos (Android/Chrome) ou lista colada */
  function importarAgenda() {
    const temPicker = ('contacts' in navigator) && ('ContactsManager' in window);
    let lista = []; let destino = null;
    const parse = (txt) => txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(lerLinha).filter(Boolean);
    $('#stBox').innerHTML = `<h4>Importar da agenda</h4><p>Traga vários contatos de uma vez. Eles entram na sua carteira e você envia o link a cada um quando quiser.</p>
      <div class="dest" role="radiogroup" aria-label="Quem são esses contatos?">
        <button type="button" class="o" data-d="associado" role="radio" aria-checked="false"><b>São clientes FlexiAuto CG</b><span>Viram associados e recebem o link do FlexiZero.</span></button>
        <button type="button" class="o" data-d="prospeccao" role="radio" aria-checked="false"><b>São possíveis clientes</b><span>Entram na sua fila como venda própria, sem desconto.</span></button>
      </div>
      ${temPicker ? `<button class="btn nv" id="impPick" type="button">${ico('book')}Escolher contatos da agenda</button>` : '<div class="info">Neste aparelho a agenda não abre pelo navegador. Cole a lista abaixo: um contato por linha, com nome e número.</div>'}
      <label class="hint" for="impTxt">Ou cole uma lista</label>
      <textarea class="ta" id="impTxt" rows="5" placeholder="Maria Souza 67 99999-0000&#10;João (67) 98888-1111"></textarea>
      <div class="hint" id="impInfo"></div><div class="err hide" id="stErr"></div>
      <button class="btn or" id="stOk" style="margin-top:6px">Importar</button><button class="o" id="stNo" style="justify-content:center">Cancelar</button>`;
    abrirSt();
    $('#stNo').onclick = fechaSt;
    const atualiza = () => { const n = lista.length + parse($('#impTxt').value).length; $('#impInfo').textContent = n ? `${n} contato${n > 1 ? 's' : ''} para importar.` : ''; };
    $('#impTxt').oninput = atualiza;
    $$('#stBox [data-d]').forEach((b) => (b.onclick = () => {
      destino = b.dataset.d; $$('#stBox [data-d]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
      $('#stOk').textContent = destino === 'associado' ? 'Importar como associados' : 'Importar como possíveis clientes'; $('#stErr').classList.add('hide');
    }));
    if (temPicker) $('#impPick').onclick = async () => {
      try {
        const achados = await navigator.contacts.select(['name', 'tel'], { multiple: true });
        lista = achados.flatMap((c) => (c.tel || []).slice(0, 1).map((t) => ({ nome: (c.name && c.name[0]) || '', telefone: t })));
        atualiza();
      } catch { /* cancelou */ }
    };
    $('#stOk').onclick = async () => {
      const contatos = [...lista, ...parse($('#impTxt').value)];
      if (!destino) { $('#stErr').textContent = 'Diga quem são: clientes FlexiAuto CG ou possíveis clientes.'; $('#stErr').classList.remove('hide'); return; }
      if (!contatos.length) { $('#stErr').textContent = 'Escolha ou cole pelo menos um contato.'; $('#stErr').classList.remove('hide'); return; }
      $('#stOk').disabled = true;
      try {
        const r = { novos: 0, jaNaCarteira: 0, deOutro: 0, invalidos: 0, jaAssociado: 0, jaEmAtendimento: 0, suprimidos: 0 };
        for (let k = 0; k < contatos.length; k += 500) {
          const parte = await api('POST', '/api/consultor/associados/lote', { contatos: contatos.slice(k, k + 500), destino });
          for (const c of Object.keys(parte)) r[c] = (r[c] || 0) + parte[c];
        }
        fechaSt(); aFiltro = 'todos'; aEscolheu = true; if (destino === 'prospeccao') filtro = 'novas'; await carregar();
        const extra = [r.jaNaCarteira && `${r.jaNaCarteira} já na sua carteira`, r.deOutro && `${r.deOutro} de outro consultor`, r.jaAssociado && `${r.jaAssociado} já são associados`, r.jaEmAtendimento && `${r.jaEmAtendimento} já em atendimento`, r.suprimidos && `${r.suprimidos} pediram para não ser contatados`, r.invalidos && `${r.invalidos} sem celular válido`].filter(Boolean).join(', ');
        toast(`${r.novos} importado${r.novos === 1 ? '' : 's'}${extra ? ' · ' + extra : ''}`);
      } catch (e) { $('#stErr').textContent = e.message; $('#stErr').classList.remove('hide'); $('#stOk').disabled = false; }
    };
  }
  $$('[data-ct]').forEach((b) => (b.onclick = () => { $$('[data-ct]').forEach((x) => x.classList.toggle('on', x === b)); $('#c-fila').classList.toggle('hide', b.dataset.ct !== 'fila'); $('#c-assoc').classList.toggle('hide', b.dataset.ct !== 'assoc'); window.scrollTo(0, 0); }));
  carregar();
  setInterval(() => { if (!document.hidden) window.fzQuiet(carregar); }, 60000);
}

/* =====================================================================
   GESTÃO e FINANCEIRO
   ===================================================================== */
async function initGestao() {
  const u = await entrar('/gestao'); if (!u) return;
  mostrar('m-g');
  const ehGestor = u.papel === 'gestor';
  const abas = ehGestor ? [['resumo', 'Resumo'], ['creditos', 'Créditos'], ['importar', 'Importar'], ['equipe', 'Equipe']] : [['creditos', 'Créditos']];
  $('#gTitulo').innerHTML = ehGestor ? 'FlexiZero<br>em números' : 'Descontos<br>do mês';
  $('#gTabs').innerHTML = abas.map(([k, l]) => `<button role="tab" data-g="${k}">${l}</button>`).join('');
  const abrirAba = (k) => {
    $$('#gTabs button').forEach((b) => { b.classList.toggle('on', b.dataset.g === k); b.setAttribute('aria-selected', String(b.dataset.g === k)); });
    ['resumo', 'creditos', 'importar', 'equipe'].forEach((x) => $('#g-' + x).classList.toggle('hide', x !== k));
    ({ resumo, creditos, equipe }[k] || (() => {}))();
  };
  $$('#gTabs button').forEach((b) => (b.onclick = () => abrirAba(b.dataset.g)));

  const tratar = (e) => { if (e.status === 401) location.reload(); else toast(e.message); };

  /* resumo */
  async function resumo() {
    try {
      const r = await api('GET', '/api/gestao/resumo');
      $('#gMes').textContent = mesAno(r.mes + '-01');
      $('#gStat').innerHTML = `<div><b>${r.total}</b><span>Indicações</span></div><div class="hot"><b>${r.fechadas}</b><span>Fechadas</span></div><div><b>${r.total ? Math.round((r.fechadas / r.total) * 100) : 0}%</b><span>Conversão</span></div>`;
      $('#gAlert').textContent = r.paradas ? `${r.paradas} indicaç${r.paradas > 1 ? 'ões estão' : 'ão está'} sem contato há mais de 24 h. Vale reatribuir.` : 'Nenhuma indicação parada há mais de 24 h.';
      const barra = (l, v, max) => `<div class="fl"><div><span>${l}</span><span>${v}</span></div><i style="width:${v && max ? Math.max(4, (v / max) * 100) : 0}%"></i></div>`;
      const cred = r.creditosDoMesSeguinte.reduce((s, c) => s + (c.status !== 'estornado' ? c.total : 0), 0);
      $('#gFunnel').innerHTML = '<h3>Funil</h3>' + barra('Recebidas', r.total, r.total) + barra('Contatadas', r.contatadas, r.total) + barra('Em negociação', r.negociacao, r.total) + barra('Fechadas', r.fechadas, r.total) + `<div class="hint">Descontos gerados para o mês seguinte: ${brl(cred)}</div>`;
      const pr = r.prospeccao; if (pr) $('#gFunnel').innerHTML += `<h3 style="margin-top:16px">Prospecção dos consultores</h3>` + barra('Contatos da agenda', pr.total, Math.max(pr.total, 1)) + barra('Contatados', pr.contatadas, Math.max(pr.total, 1)) + barra('Fecharam', pr.fechadas, Math.max(pr.total, 1)) + '<div class="hint">Venda própria, fora do programa de indicação: não gera desconto.</div>';
      const at = r.ativacao; if (at) $('#gFunnel').innerHTML += `<h3 style="margin-top:16px">Ativação dos associados</h3>` + (() => { const mx = Math.max(at.aberturasLink, at.associadosNovos, at.indicadores, 1); return barra('Aberturas de link', at.aberturasLink, mx) + barra('Associados novos', at.associadosNovos, mx) + barra('Já indicaram', at.indicadores, mx); })();
      const rk = (t, arr, sub) => `<h3>${t}</h3>` + (arr.length ? arr.map((k, i) => `<div class="rk"><div class="p">${i + 1}</div><div><b>${esc(k.nome)}</b><span>${k.recebidas} recebidas${sub && k.sem_contato ? ` · ${k.sem_contato} sem contato` : ''}</span></div><em>${k.fechadas}<small>fechadas</small></em></div>`).join('') : '<div class="hint">Sem dados neste mês.</div>');
      $('#gRank').innerHTML = rk('Consultores', r.consultores, true);
      $('#gAssoc').innerHTML = rk('Associados que mais indicam', r.associados, false);
    } catch (e) { tratar(e); }
  }

  /* créditos */
  let comp = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 1); })();
  const compStr = () => `${comp.getFullYear()}-${String(comp.getMonth() + 1).padStart(2, '0')}`;
  $('#mPrev').onclick = () => { comp = new Date(comp.getFullYear(), comp.getMonth() - 1, 1); creditos(); };
  $('#mNext').onclick = () => { comp = new Date(comp.getFullYear(), comp.getMonth() + 1, 1); creditos(); };
  const PILL = { pendente: ['', 'Pendente'], aprovado: ['o', 'Aprovado'], aplicado: ['g', 'Aplicado'], estornado: ['r', 'Estornado'] };
  async function creditos() {
    $('#mNome').textContent = mesAno(compStr() + '-01');
    $('#cLista').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
    try {
      const r = await api('GET', `/api/gestao/creditos?competencia=${compStr()}`);
      const total = r.creditos.filter((c) => c.status !== 'estornado').reduce((s, c) => s + (c.valor || 0), 0);
      $('#cInfo').innerHTML = `${r.creditos.length} crédito${r.creditos.length === 1 ? '' : 's'} em ${esc(mesNome(r.competencia + '-01'))} · total ${brl(total)} · base do cálculo: mensalidade do ${r.base === 'indicado' ? 'indicado' : 'indicador'}`;
      $('#cLista').innerHTML = r.creditos.length ? r.creditos.map((c) => {
        const [cls, rot] = PILL[c.status];
        const acoes = c.status === 'pendente' ? `<button class="btn or" data-a="aprovar" data-id="${c.id}">Aprovar</button><button class="btn rd" data-a="estornar" data-id="${c.id}">Recusar</button>`
          : c.status === 'aprovado' ? `<button class="btn nv" data-a="aplicar" data-id="${c.id}">Marcar aplicado</button><button class="btn rd" data-a="estornar" data-id="${c.id}">Estornar</button>`
          : c.status === 'aplicado' ? `<button class="btn rd" data-a="estornar" data-id="${c.id}">Estornar</button>` : '';
        const naoVer = c.associado_verificado === false && c.status === 'pendente';
        const acoesV = naoVer ? `<button class="btn nv" data-a="verificar" data-id="${c.id}">Confirmar associado</button>` : '';
        return `<article class="card ${c.status === 'aplicado' ? 'won' : c.status === 'pendente' ? 'new' : ''}"><div class="hd"><div><h3>${esc(c.associado)}</h3><div class="mt">indicou <b>${esc(c.indicado)}</b>${c.mensalidade_indicado ? ` · mensalidade ${brl(c.mensalidade_indicado)}` : ''}</div></div><span class="pill ${cls}">${rot}</span></div>${naoVer ? '<div class="badges"><span class="pill w">Associado não verificado</span></div>' : ''}
          <div class="val">${c.valor == null ? 'Valor a definir' : brl(c.valor)}</div>${c.observacao ? `<div class="hint">${esc(c.observacao)}</div>` : ''}${acoes || acoesV ? `<div class="acts3">${acoesV}${acoes}</div>` : ''}</article>`;
      }).join('') : '<div class="empty">Nenhum crédito neste mês.</div>';
      $$('#cLista [data-a]').forEach((b) => (b.onclick = () => acaoCredito(b.dataset.a, +b.dataset.id, r.creditos.find((x) => x.id === +b.dataset.id))));
    } catch (e) { tratar(e); }
  }
  async function acaoCredito(acao, id, c) {
    if (acao === 'verificar') { try { await api('POST', `/api/gestao/associados/${c.associado_id}/verificar`, {}); toast('Associado confirmado'); } catch (e) { toast(e.message); } creditos(); return; }
    const corpo = {};
    if (acao === 'aprovar' && c.valor == null) { const v = await perguntar({ titulo: 'Valor do desconto', texto: 'Este crédito está sem valor. Informe o desconto em reais.', rotulo: 'Valor (R$)', tipo: 'number', placeholder: '15,00' }); if (v === null) return; corpo.valor = v; }
    if (acao === 'estornar') { const m = await perguntar({ titulo: 'Estornar crédito', rotulo: 'Motivo', placeholder: 'Ex.: indicado cancelou' }); if (!m) return; corpo.observacao = m; }
    try { await api('POST', `/api/gestao/creditos/${id}/${acao}`, corpo); toast('Atualizado'); }
    catch (e) {
      if (e.status === 409 && e.codigo === 'nao_verificado') {
        const v = await escolher({ titulo: 'Associado não verificado', texto: e.message, opcoes: [{ rotulo: 'Confirmar associado e aprovar', valor: 'ok' }] });
        if (v === 'ok') { try { await api('POST', `/api/gestao/associados/${e.dados?.associadoId || c.associado_id}/verificar`, {}); await api('POST', `/api/gestao/creditos/${id}/aprovar`, corpo); toast('Aprovado'); } catch (e2) { toast(e2.message); } }
      } else if (e.status === 409 && acao === 'aprovar') {
        const v = await perguntar({ titulo: 'Passa do teto', texto: e.message, rotulo: 'Novo valor (R$)', tipo: 'number', valorInicial: c.valor ?? '', confirmar: 'Aprovar com este valor' });
        if (v !== null) { try { await api('POST', `/api/gestao/creditos/${id}/aprovar`, { valor: v }); toast('Aprovado'); } catch (e2) { toast(e2.message); } }
      } else toast(e.message);
    }
    creditos();
  }

  /* importar */
  $('#iFile').onchange = async (e) => { const f = e.target.files[0]; if (f) $('#iCsv').value = await f.text(); };
  async function importar(simular) {
    const csv = $('#iCsv').value; if (!csv.trim()) { toast('Cole o CSV ou escolha o arquivo.'); return; }
    try {
      const r = await api('POST', '/api/gestao/associados/importar', { csv, simular });
      const rep = $('#iRep'); rep.classList.remove('hide');
      rep.innerHTML = (r.simulacao ? `<b>Simulação:</b> ${r.validos} linha${r.validos === 1 ? '' : 's'} válida${r.validos === 1 ? '' : 's'}.` : `<b>Importado:</b> ${r.novos} novo${r.novos === 1 ? '' : 's'}, ${r.atualizados} atualizado${r.atualizados === 1 ? '' : 's'}.`) + (r.erros.length ? `<span>${r.erros.length} linha${r.erros.length === 1 ? '' : 's'} com problema:</span><ul>${r.erros.slice(0, 100).map((x) => `<li>Linha ${x.linha}: ${esc(x.erro)}</li>`).join('')}</ul>` : '<span>Nenhum problema encontrado.</span>');
    } catch (e) { tratar(e); }
  }
  $('#iSim').onclick = () => importar(true); $('#iGo').onclick = () => importar(false);

  /* equipe */
  async function equipe() {
    try {
      const r = await api('GET', '/api/gestao/usuarios');
      $('#eLista').innerHTML = r.usuarios.map((x) => `<article class="card"><div class="hd"><div><h3>${esc(x.nome)}</h3><div class="mt">${esc(x.telefone ? fmtTel(x.telefone) : (x.email || ''))} · ${esc(x.papel)}</div></div><span class="pill ${x.ativo ? 'g' : 'r'}">${x.ativo ? 'Ativo' : 'Inativo'}</span></div>${x.id === u.id ? '' : `<div class="acts3"><button class="btn ${x.ativo ? 'rd' : 'nv'}" data-u="${x.id}" data-ativo="${x.ativo ? 0 : 1}">${x.ativo ? 'Desativar' : 'Reativar'}</button></div>`}</article>`).join('');
      $$('#eLista [data-u]').forEach((b) => (b.onclick = async () => { try { await api('POST', `/api/gestao/usuarios/${b.dataset.u}/ativo`, { ativo: b.dataset.ativo === '1' }); equipe(); } catch (e) { toast(e.message); } }));
    } catch (e) { tratar(e); }
  }
  maskTel($('#eTel'));
  $('#ePapel').onchange = () => { const c = $('#ePapel').value === 'consultor'; $('#eFTel').style.display = c ? 'grid' : 'none'; $('#eFForte').style.display = c ? 'none' : 'grid'; };
  $('#eGo').onclick = async () => {
    $('#eErr').classList.add('hide');
    try { await api('POST', '/api/gestao/usuarios', { nome: $('#eNome').value, telefone: $('#eTel').value, email: $('#eEmail').value, senha: $('#eSenha').value, papel: $('#ePapel').value }); $('#eNome').value = $('#eTel').value = $('#eEmail').value = $('#eSenha').value = ''; toast('Usuário criado'); equipe(); }
    catch (e) { $('#eErr').textContent = e.message; $('#eErr').classList.remove('hide'); }
  };

  abrirAba(abas[0][0]);
}

/* ---------- roteamento ---------- */
(() => {
  const p = location.pathname;
  const m = p.match(/^\/i\/([A-Za-z0-9]+)\/?$/);
  const mc = p.match(/^\/c\/([A-Za-z0-9]+)\/?$/);
  if (/^\/(i|c)\/?$/.test(p)) { $('#xMsg').textContent = 'Esse link está incompleto. Peça o link de novo ao seu consultor.'; mostrar('m-x'); }
  else if (m) initAssociado({ code: m[1].toUpperCase() });
  else if (mc) initAssociado({ consultor: mc[1] });
  else if (p.startsWith('/gestao')) initGestao();
  else if (p.startsWith('/sair')) initSair();
  else initConsultor();
})();
