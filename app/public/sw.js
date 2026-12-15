/* Service worker do FlexiZero.
 *
 * SUBA A VERSAO a cada release que mexer em css/js/img/offline (README, secao PWA).
 * Regras de seguranca (LGPD): /api/* e qualquer coisa fora desta origem NUNCA passam pelo cache;
 * paginas HTML (que carregam a sessao do usuario) tambem nunca sao guardadas.
 */
const VERSION = 'v1';
const CACHE = `fz-static-${VERSION}`;
const PRECACHE = [
  '/offline.html',
  '/js/offline.js',
  '/img/logo.svg',
  '/img/logo-branco.svg',
  '/img/icons/icon-192.png',
];

self.addEventListener('install', (event) => {
  // Sem skipWaiting automatico: o pwa.js avisa o usuario e pede a troca (mensagem SKIP_WAITING).
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter((n) => n.startsWith('fz-') && n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'GET_VERSION' && event.source) event.source.postMessage({ type: 'VERSION', version: VERSION });
});

const guardavel = (res) => res && res.status === 200 && res.type === 'basic';

// CSS/JS: rede primeiro (revalida mesmo com o cache HTTP de 1h) e cache so como reserva offline.
// Assim index.html novo nunca roda com app.js velho.
async function redePrimeiro(req) {
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (guardavel(res)) { const c = await caches.open(CACHE); c.put(req, res.clone()); }
    return res;
  } catch (err) {
    const em = await caches.match(req);
    if (em) return em;
    throw err;
  }
}

// Imagens/icones/fontes locais: serve do cache e atualiza em segundo plano.
async function velhoEAtualiza(event) {
  const req = event.request;
  const c = await caches.open(CACHE);
  const em = await c.match(req);
  const rede = fetch(req).then((res) => { if (guardavel(res)) c.put(req, res.clone()); return res; });
  if (em) { event.waitUntil(rede.catch(() => {})); return em; }
  return rede;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // fontes do Google etc.: deixa o navegador cuidar
  if (url.pathname.startsWith('/api/')) return; // nunca cacheia dados pessoais/sessao
  if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try { return await fetch(req); } // HTML e no-store no servidor; nao guardamos
      catch {
        return (await caches.match('/offline.html')) || new Response('Sem conexao.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  const ext = url.pathname.split('.').pop().toLowerCase();
  if (req.destination === 'style' || req.destination === 'script' || ext === 'css' || ext === 'js') {
    event.respondWith(redePrimeiro(req));
  } else if (/^(png|jpg|jpeg|webp|svg|ico|woff2?|ttf)$/.test(ext)) {
    event.respondWith(velhoEAtualiza(event));
  }
  // qualquer outra coisa: segue direto para a rede
});
