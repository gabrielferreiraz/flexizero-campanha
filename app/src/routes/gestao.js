import { suprimido } from '../lib/suprimido.js';
import { pool, tx } from '../db.js';
import { cfg } from '../config.js';
import { hashSenha, novoCodigo } from '../lib/auth.js';
import { cfg as config } from '../config.js';
import { nacional, celularValido, comPais } from '../lib/phone.js';
import { competenciaAtual, competenciaDe, mesSeguinteDe } from '../lib/dates.js';

const primeiroNome = (n) => String(n || '').trim().split(/\s+/)[0] || '';

/** Le CSV com ; ou , e aspas simples. Devolve [{linha, campos{}}]. */
export function lerCsv(texto) {
  const limpo = String(texto || '').replace(/^﻿/, '');
  const linhas = limpo.split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) return [];
  const sep = (linhas[0].match(/;/g) || []).length >= (linhas[0].match(/,/g) || []).length ? ';' : ',';
  const dividir = (l) => {
    const out = []; let cur = ''; let aspas = false;
    for (const ch of l) {
      if (ch === '"') aspas = !aspas;
      else if (ch === sep && !aspas) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  const cab = dividir(linhas[0]).map(norm);
  return linhas.slice(1).map((l, i) => {
    const v = dividir(l);
    const campos = {};
    cab.forEach((c, k) => { campos[c] = v[k] ?? ''; });
    return { linha: i + 2, campos };
  });
}

export default async function (app) {
  const gestor = app.exigir('gestor');
  const fin = app.exigir('gestor', 'financeiro');

  /* ------------------------------ resumo ------------------------------ */
  app.get('/resumo', { onRequest: gestor, schema: { querystring: { type: 'object', properties: { mes: { type: 'string' } } } } }, async (req, reply) => {
    const ini = req.query.mes ? competenciaDe(req.query.mes) : competenciaAtual();
    if (!ini) return reply.code(400).send({ erro: 'Mês inválido. Use AAAA-MM.' });
    const fim = mesSeguinteDe(ini);
    const periodo = `i.criado_em >= ($1::date)::timestamp AT TIME ZONE 'America/Campo_Grande' AND i.criado_em < ($2::date)::timestamp AT TIME ZONE 'America/Campo_Grande'`;

    const { rows: [t] } = await pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status <> 'nova')::int AS contatadas,
              count(*) FILTER (WHERE status IN ('negociacao','fechou'))::int AS negociacao,
              count(*) FILTER (WHERE status = 'fechou')::int AS fechadas,
              count(*) FILTER (WHERE status = 'nova' AND criado_em < now() - interval '24 hours')::int AS paradas
         FROM indicacoes i WHERE i.origem = 'indicacao' AND ${periodo}`, [ini, fim]);
    const { rows: consultores } = await pool.query(
      `SELECT u.id, u.nome, count(i.id)::int AS recebidas,
              count(i.id) FILTER (WHERE i.status = 'nova')::int AS sem_contato,
              count(i.id) FILTER (WHERE i.status = 'fechou')::int AS fechadas
         FROM usuarios u LEFT JOIN indicacoes i ON i.consultor_id = u.id AND i.origem = 'indicacao' AND ${periodo}
        WHERE u.papel = 'consultor' AND u.ativo GROUP BY u.id ORDER BY fechadas DESC, recebidas DESC`, [ini, fim]);
    const { rows: associados } = await pool.query(
      `SELECT a.id, a.nome, count(i.id)::int AS recebidas, count(i.id) FILTER (WHERE i.status = 'fechou')::int AS fechadas
         FROM associados a JOIN indicacoes i ON i.associado_id = a.id AND ${periodo}
        GROUP BY a.id ORDER BY fechadas DESC, recebidas DESC LIMIT 10`, [ini, fim]);
    const { rows: cred } = await pool.query(
      `SELECT status, count(*)::int AS n, COALESCE(sum(valor), 0) AS total
         FROM creditos WHERE competencia = $1 GROUP BY status`, [mesSeguinteDe(ini)]);

    const { rows: [at] } = await pool.query(
      `SELECT
         (SELECT COALESCE(sum(aberturas), 0)::int FROM visitas_link WHERE dia >= $1::date AND dia < $2::date) AS aberturas_link,
         (SELECT count(*)::int FROM associados WHERE origem <> 'importado' AND criado_em >= ($1::date)::timestamp AT TIME ZONE 'America/Campo_Grande' AND criado_em < ($2::date)::timestamp AT TIME ZONE 'America/Campo_Grande') AS associados_novos,
         (SELECT count(DISTINCT associado_id)::int FROM indicacoes i WHERE i.origem = 'indicacao' AND ${periodo}) AS indicadores`, [ini, fim]);
    const { rows: [pr] } = await pool.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status <> 'nova')::int AS contatadas, count(*) FILTER (WHERE status = 'fechou')::int AS fechadas
         FROM indicacoes i WHERE i.origem = 'prospeccao' AND ${periodo}`, [ini, fim]);
    return { mes: ini.slice(0, 7), ...t, consultores, associados, creditosDoMesSeguinte: cred,
      ativacao: { aberturasLink: at.aberturas_link, associadosNovos: at.associados_novos, indicadores: at.indicadores },
      prospeccao: pr };
  });

  /* ------------------------------ creditos ------------------------------ */
  app.get('/creditos', { onRequest: fin, schema: { querystring: { type: 'object', properties: { competencia: { type: 'string' }, status: { type: 'string' } } } } }, async (req, reply) => {
    const comp = req.query.competencia ? competenciaDe(req.query.competencia) : mesSeguinteDe(competenciaAtual());
    if (!comp) return reply.code(400).send({ erro: 'Competência inválida. Use AAAA-MM.' });
    const params = [comp];
    let filtro = '';
    if (req.query.status) { params.push(req.query.status); filtro = 'AND c.status = $2'; }
    // O financeiro ve primeiro nome do indicado, sem telefone.
    const { rows } = await pool.query(
      `SELECT c.id, c.valor, c.competencia, c.status, c.observacao, c.decidido_em,
              a.nome AS associado, a.id AS associado_id, a.verificado AS associado_verificado, a.mensalidade AS mensalidade_associado, i.nome AS indicado, i.mensalidade_indicado
         FROM creditos c JOIN associados a ON a.id = c.associado_id JOIN indicacoes i ON i.id = c.indicacao_id
        WHERE c.competencia = $1 ${filtro} ORDER BY c.status, a.nome, c.id`, params);
    const { rows: cap } = await pool.query(
      `SELECT c.associado_id, sum(c.valor) AS soma FROM creditos c WHERE c.competencia = $1 AND c.status IN ('aprovado','aplicado') GROUP BY 1`, [comp]);
    return {
      competencia: comp.slice(0, 7),
      base: cfg.creditoBase,
      creditos: rows.map((r) => ({ ...r, indicado: primeiroNome(r.indicado) })),
      aprovadoPorAssociado: Object.fromEntries(cap.map((c) => [c.associado_id, c.soma])),
    };
  });

  const acaoCredito = (acao) => async (req, reply) => {
    const { valor, observacao } = req.body || {};
    const erro = (c, m) => reply.code(c).send({ erro: m });
    return tx(async (db) => {
      const { rows } = await db.query(
        `SELECT c.*, a.mensalidade, a.verificado FROM creditos c JOIN associados a ON a.id = c.associado_id WHERE c.id = $1 FOR UPDATE OF c`, [req.params.id]);
      const c = rows[0];
      if (!c) return erro(404, 'Crédito não encontrado.');

      const de = { aprovar: ['pendente'], aplicar: ['aprovado'], estornar: ['pendente', 'aprovado', 'aplicado'] }[acao];
      if (!de.includes(c.status)) return erro(409, `Este crédito está "${c.status}" e não pode ser ${acao === 'aprovar' ? 'aprovado' : acao === 'aplicar' ? 'aplicado' : 'estornado'}.`);
      if (acao === 'estornar' && !String(observacao || '').trim()) return erro(400, 'Informe o motivo do estorno.');

      let novoValor = c.valor;
      if (acao === 'aprovar') {
        if (!c.verificado) return reply.code(409).send({ erro: 'Confirme que quem indicou é associado ativo antes de aprovar este desconto.', codigo: 'nao_verificado', associadoId: c.associado_id });
        if (valor !== undefined && valor !== null) novoValor = valor;
        if (novoValor === null || novoValor === undefined) return erro(400, 'Informe o valor do desconto.');
        // Teto: o desconto do mes nao passa de 100% da mensalidade. Trava o associado para duas aprovacoes simultaneas nao furarem o teto.
        await db.query('SELECT 1 FROM associados WHERE id = $1 FOR UPDATE', [c.associado_id]);
        const { rows: [s] } = await db.query(
          `SELECT COALESCE(sum(valor), 0) AS soma, count(*)::int AS qtd FROM creditos WHERE associado_id = $1 AND competencia = $2 AND status IN ('aprovado','aplicado') AND id <> $3`,
          [c.associado_id, c.competencia, c.id]);
        if (c.mensalidade) {
          if (s.soma + novoValor > c.mensalidade + 0.001) {
            return erro(409, `Passa de 100% da mensalidade (R$ ${c.mensalidade.toFixed(2)}). Já aprovado neste mês: R$ ${s.soma.toFixed(2)}. Ajuste o valor.`);
          }
        } else if (s.qtd >= 10) {
          return erro(409, 'Este associado já tem 10 descontos aprovados no mês (100%). Informe a mensalidade dele na importação para o teto exato.');
        }
      }
      const novoStatus = { aprovar: 'aprovado', aplicar: 'aplicado', estornar: 'estornado' }[acao];
      await db.query(
        `UPDATE creditos SET status = $2, valor = $3, decidido_por = $4, decidido_em = now(), observacao = COALESCE($5, observacao) WHERE id = $1`,
        [c.id, novoStatus, novoValor, req.usuario.id, observacao ? String(observacao).slice(0, 200) : null]);
      await db.query(
        `INSERT INTO indicacao_eventos (indicacao_id, usuario_id, detalhe) VALUES ($1, $2, $3)`,
        [c.indicacao_id, req.usuario.id, `credito ${novoStatus}${novoValor != null ? ` R$ ${novoValor}` : ''}`]);
      return { ok: true, status: novoStatus };
    });
  };
  const schemaCredito = {
    params: { type: 'object', properties: { id: { type: 'integer' } } },
    body: { type: 'object', properties: { valor: { type: 'number', minimum: 0, maximum: 5000 }, observacao: { type: 'string', maxLength: 200 } } },
  };
  for (const a of ['aprovar', 'aplicar', 'estornar']) {
    app.post(`/creditos/:id/${a}`, { onRequest: fin, schema: schemaCredito }, acaoCredito(a));
  }

  app.post('/associados/:id/verificar', {
    onRequest: fin,
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } },
  }, async (req, reply) => {
    const r = await pool.query('UPDATE associados SET verificado = true WHERE id = $1', [req.params.id]);
    if (!r.rowCount) return reply.code(404).send({ erro: 'Associado não encontrado.' });
    return { ok: true };
  });

  /** CSV com o link pessoal de cada associado, para a associacao usar em e-mail, SMS ou app. */
  app.get('/associados/links.csv', { onRequest: gestor }, async (req, reply) => {
    const { rows } = await pool.query(
      `SELECT a.nome, a.telefone, a.cidade, u.nome AS consultor, a.codigo FROM associados a LEFT JOIN usuarios u ON u.id = a.consultor_id
        WHERE a.ativo ORDER BY a.nome LIMIT 50000`);
    // protege contra injecao de formula em planilhas
    const cel = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
    const linhas = ['nome;telefone;cidade;consultor;link', ...rows.map((r) => [r.nome, r.telefone, r.cidade, r.consultor, `${config.publicBaseUrl}/i/${r.codigo}`].map(cel).join(';'))];
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="associados-links.csv"').send('\uFEFF' + linhas.join('\r\n'));
  });

  /* ------------------------------ leads (gestor) ------------------------------ */
  app.get('/leads', { onRequest: gestor, schema: { querystring: { type: 'object', properties: { status: { type: 'string' } } } } }, async (req) => {
    const params = []; let filtro = '';
    if (req.query.status) { params.push(req.query.status); filtro = 'WHERE i.status = $1'; }
    const { rows } = await pool.query(
      `SELECT i.id, i.nome, i.telefone, i.status, i.criado_em, i.regra_roteamento, a.nome AS indicado_por, i.origem, u.nome AS consultor
         FROM indicacoes i LEFT JOIN associados a ON a.id = i.associado_id LEFT JOIN usuarios u ON u.id = i.consultor_id
         ${filtro} ORDER BY i.criado_em DESC LIMIT 300`, params);
    return { leads: rows };
  });

  app.post('/leads/:id/reatribuir', {
    onRequest: gestor,
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } }, body: { type: 'object', required: ['consultorId'], properties: { consultorId: { type: 'integer' } } } },
  }, async (req, reply) => {
    return tx(async (db) => {
      const { rows: [u] } = await db.query(`SELECT id FROM usuarios WHERE id = $1 AND papel = 'consultor' AND ativo`, [req.body.consultorId]);
      if (!u) return reply.code(404).send({ erro: 'Consultor não encontrado.' });
      const r = await db.query(
        `UPDATE indicacoes SET consultor_id = $2, atualizado_em = now() WHERE id = $1 AND status IN ('nova','contatado','negociacao') RETURNING id`,
        [req.params.id, u.id]);
      if (!r.rowCount) return reply.code(409).send({ erro: 'Só dá para reatribuir indicações em andamento.' });
      await db.query(`INSERT INTO indicacao_eventos (indicacao_id, usuario_id, detalhe) VALUES ($1, $2, $3)`, [req.params.id, req.usuario.id, `reatribuida para usuario ${u.id}`]);
      return { ok: true };
    });
  });

  /** Reabre uma indicação perdida (volta para "contatado") ou desfaz um "fechou" ainda sem desconto aplicado. */
  app.post('/leads/:id/reabrir', {
    onRequest: gestor,
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } }, body: { type: 'object', required: ['motivo'], properties: { motivo: { type: 'string', minLength: 3, maxLength: 200 } } } },
  }, async (req, reply) => {
    return tx(async (db) => {
      const { rows: [l] } = await db.query('SELECT id, status FROM indicacoes WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!l) return reply.code(404).send({ erro: 'Indicação não encontrada.' });
      if (!['perdida', 'fechou'].includes(l.status)) return reply.code(409).send({ erro: 'Só dá para reabrir indicações perdidas ou fechadas.' });
      if (l.status === 'fechou') {
        const { rows: [c] } = await db.query('SELECT id, status FROM creditos WHERE indicacao_id = $1 FOR UPDATE', [l.id]);
        if (c?.status === 'aplicado') return reply.code(409).send({ erro: 'O desconto já foi aplicado. Estorne o crédito antes.' });
        if (c && c.status !== 'estornado') await db.query(`UPDATE creditos SET status = 'estornado', observacao = $2, decidido_por = $3, decidido_em = now() WHERE id = $1`, [c.id, `fechamento desfeito: ${req.body.motivo}`, req.usuario.id]);
      }
      try {
        await db.query(`UPDATE indicacoes SET status = 'contatado', atualizado_em = now() WHERE id = $1`, [l.id]);
      } catch (e) {
        if (e.code === '23505') return reply.code(409).send({ erro: 'Esse número já tem outra indicação ativa.' });
        throw e;
      }
      await db.query(`INSERT INTO indicacao_eventos (indicacao_id, usuario_id, de_status, para_status, detalhe) VALUES ($1, $2, $3, 'contatado', $4)`, [l.id, req.usuario.id, l.status, req.body.motivo]);
      return { ok: true };
    });
  });

  /* ------------------------------ equipe ------------------------------ */
  app.get('/usuarios', { onRequest: gestor }, async () => {
    const { rows } = await pool.query('SELECT id, nome, email, telefone, papel, ativo FROM usuarios ORDER BY papel, nome');
    return { usuarios: rows };
  });

  // Consultor: nome + celular (entra rapido). Gestor/financeiro: e-mail + senha (aprovam dinheiro, ficam com acesso forte).
  app.post('/usuarios', {
    onRequest: gestor,
    schema: {
      body: {
        type: 'object', required: ['nome', 'papel'],
        properties: {
          nome: { type: 'string', minLength: 2, maxLength: 100 },
          telefone: { type: 'string', maxLength: 40 },
          email: { type: 'string', maxLength: 200 },
          senha: { type: 'string', maxLength: 200 },
          papel: { type: 'string', enum: ['consultor', 'gestor', 'financeiro'] },
        },
      },
    },
  }, async (req, reply) => {
    const { papel } = req.body;
    let email = null; let senhaHash = null; let telefone = null;
    if (papel === 'consultor') {
      const tel = nacional(req.body.telefone);
      if (!celularValido(tel)) return reply.code(400).send({ erro: 'Informe o celular do consultor com DDD.' });
      telefone = comPais(tel);
    } else {
      email = String(req.body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply.code(400).send({ erro: 'Informe um e-mail válido.' });
      if (String(req.body.senha || '').length < 8) return reply.code(400).send({ erro: 'A senha precisa ter ao menos 8 caracteres.' });
      senhaHash = await hashSenha(req.body.senha);
    }
    try {
      const { rows: [u] } = await pool.query(
        'INSERT INTO usuarios (nome, email, senha_hash, telefone, papel, codigo_link) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, nome, email, telefone, papel',
        [req.body.nome.trim(), email, senhaHash, telefone, papel, papel === 'consultor' ? novoCodigo(10) : null]);
      return u;
    } catch (e) {
      if (e.code === '23505') return reply.code(409).send({ erro: papel === 'consultor' ? 'Já existe um usuário com esse celular.' : 'Já existe um usuário com esse e-mail.' });
      throw e;
    }
  });

  app.post('/usuarios/:id/ativo', {
    onRequest: gestor,
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } }, body: { type: 'object', required: ['ativo'], properties: { ativo: { type: 'boolean' } } } },
  }, async (req, reply) => {
    if (req.params.id === req.usuario.id) return reply.code(400).send({ erro: 'Você não pode desativar a si mesmo.' });
    const r = await pool.query('UPDATE usuarios SET ativo = $2 WHERE id = $1', [req.params.id, req.body.ativo]);
    if (!r.rowCount) return reply.code(404).send({ erro: 'Usuário não encontrado.' });
    if (!req.body.ativo) await pool.query('DELETE FROM sessoes WHERE usuario_id = $1', [req.params.id]);
    return { ok: true };
  });

  /* ------------------------------ importar associados ------------------------------ */
  // Colunas: nome; telefone; cidade; consultor (nome, celular ou e-mail); mensalidade
  app.post('/associados/importar', {
    onRequest: gestor, bodyLimit: 4 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['csv'], properties: { csv: { type: 'string', maxLength: 3_000_000 }, simular: { type: 'boolean' } } } },
  }, async (req, reply) => {
    const linhas = lerCsv(req.body.csv);
    if (!linhas.length) return reply.code(400).send({ erro: 'Arquivo vazio ou sem cabeçalho.' });
    if (linhas.length > 10000) return reply.code(400).send({ erro: 'Máximo de 10.000 linhas por importação.' });

    const { rows: cons } = await pool.query(`SELECT id, email, telefone, nome FROM usuarios WHERE papel = 'consultor'`);
    const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const porEmail = new Map();
    for (const c of cons) { if (c.email) porEmail.set(c.email, c.id); if (c.telefone) porEmail.set(c.telefone.slice(2), c.id); porEmail.set(semAcento(c.nome), c.id); }
    const erros = []; const validos = []; const vistos = new Set();
    for (const { linha, campos } of linhas) {
      const nome = String(campos.nome || '').trim();
      const tel = nacional(campos.telefone);
      const bruto = String(campos.consultor || campos.consultoremail || '').trim();
      const email = /^[\d\s()+-]+$/.test(bruto) ? nacional(bruto) : (bruto.includes('@') ? bruto.toLowerCase() : semAcento(bruto));
      const m = String(campos.mensalidade || '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
      const mensalidade = m ? Number(m) : null;
      if (nome.length < 2) { erros.push({ linha, erro: 'Nome ausente.' }); continue; }
      if (!celularValido(tel)) { erros.push({ linha, erro: `Telefone inválido (${campos.telefone || 'vazio'}).` }); continue; }
      if (await suprimido(pool, comPais(tel))) { erros.push({ linha, erro: 'Número pediu para não ser contatado (lista de supressão).' }); continue; }
      if (vistos.has(tel)) { erros.push({ linha, erro: 'Telefone repetido no arquivo.' }); continue; }
      if (email && !porEmail.has(email)) { erros.push({ linha, erro: `Consultor não encontrado: ${bruto}.` }); continue; }
      if (m && Number.isNaN(mensalidade)) { erros.push({ linha, erro: 'Mensalidade inválida.' }); continue; }
      if (mensalidade !== null && !(mensalidade > 0 && mensalidade < 5000)) { erros.push({ linha, erro: 'Mensalidade inválida.' }); continue; }
      vistos.add(tel);
      validos.push({ nome: nome.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100), telefone: comPais(tel), cidade: String(campos.cidade || '').trim().slice(0, 80) || null, consultorId: email ? porEmail.get(email) : null, mensalidade });
    }
    if (req.body.simular) return { simulacao: true, validos: validos.length, erros };

    let novos = 0; let atualizados = 0;
    await tx(async (db) => {
      for (const a of validos) {
        for (let tentativa = 0; tentativa < 5; tentativa++) {
          try {
            const r = await db.query(
              `INSERT INTO associados (codigo, nome, telefone, cidade, consultor_id, mensalidade, verificado)
               VALUES ($1, $2, $3, $4, $5, $6, true)
               ON CONFLICT (telefone) DO UPDATE SET nome = EXCLUDED.nome,
                 cidade = COALESCE(EXCLUDED.cidade, associados.cidade),
                 consultor_id = COALESCE(EXCLUDED.consultor_id, associados.consultor_id),
                 mensalidade = COALESCE(EXCLUDED.mensalidade, associados.mensalidade),
                 ativo = true, verificado = true
               RETURNING (xmax = 0) AS inserido`,
              [novoCodigo(), a.nome, a.telefone, a.cidade, a.consultorId, a.mensalidade]);
            if (r.rows[0].inserido) novos++; else atualizados++;
            break;
          } catch (e) {
            if (e.code === '23505' && /codigo/.test(e.constraint || '')) continue; // colisao de codigo: tenta outro
            throw e;
          }
        }
      }
    });
    return { simulacao: false, novos, atualizados, erros };
  });
}
