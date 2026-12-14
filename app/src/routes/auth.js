import { pool } from '../db.js';
import { cfg } from '../config.js';
import { conferirSenha, novoToken, hashToken } from '../lib/auth.js';

// Hash fixo para gastar o mesmo tempo quando o e-mail nao existe (evita descobrir e-mails pelo tempo de resposta)
const HASH_FALSO = 'scrypt$16384$00000000000000000000000000000000$' + '00'.repeat(64);

export default async function (app) {
  app.post('/login', {
    config: { rateLimit: { max: cfg.rate(10), timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', required: ['email', 'senha'],
        properties: { email: { type: 'string', maxLength: 200 }, senha: { type: 'string', maxLength: 200 } },
      },
    },
  }, async (req, reply) => {
    const email = req.body.email.trim().toLowerCase();
    const { rows } = await pool.query('SELECT id, nome, email, papel, senha_hash FROM usuarios WHERE email = $1 AND ativo', [email]);
    const u = rows[0];
    const ok = await conferirSenha(req.body.senha, u ? u.senha_hash : HASH_FALSO);
    if (!u || !ok) return reply.code(401).send({ erro: 'E-mail ou senha incorretos.' });

    const token = novoToken();
    await pool.query(
      `INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
      [hashToken(token), u.id, String(cfg.sessaoDias)],
    );
    reply.setCookie('fz_sid', token, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: cfg.cookieSecure, maxAge: cfg.sessaoDias * 86400,
    });
    return { usuario: { id: u.id, nome: u.nome, papel: u.papel } };
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies?.fz_sid;
    if (token) await pool.query('DELETE FROM sessoes WHERE token_hash = $1', [hashToken(token)]);
    reply.clearCookie('fz_sid', { path: '/' });
    return { ok: true };
  });

  app.get('/me', { preHandler: app.exigir() }, async (req) => ({
    usuario: { id: req.usuario.id, nome: req.usuario.nome, papel: req.usuario.papel },
  }));
}
