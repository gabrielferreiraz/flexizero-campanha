/* FlexiZero: comportamento do movimento (números que contam, revelar ao rolar). Sem dependências. */
(() => {
  const reduz = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.add('mo');

  /* ----- revelar ao rolar ----- */
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('vis'); io.unobserve(e.target); }
  }), { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }) : null;
  const marca = (raiz) => {
    raiz.querySelectorAll('.sec,.calc,.trust,.footer,.flow,.funnel,.rank,.fs,.trust>div').forEach((el) => {
      if (el.dataset.rv) return; el.dataset.rv = '1';
      if (!io || reduz) return;
      const irmaos = el.parentElement ? [...el.parentElement.children].indexOf(el) : 0;
      if (el.matches('.fs,.trust>div')) el.style.setProperty('--d', Math.min(irmaos, 5) * 0.08 + 's');
      el.classList.add('rv'); io.observe(el);
    });
  };

  /* ----- números que contam ----- */
  const conta = (el) => {
    if (reduz || el.dataset.c) return; el.dataset.c = '1';
    const m = el.textContent.trim().match(/^(\d+)(%?)$/); if (!m) return;
    const alvo = +m[1]; if (!alvo || document.documentElement.classList.contains('quiet')) return;
    const dur = Math.min(900, 350 + alvo * 12); const t0 = performance.now();
    const passo = (t) => {
      const p = Math.min(1, (t - t0) / dur); const v = Math.round(alvo * (1 - Math.pow(1 - p, 3)));
      el.textContent = v + m[2]; if (p < 1) requestAnimationFrame(passo);
    };
    el.textContent = '0' + m[2]; requestAnimationFrame(passo);
  };
  const varre = (raiz) => raiz.querySelectorAll('#aStat b').forEach(conta); // nas telas de trabalho (consultor/gestão) o número aparece já certo

  const obs = new MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { varre(n.parentElement || n); marca(n); }
  });
  const ini = () => {
    varre(document); marca(document); obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => document.querySelectorAll('.rv:not(.vis)').forEach((e) => { if (e.getBoundingClientRect().top < innerHeight * 1.2) e.classList.add('vis'); }), 2500);
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', ini) : ini();

  /* atualização em segundo plano não anima: chame fzQuiet(() => recarrega()) */
  window.fzQuiet = async (fn) => {
    const h = document.documentElement; h.classList.add('quiet');
    try { await fn(); } finally { requestAnimationFrame(() => requestAnimationFrame(() => h.classList.remove('quiet'))); }
  };
})();
