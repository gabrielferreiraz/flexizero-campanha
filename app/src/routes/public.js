import { suprimido } from '../lib/suprimido.js';
import { pool, tx } from '../db.js';
import { cfg } from '../config.js';
import { nacional, celularValido, comPais, hashTelefone } from '../lib/phone.js';
import { competenciaSeguinte, dataSP } from '../lib/dates.js';
import { novoCodigo, hashToken } from '../lib/auth.js';

const primeiroNome = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const limparNome = (n) => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
const CODIGO_PESSOAL = /^[A-Z2-7]{10}$/;   // link pessoal do associado (credencial forte)
const CODIGO_APARELHO = /^[A-Z2-7]{24}$/;  // credencial de aparelho (fraca)
const CODIGO_CONSULTOR = /^[A-Z0-9]{10}$/;

/**
 * Resolve a credencial da URL. Link pessoal = acesso total ao painel do associado.
 * Credencial de aparelho (quem digitou o telefone) so enxerga o que enviou daquele aparelho.
 */
async function resolver(cred, db = pool) {
  const c = String(cred || '');
  if (CODIGO_PESSOAL.test(c)) {
    const { rows } = await db.query(
      `SELECT a.id, a.nome, a.telefone, a.consultor_id, a.verificado, u.nome AS consultor_nome
         FROM associados a LEFT JOIN usuarios u ON u.id = a.consultor_id
        WHERE a.codigo = $1 AND a.ativo`, [c]);
    return rows[0] ? { a: rows[0], forte: true, acessoHash: null } : null;
  }
  if (CODIGO_APARELHO.test(c)) {
    const h = hashToken(c);
    const { rows } = await db.query(
      `SELECT a.id, a.nome, a.telefone, a.consultor_id, a.verificado, u.nome AS consultor_nome
         FROM acessos x JOIN associados a ON a.id = x.associado_id LEFT JOIN usuarios u ON u.id = a.consultor_id
        WHERE x.token_hash = $1 AND a.ativo`, [h]);
    return rows[0] ? { a: rows[0], forte: false, acessoHash: h } : null;
  }
  return null;
}

/** Carteira do associado; sem consultor, o rodizio escolhe quem tem menos leads em aberto. */
async function escolherConsultor(db, associado) {
  if (associado.consultor_id) {
    const { rows } = await db.query(`SELECT id FROM usuarios WHERE id = $1 AND ativo AND papel = 'consultor'`, [associado.consultor_id]);
    if (rows[0]) return { id: rows[0].id, regra: 'carteira' };
  }
  const { rows } = await db.query(
    `SELECT u.id FROM usuarios u
      WHERE u.ativo AND u.papel = 'consultor'
      ORDER BY (SELECT count(*) FROM indicacoes i WHERE i.consultor_id = u.id AND i.status IN ('nova','contatado','negociacao')), u.id
      LIMIT 1`,
  );
  return { id: rows[0]?.id ?? null, regra: 'rodizio' };
}

/** Link do consultor. 'geral' e o link da campanha (flyer, QR): sem consultor fixo. */
async function consultorDoLink(codigo) {
  const c = String(codigo || '').toUpperCase();
  if (c === 'GERAL') return { id: 0, nome: null };
  if (!CODIGO_CONSULTOR.test(c)) return null;
  const { rows } = await pool.query(`SELECT id, nome FROM usuarios WHERE codigo_link = $1 AND ativo AND papel = 'consultor'`, [c]);
  return rows[0] || null;
}

const FRIENDLY = {
  nova: 'Aguardando contato',
  contatado: 'Em contato',
  negociacao: 'Em conversa',
  fechou: 'Fechou',
  perdida: 'Não avançou',
  optout: 'Sem contato',
};

