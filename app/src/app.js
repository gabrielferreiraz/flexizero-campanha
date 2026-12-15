import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { cfg } from './config.js';
import { pool } from './db.js';
import { hashToken } from './lib/auth.js';
import authRoutes from './routes/auth.js';
import publicRoutes from './routes/public.js';
import consultorRoutes from './routes/consultor.js';
import gestaoRoutes from './routes/gestao.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export async function buildApp({ logger = true } = {}) {
  // Nao logamos URL de requisicao: o codigo do associado e telefones nao devem ir para os logs.
  const app = Fastify({
    logger: logger ? { level: 'info' } : false,
    disableRequestLogging: true,
    trustProxy: cfg.trustProxy,
    ignoreTrailingSlash: true,
    bodyLimit: 512 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: 240, timeWindow: '1 minute' });

  // Defesa contra CSRF alem do SameSite=Lax: se houver Origin, ele precisa ser o proprio site.
  app.addHook('onRequest', async (req, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try { host = new URL(origin).host; } catch { /* origem invalida */ }
      if (host !== req.headers.host) return reply.code(403).send({ erro: 'Origem nao permitida.' });
    }
  });

  // Sessao do usuario interno (consultor, gestor, financeiro)
  app.decorateRequest('usuario', null);
  app.addHook('onRequest', async (req) => {
    const token = req.cookies?.fz_sid;
    if (!token) return;
    const { rows } = await pool.query(
      `SELECT u.id, u.nome, u.email, u.papel
         FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
        WHERE s.token_hash = $1 AND s.expira_em > now() AND u.ativo`,
      [hashToken(token)],
    );
    req.usuario = rows[0] || null;
  });

  app.decorate('exigir', (...papeis) => async (req, reply) => {
    if (!req.usuario) return reply.code(401).send({ erro: 'Entre na sua conta para continuar.' });
    if (papeis.length && !papeis.includes(req.usuario.papel)) {
      return reply.code(403).send({ erro: 'Voce nao tem acesso a esta area.' });
    }
  });

  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err.statusCode && err.statusCode < 500) {
      const msg = err.validation ? 'Confira os dados e tente de novo.'
        : err.statusCode === 429 ? 'Muitas tentativas. Aguarde um instante e tente de novo.'
        : err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ? 'Pedido inválido.'
        : err.statusCode === 413 ? 'Arquivo grande demais.' : err.message;
      return reply.code(err.statusCode).send({ erro: msg });
    }
    app.log.error({ err: { message: err.message, code: err.code } }, 'erro inesperado');
    return reply.code(500).send({ erro: 'Algo deu errado. Tente de novo em instantes.' });
  });

  app.get('/api/health', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });

  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(publicRoutes, { prefix: '/api/public' });
  await app.register(consultorRoutes, { prefix: '/api/consultor' });
  await app.register(gestaoRoutes, { prefix: '/api/gestao' });

  // Front-end estatico e paginas do app (uma unica pagina, o JS escolhe a tela pelo caminho)
  await app.register(fastifyStatic, { root: publicDir, index: false, maxAge: '1h' });
  const pagina = async (req, reply) => reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').sendFile('index.html', { maxAge: 0 });
  // PWA: o SW precisa sempre revalidar (senao o navegador demora a ver versao nova) e controlar o site todo.
  app.get('/sw.js', async (req, reply) => reply
    .header('Cache-Control', 'no-cache')
    .header('Service-Worker-Allowed', '/')
    .type('text/javascript; charset=utf-8')
    .sendFile('sw.js', { maxAge: 0 }));
  app.get('/manifest.webmanifest', async (req, reply) => reply
    .header('Cache-Control', 'no-cache')
    .type('application/manifest+json; charset=utf-8')
    .sendFile('manifest.webmanifest', { maxAge: 0 }));
  for (const rota of ['/', '/i/:codigo', '/c/:codigo', '/consultor', '/gestao', '/sair']) app.get(rota, pagina);

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ erro: 'Nao encontrado.' });
    return reply.code(404).type('text/plain').send('Pagina nao encontrada.');
  });

  return app;
}
