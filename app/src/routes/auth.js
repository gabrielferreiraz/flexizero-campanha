import { pool } from '../db.js';
import { cfg } from '../config.js';
import { conferirSenha, novoToken, hashToken } from '../lib/auth.js';
import { nacional, celularValido, comPais } from '../lib/phone.js';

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

  // Login rapido do consultor: nome + celular cadastrados pela gestao. O aparelho fica lembrado (cookie longo).
  const falhas = new Map(); // celular -> { n, ate }  (trava curta contra tentativa de adivinhar)
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').trim().split(/\s+/)[0] || '';
  app.post('/login-rapido', {
    config: { rateLimit: { max: cfg.rate(10), timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', required: ['nome', 'telefone'],
        properties: { nome: { type: 'string', maxLength: 200 }, telefone: { type: 'string', maxLength: 40 } },
      },
    },
  }, async (req, reply) => {
    const tel = nacional(req.body.telefone);
    const generico = () => reply.code(401).send({ erro: 'Nome ou celular não conferem. Confira com a gestão se você já foi cadastrado.' });
    if (!celularValido(tel)) return generico();
    const chave = comPais(tel);
    const f = falhas.get(chave);
    if (f && f.n >= 8 && f.ate > Date.now()) return reply.code(429).send({ erro: 'Muitas tentativas. Tente de novo em alguns minutos.' });
    const { rows: [u] } = await pool.query(`SELECT id, nome, papel FROM usuarios WHERE telefone = $1 AND papel = 'consultor' AND ativo`, [chave]);
    if (!u || !norm(req.body.nome) || norm(req.body.nome) !== norm(u.nome)) {
      falhas.set(chave, { n: (f && f.ate > Date.now() ? f.n : 0) + 1, ate: Date.now() + 15 * 60_000 });
      if (falhas.size > 5000) falhas.clear();
      return generico();
    }
    falhas.delete(chave);
    const token = novoToken();
    await pool.query(
      `INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
      [hashToken(token), u.id, String(cfg.sessaoRapidaDias)],
    );
    reply.setCookie('fz_sid', token, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: cfg.cookieSecure, maxAge: cfg.sessaoRapidaDias * 86400,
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