export default async function (app) {
  const naoEncontrado = (reply) => reply.code(404).send({ erro: 'Link inválido. Peça um novo ao seu consultor.' });

  /* ------------------------------ link do consultor / campanha ------------------------------ */
  app.get('/c/:codigo', async (req, reply) => {
    const c = await consultorDoLink(req.params.codigo);
    if (!c) return naoEncontrado(reply);
    await pool.query(
      `INSERT INTO visitas_link (consultor_id, dia, aberturas) VALUES ($1, $2, 1)
       ON CONFLICT (consultor_id, dia) DO UPDATE SET aberturas = visitas_link.aberturas + 1`,
      [c.id, dataSP()]);
    return { consultor: c.nome ? primeiroNome(c.nome) : null, maxPorEnvio: cfg.maxPorEnvio, base: cfg.creditoBase };
  });

  // O associado se identifica uma unica vez (nome + WhatsApp). Nao devolvemos o link pessoal de ninguem:
  // quem digita o telefone recebe so uma credencial de aparelho.
  app.post('/c/:codigo/identificar', {
    config: { rateLimit: { max: cfg.rate(10), timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', required: ['nome', 'telefone'],
        properties: { nome: { type: 'string', maxLength: 2000 }, telefone: { type: 'string', maxLength: 40 } },
      },
    },
  }, async (req, reply) => {
    const c = await consultorDoLink(req.params.codigo);
    if (!c) return naoEncontrado(reply);
    const nome = limparNome(req.body.nome);
    const tel = nacional(req.body.telefone);
    if (nome.length < 2) return reply.code(400).send({ erro: 'Informe o seu nome.' });
    if (!celularValido(tel)) return reply.code(400).send({ erro: 'Confira o seu WhatsApp: use DDD e celular, como (67) 99999-9999.' });
    const e164 = comPais(tel);

    const token = novoCodigo(24);
    const ok = await tx(async (db) => {
      if (await suprimido(db, e164)) return false;
      let { rows: [a] } = await db.query('SELECT id, ativo FROM associados WHERE telefone = $1', [e164]);
      if (a && !a.ativo) return false;
      if (!a) {
        // Novo associado pelo link: fica com o consultor do link (ou sem consultor, no link geral) e nao verificado.
        ({ rows: [a] } = await db.query(
          `INSERT INTO associados (codigo, nome, telefone, consultor_id, origem, verificado)
           VALUES ($1, $2, $3, $4, 'link', false) ON CONFLICT (telefone) DO UPDATE SET telefone = EXCLUDED.telefone RETURNING id`,
          [novoCodigo(10), nome, e164, c.id || null]));
      }
      await db.query('INSERT INTO acessos (token_hash, associado_id) VALUES ($1, $2)', [hashToken(token), a.id]);
      return true;
    });
    if (!ok) return reply.code(403).send({ erro: 'Não foi possível identificar este número. Fale com o seu consultor.' });
    return { token, nome: primeiroNome(nome) }; // o nome devolvido é o que a pessoa digitou, nunca o cadastrado
  });

  /* ------------------------------ painel do associado ------------------------------ */
  app.get('/associado/:codigo', async (req, reply) => {
    const r = await resolver(req.params.codigo);
    if (!r) return naoEncontrado(reply);
    // conta a abertura (no maximo uma a cada 30 minutos por associado)
    await pool.query(
      `UPDATE associados SET aberturas = aberturas + 1, primeira_abertura_em = COALESCE(primeira_abertura_em, now()), ultima_abertura_em = now()
        WHERE id = $1 AND (ultima_abertura_em IS NULL OR ultima_abertura_em < now() - interval '30 minutes')`,
      [r.a.id]);
    return {
      nome: r.forte ? primeiroNome(r.a.nome) : null,
      consultor: r.forte && r.a.consultor_nome ? primeiroNome(r.a.consultor_nome) : null,
      maxPorEnvio: cfg.maxPorEnvio,
      base: cfg.creditoBase,
      forte: r.forte,
    };
  });

  app.get('/associado/:codigo/indicados', async (req, reply) => {
    const r = await resolver(req.params.codigo);
    if (!r) return naoEncontrado(reply);
    const a = r.a;
    // credencial de aparelho: so as indicacoes feitas daquele aparelho
    const filtro = r.forte ? '' : 'AND i.acesso_hash = $2';
    const params = r.forte ? [a.id] : [a.id, r.acessoHash];
    const { rows } = await pool.query(
      `SELECT i.nome, i.status, i.criado_em
         FROM indicacoes i
        WHERE i.associado_id = $1 AND i.status <> 'optout' ${filtro}
        ORDER BY i.criado_em DESC LIMIT 200`, params);
    const competencia = competenciaSeguinte();
    const filtroCred = r.forte ? '' : 'AND i.acesso_hash = $3';
    const paramsCred = r.forte ? [a.id, competencia] : [a.id, competencia, r.acessoHash];
    const { rows: [soma] } = await pool.query(
      `SELECT count(*)::int AS fechadas, sum(c.valor) AS valor, bool_or(c.valor IS NULL) AS sem_valor
         FROM creditos c JOIN indicacoes i ON i.id = c.indicacao_id
        WHERE c.associado_id = $1 AND c.competencia = $2 AND c.status <> 'estornado' ${filtroCred}`,
      paramsCred);
    return {
      competencia,
      fechadas: soma.fechadas,
      // o valor do desconto so aparece para quem entrou pelo link pessoal
      valorPrevisto: r.forte ? (soma.sem_valor ? null : soma.valor ?? 0) : null,
      indicados: rows.map((x) => ({ nome: x.nome, status: x.status, rotulo: FRIENDLY[x.status], criadoEm: x.criado_em })),
    };
  });

  app.post('/associado/:codigo/indicar', {
    config: { rateLimit: { max: cfg.rate(20), timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', required: ['contatos', 'consentimento'],
        properties: {
          consentimento: { type: 'boolean' },
          chave: { type: 'string', minLength: 8, maxLength: 64 },
          contatos: {
            type: 'array', minItems: 1, maxItems: cfg.maxPorEnvio,
            items: { type: 'object', required: ['nome', 'tel'], properties: { nome: { type: 'string', maxLength: 2000 }, tel: { type: 'string', maxLength: 40 } } },
          },
        },
      },
    },
  }, async (req, reply) => {
    const r = await resolver(req.params.codigo);
    if (!r) return naoEncontrado(reply);
    const assoc = r.a;
    if (req.body.consentimento !== true) return reply.code(400).send({ erro: 'Confirme o aviso para enviar as indicações.' });
    const chave = req.body.chave ? `${assoc.id}:${req.body.chave}` : null;

    if (chave) {
      const { rows } = await pool.query('SELECT resposta FROM idempotencia WHERE chave = $1', [chave]);
      if (rows[0]) return rows[0].resposta;
    }

    // Quem ainda nao foi confirmado como associado tem um limite diario menor.
    const limite = assoc.verificado ? cfg.maxPorDia : cfg.maxPorDiaNaoVerificado;
    const { rows: [dia] } = await pool.query(
      `SELECT count(*)::int AS n FROM indicacoes WHERE associado_id = $1 AND criado_em > now() - interval '24 hours'`,
      [assoc.id]);
    if (dia.n + req.body.contatos.length > limite) {
      return reply.code(429).send({ erro: 'Você atingiu o limite de indicações por dia. Tente novamente amanhã.' });
    }

    const resposta = await tx(async (db) => {
      const ignorados = [];
      const vistos = new Set();
      let enviados = 0;
      for (const c of req.body.contatos) {
        const nome = limparNome(c.nome);
        const tel = nacional(c.tel);
        if (nome.length < 2 || !celularValido(tel)) { ignorados.push({ nome: nome || '(sem nome)', motivo: 'invalido' }); continue; }
        const e164 = comPais(tel);
        if (e164 === assoc.telefone) { ignorados.push({ nome, motivo: 'proprio' }); continue; }
        if (vistos.has(e164)) { ignorados.push({ nome, motivo: 'repetido' }); continue; }
        vistos.add(e164);

        // Quem pediu para nao ser contatado, ou ja e associado, nunca entra. A resposta e a mesma
        // para os dois casos para nao revelar quem e associado nem quem indicou primeiro.
        const sup = await db.query('SELECT 1 FROM supressao WHERE telefone_hash = $1', [hashTelefone(e164)]);
        const jaAssoc = await db.query('SELECT 1 FROM associados WHERE telefone = $1', [e164]);
        if (sup.rowCount || jaAssoc.rowCount) { ignorados.push({ nome, motivo: 'ja_recebido' }); continue; }

        const rota = await escolherConsultor(db, assoc);
        const ins = await db.query(
          `INSERT INTO indicacoes (associado_id, consultor_id, nome, telefone, regra_roteamento, acesso_hash)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (telefone) WHERE status NOT IN ('perdida','optout') DO NOTHING
           RETURNING id`,
          [assoc.id, rota.id, nome, e164, rota.regra, r.acessoHash]);
        if (!ins.rowCount) { ignorados.push({ nome, motivo: 'ja_recebido' }); continue; }
        await db.query(`INSERT INTO indicacao_eventos (indicacao_id, para_status, detalhe) VALUES ($1, 'nova', $2)`, [ins.rows[0].id, `roteamento: ${rota.regra}`]);
        enviados++;
      }
      if (enviados) await db.query('UPDATE associados SET indicou_em = COALESCE(indicou_em, now()) WHERE id = $1', [assoc.id]);
      const out = { enviados, ignorados };
      if (chave) await db.query('INSERT INTO idempotencia (chave, associado_id, resposta) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [chave, assoc.id, out]);
      return out;
    });
    return resposta;
  });

  // Pedido de exclusao de quem foi indicado (LGPD): nao confirma se o numero existia.
  app.post('/exclusao', {
    config: { rateLimit: { max: cfg.rate(10), timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['telefone'], properties: { telefone: { type: 'string', maxLength: 40 } } } },
  }, async (req) => {
    const tel = nacional(req.body.telefone);
    if (celularValido(tel)) {
      const e164 = comPais(tel);
      await tx(async (db) => {
        await db.query('INSERT INTO supressao (telefone_hash) VALUES ($1) ON CONFLICT DO NOTHING', [hashTelefone(e164)]);
        await db.query(
          `UPDATE indicacoes SET nome = 'Removido', telefone = 'removido-' || id, status = 'optout', atualizado_em = now()
            WHERE telefone = $1 AND status NOT IN ('fechou')`,
          [e164],
        );
      });
    }
    return { ok: true };
  });
}
