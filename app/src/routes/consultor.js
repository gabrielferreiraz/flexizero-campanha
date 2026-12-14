import { pool, tx } from '../db.js';
import { cfg } from '../config.js';
import { competenciaSeguinte } from '../lib/dates.js';
import { hashTelefone, nacional, celularValido, comPais } from '../lib/phone.js';
import { novoCodigo } from '../lib/auth.js';
import { suprimido } from '../lib/suprimido.js';
import { dataSP } from '../lib/dates.js';

const primeiroNome = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const limparNome = (n) => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);

// Funil: nenhuma etapa pode ser pulada. Reabrir so o gestor (rotas em gestao.js).
export const TRANSICOES = {
  nova: ['contatado', 'perdida', 'optout'],
  contatado: ['negociacao', 'perdida', 'optout'],
  negociacao: ['fechou', 'perdida', 'optout'],
};

const ROTULO = { nova: 'Nova', contatado: 'Contatado', negociacao: 'Em negociação', fechou: 'Fechou', perdida: 'Perdida', optout: 'Não quer contato' };

export default async function (app) {
  app.addHook('onRequest', app.exigir('consultor'));

  app.get('/resumo', async (req) => {
    const { rows } = await pool.query(
      `SELECT status, count(*)::int AS n,
              count(*) FILTER (WHERE status = 'nova' AND origem = 'indicacao' AND criado_em < now() - interval '2 hours')::int AS atrasadas
         FROM indicacoes WHERE consultor_id = $1 GROUP BY status`,
      [req.usuario.id],
    );
    const por = Object.fromEntries(rows.map((r) => [r.status, r.n]));
    const { rows: [eu] } = await pool.query('SELECT codigo_link FROM usuarios WHERE id = $1', [req.usuario.id]);
    const { rows: [v] } = await pool.query(
      `SELECT COALESCE(sum(aberturas), 0)::int AS n FROM visitas_link WHERE consultor_id = $1 AND dia > ($2::date - 7)`,
      [req.usuario.id, dataSP()]);
    return {
      meuLink: eu?.codigo_link ? `${cfg.publicBaseUrl}/c/${eu.codigo_link}` : null,
      aberturas7d: v.n,
      contagem: por,
      atrasadas: rows.find((r) => r.status === 'nova')?.atrasadas ?? 0,
      rotulos: ROTULO,
      creditoBase: cfg.creditoBase,
    };
  });

  app.get('/leads', {
    schema: { querystring: { type: 'object', properties: { status: { type: 'string', enum: Object.keys(ROTULO) } } } },
  }, async (req) => {
    const params = [req.usuario.id];
    let filtro = '';
    if (req.query.status) { params.push(req.query.status); filtro = 'AND i.status = $2'; }
    const { rows } = await pool.query(
      `SELECT i.id, i.nome, i.telefone, i.status, i.motivo, i.criado_em, i.origem, a.nome AS indicado_por
         FROM indicacoes i LEFT JOIN associados a ON a.id = i.associado_id
        WHERE i.consultor_id = $1 ${filtro}
        ORDER BY (i.status = 'nova') DESC, CASE WHEN i.status = 'nova' THEN i.criado_em END ASC, i.criado_em DESC
        LIMIT 500`,
      params,
    );
    return {
      leads: rows.map((r) => ({
        id: r.id, nome: r.nome, telefone: r.telefone, status: r.status, motivo: r.motivo,
        criadoEm: r.criado_em, indicadoPor: r.indicado_por, origem: r.origem,
        proximos: TRANSICOES[r.status] || [],
      })),
    };
  });

  app.patch('/leads/:id/status', {
    schema: {
      params: { type: 'object', properties: { id: { type: 'integer' } } },
      body: {
        type: 'object', required: ['status'],
        properties: {
          status: { type: 'string', enum: Object.keys(ROTULO) },
          motivo: { type: 'string', maxLength: 200 },
          mensalidade: { type: 'number', exclusiveMinimum: 0, maximum: 5000 },
        },
      },
    },
  }, async (req, reply) => {
    const { status, motivo, mensalidade } = req.body;
    const fail = (codigo, erro) => reply.code(codigo).send({ erro });

    return tx(async (db) => {
      const { rows } = await db.query(
        `SELECT i.*, a.mensalidade AS mensalidade_associado
           FROM indicacoes i LEFT JOIN associados a ON a.id = i.associado_id
          WHERE i.id = $1 AND i.consultor_id = $2 FOR UPDATE OF i`,
        [req.params.id, req.usuario.id],
      );
      const l = rows[0];
      if (!l) return fail(404, 'Indicação não encontrada.');
      if (!(TRANSICOES[l.status] || []).includes(status)) {
        return fail(409, `Não dá para mudar de "${ROTULO[l.status]}" para "${ROTULO[status]}".`);
      }
      if (status === 'perdida' && !String(motivo || '').trim()) return fail(400, 'Informe o motivo.');
      if (status === 'fechou' && l.origem === 'indicacao' && cfg.creditoBase === 'indicado' && !mensalidade) {
        return fail(400, 'Informe a mensalidade do indicado.');
      }

      if (status === 'optout') {
        await db.query('INSERT INTO supressao (telefone_hash) VALUES ($1) ON CONFLICT DO NOTHING', [hashTelefone(l.telefone)]);
        await db.query(
          `UPDATE indicacoes SET status = 'optout', nome = 'Removido', telefone = 'removido-' || id, atualizado_em = now() WHERE id = $1`,
          [l.id],
        );
      } else {
        await db.query(
          `UPDATE indicacoes SET status = $2, motivo = COALESCE($3, motivo), mensalidade_indicado = COALESCE($4, mensalidade_indicado), atualizado_em = now() WHERE id = $1`,
          [l.id, status, status === 'perdida' ? String(motivo).trim() : null, status === 'fechou' ? mensalidade : null],
        );
      }
      await db.query(
        'INSERT INTO indicacao_eventos (indicacao_id, usuario_id, de_status, para_status, detalhe) VALUES ($1, $2, $3, $4, $5)',
        [l.id, req.usuario.id, l.status, status, status === 'perdida' ? String(motivo).trim() : null],
      );

      // "Fechou" gera um credito PENDENTE. Quem aprova e o financeiro, nunca o consultor.
      if (status === 'fechou' && l.origem === 'indicacao') {
        const base = cfg.creditoBase === 'indicado' ? mensalidade : l.mensalidade_associado;
        const calc = base ? Math.round(base * cfg.creditoPct) / 100 : null;
        const valor = calc && calc > 0 ? calc : null;
        await db.query(
          `INSERT INTO creditos (indicacao_id, associado_id, valor, competencia) VALUES ($1, $2, $3, $4)
           ON CONFLICT (indicacao_id) DO UPDATE SET status = 'pendente', valor = EXCLUDED.valor, competencia = EXCLUDED.competencia, decidido_por = NULL, decidido_em = NULL
             WHERE creditos.status = 'estornado'`,
          [l.id, l.associado_id, valor, competenciaSeguinte()],
        );
      }

      // Quem fechou ja vira associado, com link pessoal, sem ninguem cadastrar nada. O consultor so toca em "Enviar link".
      let associado = null;
      if (status === 'fechou') {
        await db.query(
          `INSERT INTO associados (codigo, nome, telefone, consultor_id, origem, verificado)
           VALUES ($1, $2, $3, $4, 'fechamento', false) ON CONFLICT (telefone) DO NOTHING`,
          [novoCodigo(10), l.nome, l.telefone, req.usuario.id]);
        const { rows: [a] } = await db.query('SELECT id, nome, telefone, codigo FROM associados WHERE telefone = $1', [l.telefone]);
        if (a) associado = { id: a.id, nome: a.nome, telefone: a.telefone, link: `${cfg.publicBaseUrl}/i/${a.codigo}` };
      }
      return { ok: true, status, associado };
    });
  });

  const linkDe = (codigo) => `${cfg.publicBaseUrl}/i/${codigo}`;

  // Carteira montada sozinha: quem abriu o link, indicou ou fechou. Primeiro quem abriu e ainda nao indicou.
  app.get('/associados', async (req) => {
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT a.id, a.nome, a.telefone, a.cidade, a.codigo, a.origem, a.verificado, a.aberturas, a.ultima_abertura_em, a.indicou_em, a.link_enviado_em,
                (SELECT count(*)::int FROM indicacoes i WHERE i.associado_id = a.id) AS indicacoes
           FROM associados a WHERE a.consultor_id = $1 AND a.ativo) t
        ORDER BY (aberturas > 0 AND indicacoes = 0) DESC, ultima_abertura_em DESC NULLS LAST, nome
        LIMIT 1000`,
      [req.usuario.id]);
    return {
      associados: rows.map((a) => ({
        id: a.id, nome: a.nome, telefone: a.telefone, cidade: a.cidade, origem: a.origem, verificado: a.verificado,
        aberturas: a.aberturas, ultimaAberturaEm: a.ultima_abertura_em, indicouEm: a.indicou_em,
        linkEnviadoEm: a.link_enviado_em, indicacoes: a.indicacoes, link: linkDe(a.codigo),
      })),
    };
  });

  // Cadastro rapido: um cliente novo fechado fora do sistema. So nome e telefone.
  app.post('/associados', {
    schema: {
      body: {
        type: 'object', required: ['nome', 'telefone'],
        properties: { nome: { type: 'string', maxLength: 2000 }, telefone: { type: 'string', maxLength: 40 } },
      },
    },
  }, async (req, reply) => {
    const nome = limparNome(req.body.nome);
    const tel = nacional(req.body.telefone);
    if (nome.length < 2) return reply.code(400).send({ erro: 'Informe o nome do cliente.' });
    if (!celularValido(tel)) return reply.code(400).send({ erro: 'Telefone inválido. Use DDD e celular, como (49) 99999-9999.' });
    const e164 = comPais(tel);
    return tx(async (db) => {
      if (await suprimido(db, e164)) return reply.code(409).send({ erro: 'Este número pediu para não ser contatado.' });
      const { rows: [ex] } = await db.query('SELECT id, nome, codigo, consultor_id, ativo FROM associados WHERE telefone = $1', [e164]);
      if (ex) {
        // Só devolve o link de quem já é da própria carteira. Associado de outro consultor ou sem dono é com a gestão.
        if (ex.ativo && ex.consultor_id === req.usuario.id) return { associado: { id: ex.id, nome: ex.nome, telefone: e164, link: linkDe(ex.codigo) }, jaExistia: true };
        return reply.code(409).send({ erro: 'Este telefone já está cadastrado e não está na sua carteira. Fale com a gestão.' });
      }
      const { rows: [a] } = await db.query(
        `INSERT INTO associados (codigo, nome, telefone, consultor_id, origem, verificado)
         VALUES ($1, $2, $3, $4, 'cadastro_rapido', false) ON CONFLICT (telefone) DO NOTHING RETURNING id, nome, codigo`,
        [novoCodigo(10), nome, e164, req.usuario.id]);
      if (!a) return reply.code(409).send({ erro: 'Este telefone já está cadastrado. Tente de novo.' });
      return { associado: { id: a.id, nome: a.nome, telefone: e164, link: linkDe(a.codigo) }, jaExistia: false };
    });
  });

  // Possiveis clientes: viram leads proprios do consultor (sem indicador, sem desconto).
  async function prospectar(req) {
    const r = { novos: 0, jaAssociado: 0, jaEmAtendimento: 0, suprimidos: 0, invalidos: 0 };
    const vistos = new Set();
    for (const c of req.body.contatos) {
      const tel = nacional(c.telefone);
      if (!celularValido(tel) || vistos.has(tel)) { r.invalidos++; continue; }
      vistos.add(tel);
      const e164 = comPais(tel);
      const nome = limparNome(c.nome);
      await tx(async (db) => {
        if (await suprimido(db, e164)) { r.suprimidos++; return; }
        const as = await db.query('SELECT 1 FROM associados WHERE telefone = $1', [e164]);
        if (as.rowCount) { r.jaAssociado++; return; }
        const ins = await db.query(
          `INSERT INTO indicacoes (associado_id, consultor_id, nome, telefone, origem, regra_roteamento)
           VALUES (NULL, $1, $2, $3, 'prospeccao', 'agenda') ON CONFLICT (telefone) WHERE status NOT IN ('perdida','optout') DO NOTHING RETURNING id`,
          [req.usuario.id, nome.length >= 2 ? nome : `Contato final ${tel.slice(-4)}`, e164]);
        if (ins.rowCount) r.novos++; else r.jaEmAtendimento++;
      });
    }
    return r;
  }

  // Importacao em massa da agenda do consultor (seletor de contatos ou lista colada).
  // Entram nao verificados: o financeiro confirma o associado antes de aprovar qualquer credito.
  app.post('/associados/lote', {
    schema: {
      body: {
        type: 'object', required: ['contatos'],
        properties: {
          destino: { type: 'string', enum: ['associado', 'prospeccao'] },
          contatos: {
            type: 'array', maxItems: 500,
            items: { type: 'object', required: ['telefone'], properties: { nome: { type: 'string', maxLength: 2000 }, telefone: { type: 'string', maxLength: 40 } } },
          },
        },
      },
    },
  }, async (req) => {
    if (req.body.destino === 'prospeccao') return prospectar(req);
    const r = { novos: 0, jaNaCarteira: 0, deOutro: 0, invalidos: 0 };
    const vistos = new Set();
    for (const c of req.body.contatos) {
      const tel = nacional(c.telefone);
      if (!celularValido(tel) || vistos.has(tel)) { r.invalidos++; continue; }
      vistos.add(tel);
      const e164 = comPais(tel);
      const nome = limparNome(c.nome) || `Contato final ${tel.slice(-4)}`;
      await tx(async (db) => {
        if (await suprimido(db, e164)) { r.invalidos++; return; }
        const { rows: [ex] } = await db.query('SELECT id, consultor_id, ativo FROM associados WHERE telefone = $1', [e164]);
        if (ex) {
          if (ex.ativo && ex.consultor_id === req.usuario.id) r.jaNaCarteira++; else r.deOutro++; // sem dono também conta como "de outro": quem atribui é a gestão
          return;
        }
        const ins = await db.query(
          `INSERT INTO associados (codigo, nome, telefone, consultor_id, origem, verificado)
           VALUES ($1, $2, $3, $4, 'cadastro_rapido', false) ON CONFLICT (telefone) DO NOTHING RETURNING id`,
          [novoCodigo(10), nome.length < 2 ? `Contato final ${tel.slice(-4)}` : nome, e164, req.usuario.id]);
        if (ins.rowCount) r.novos++; else r.deOutro++;
      });
    }
    return r;
  });

  app.post('/associados/:id/link-enviado', { schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } } }, async (req, reply) => {
    const r = await pool.query('UPDATE associados SET link_enviado_em = now() WHERE id = $1 AND consultor_id = $2', [req.params.id, req.usuario.id]);
    if (!r.rowCount) return reply.code(404).send({ erro: 'Associado não encontrado.' });
    return { ok: true };
  });
}
