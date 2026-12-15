/* PWA do FlexiZero: registro do service worker, aviso de nova versao e convite de instalacao.
 * Nao depende do app.js. O estilo do convite e injetado aqui (CSP permite style inline). */
(() => {
  'use strict';

  const SEGURO = location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const CHAVE_DISPENSA = 'fz_pwa_dispensa';   // timestamp da ultima dispensa (Android/Chrome)
  const CHAVE_DICA_IOS = 'fz_pwa_dica_ios';   // dica do iOS mostrada uma unica vez
  const DIAS_DISPENSA = 14;

  const guardar = {
    ler(k) { try { return localStorage.getItem(k); } catch { return null; } },
    gravar(k, v) { try { localStorage.setItem(k, v); } catch { /* modo privado */ } },
  };
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  /* ---------- estilo (injetado) ---------- */
  function injetarEstilo() {
    if (document.getElementById('fz-pwa-css')) return;
    const st = document.createElement('style');
    st.id = 'fz-pwa-css';
    st.textContent = `
.fz-pwa{position:fixed;left:50%;bottom:calc(var(--dock,64px) + 12px + env(safe-area-inset-bottom));z-index:110;width:calc(100% - 24px);max-width:406px;transform:translate(-50%,16px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:10px;padding:10px 10px 10px 16px;border-radius:16px;background:#071656;color:#fff;font:600 14px/1.3 Manrope,system-ui,sans-serif;box-shadow:0 14px 30px -10px rgba(5,13,56,.7),inset 0 0 0 1px rgba(255,255,255,.12);transition:transform .28s cubic-bezier(.2,.8,.2,1),opacity .28s}
.fz-pwa.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
.fz-pwa.upd{z-index:150;bottom:calc(var(--dock,64px) + 70px + env(safe-area-inset-bottom))}
.fz-pwa span{flex:1;min-width:0}
.fz-pwa button{font:inherit;font-weight:800;min-height:44px;min-width:44px;border:0;border-radius:12px;cursor:pointer;padding:0 16px;color:#fff;background:#FC6302}
.fz-pwa button.x{background:transparent;padding:0;font-size:22px;line-height:1;color:#fff;opacity:.8}
.fz-pwa button:focus-visible{outline:3px solid #fff;outline-offset:2px}
@media (prefers-reduced-motion:reduce){.fz-pwa{transition:none}}`;
    document.head.appendChild(st);
  }

  function criarBarra({ texto, acao, aoAcao, aoFechar, classe }) {
    injetarEstilo();
    const el = document.createElement('div');
    el.className = 'fz-pwa' + (classe ? ' ' + classe : '');
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Aviso do aplicativo');
    const t = document.createElement('span');
    t.textContent = texto;
    el.appendChild(t);
    if (acao) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = acao; b.onclick = aoAcao;
      el.appendChild(b);
    }
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'x'; x.setAttribute('aria-label', 'Fechar'); x.textContent = '×'; x.onclick = aoFechar;
    el.appendChild(x);
    document.body.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('on')));
    return el;
  }
  const remover = (el) => { if (!el) return; el.classList.remove('on'); setTimeout(() => el.remove(), 350); };

  /* ---------- service worker + atualizacao ---------- */
  let recarregar = false;
  function avisarAtualizacao(worker) {
    if (document.querySelector('.fz-pwa.upd')) return;
    let el;
    el = criarBarra({
      classe: 'upd',
      texto: 'Nova versão disponível.',
      acao: 'Atualizar',
      aoAcao: () => { recarregar = true; worker.postMessage({ type: 'SKIP_WAITING' }); },
      aoFechar: () => remover(el), // se ignorar, a nova versao entra sozinha quando o app for fechado e aberto
    });
  }

  if (SEGURO && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (recarregar) location.reload(); });
    addEventListener('load', async () => {
      let reg;
      try { reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }); }
      catch { return; }
      if (reg.waiting && navigator.serviceWorker.controller) avisarAtualizacao(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) avisarAtualizacao(w);
        });
      });
      const checar = () => reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (!document.hidden) checar(); });
      setInterval(checar, 30 * 60 * 1000);
    });
  }

  /* ---------- convite de instalacao ---------- */
  // O PWA vale mais para consultor e gestao. Associado (/i/, /c/, /sair) nunca ve convite.
  const rotaElegivel = () => /^\/(consultor|gestao)?\/?$/.test(location.pathname);
  const visivel = (sel) => { const e = document.querySelector(sel); return !!e && !e.classList.contains('hide'); };
  // So depois do login (telas de consultor/gestao visiveis) e com nenhuma gaveta aberta.
  const momentoCerto = () => rotaElegivel() && !visivel('#m-login') && (visivel('#m-c') || visivel('#m-g')) && !document.querySelector('.sheet.open');
  const dispensado = () => { const t = Number(guardar.ler(CHAVE_DISPENSA)); return t && Date.now() - t < DIAS_DISPENSA * 864e5; };

  const ua = navigator.userAgent;
  const ehIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const ehSafariIOS = ehIOS && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA/.test(ua);

  let promptInstalar = null;
  let barra = null;
  let modo = null; // 'android' | 'ios'

  function mostrar() {
    if (barra) return;
    if (modo === 'android') {
      barra = criarBarra({
        texto: 'Use o FlexiZero como app, direto da tela inicial.',
        acao: 'Instalar app',
        aoAcao: async () => {
          const p = promptInstalar; promptInstalar = null; modo = null; // o evento so vale uma vez
          esconder();
          if (!p) return;
          p.prompt();
          const { outcome } = await p.userChoice.catch(() => ({ outcome: 'dismissed' }));
          if (outcome !== 'accepted') guardar.gravar(CHAVE_DISPENSA, String(Date.now()));
        },
        aoFechar: () => { guardar.gravar(CHAVE_DISPENSA, String(Date.now())); esconder(); },
      });
    } else if (modo === 'ios') {
      guardar.gravar(CHAVE_DICA_IOS, '1'); // so uma vez
      barra = criarBarra({
        texto: 'Para instalar: toque em Compartilhar e depois em Adicionar à Tela de Início.',
        aoFechar: () => esconder(),
      });
    }
  }
  function esconder() { remover(barra); barra = null; }

  function avaliar() {
    if (standalone()) { esconder(); return; }
    const ok = modo && momentoCerto() && !dispensado() && !(modo === 'ios' && guardar.ler(CHAVE_DICA_IOS));
    if (ok && !barra) mostrar();
    else if (!momentoCerto() && barra) esconder();
  }

  if (!standalone()) {
    if (ehSafariIOS) { modo = 'ios'; }
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); promptInstalar = e; modo = 'android'; avaliar(); });
    window.addEventListener('appinstalled', () => { guardar.gravar(CHAVE_DISPENSA, String(Date.now() + 3650 * 864e5)); promptInstalar = null; esconder(); });
    // O app.js troca de tela sem recarregar; reavalia de tempos em tempos (barato).
    setInterval(avaliar, 1500);
  }
})();
