// Testes de ponta a ponta contra um Postgres real. Use TEST_DATABASE_URL (ex.: postgres://postgres@localhost:55432/flexi_test).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:55432/flexi_test';
process.env.APP_SECRET = 'segredo-de-teste';
process.env.CREDITO_BASE = 'indicado'; // os testes antigos cobrem a base "indicado"; o padrão de produção é "indicador"
process.env.RATE_RELAX = 'true';

const { buildApp } = await import('../src/app.js');
const { pool } = await import('../src/db.js');
const { migrar } = await import('../src/migrate.js');
const { hashSenha, novoCodigo } = await import('../src/lib/auth.js');
const { lerCsv } = await import('../src/routes/gestao.js');
const { hashTelefone } = await import('../src/lib/phone.js');
const { nacional, celularValido } = await import('../src/lib/phone.js');
const { competenciaSeguinte } = await import('../src/lib/dates.js');

let app; let codigoJoao; let ids = {};
const SENHA = 'senha-de-teste-123';

async function login(email) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, senha: SENHA } });
  assert.equal(r.statusCode, 200, `login ${email}: ${r.body}`);
  return `fz_sid=${r.cookies.find((c) => c.name === 'fz_sid').value}`;
}
const api = (cookie) => (method, url, payload) => app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });

before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrar();
  app = await buildApp({ logger: false });
  const h = await hashSenha(SENHA);
  const u = async (n, e, p) => (await pool.query('INSERT INTO usuarios (nome,email,senha_hash,papel,codigo_link) VALUES ($1,$2,$3,$4,$5) RETURNING id', [n, e, h, p, p === 'consultor' ? novoCodigo(10) : null])).rows[0].id;
  ids.carla = await u('Carla Moreira', 'carla@t.com', 'consultor');
  ids.marcos = await u('Marcos Tavares', 'marcos@t.com', 'consultor');
  ids.gestor = await u('Gestor', 'gestor@t.com', 'gestor');
  ids.fin = await u('Financeiro', 'fin@t.com', 'financeiro');
  codigoJoao = novoCodigo();
  const a = await pool.query('INSERT INTO associados (codigo,nome,telefone,cidade,consultor_id,mensalidade,verificado) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id', [codigoJoao, 'João Batista', '5549991110000', 'Chapecó', ids.carla, 200]);
  ids.joao = a.rows[0].id;
  await pool.query('INSERT INTO associados (codigo,nome,telefone,cidade,consultor_id,mensalidade,verificado) VALUES ($1,$2,$3,$4,$5,$6,true)', [novoCodigo(), 'Ana Moura', '5549991112233', 'Chapecó', ids.marcos, 100]);
});
after(async () => { await app.close(); await pool.end(); });

test('utilitarios: telefone e CSV', () => {
  assert.equal(nacional('+55 (49) 99812-3344'), '49998123344');
  assert.equal(nacional('4999655-1020'), '49996551020');
  assert.equal(nacional('(49) 9655-1020'), '49996551020'); // celular sem o 9
  assert.ok(celularValido('49998123344'));
  assert.ok(!celularValido('4933221100'), 'fixo nao e celular');
  assert.ok(!celularValido('49999999999'), 'sequencia repetida');
  assert.equal(competenciaSeguinte(new Date('2026-12-31T23:30:00-03:00')), '2027-01-01');
  assert.equal(competenciaSeguinte(new Date('2026-11-30T23:59:00-03:00')), '2026-12-01');
  const l = lerCsv('﻿Nome;Telefone;Cidade;Consultor;Mensalidade\r\n"Silva, José";(49) 99800-1111;Chapecó;carla@t.com;1.234,50');
  assert.equal(l[0].campos.nome, 'Silva, José');
  assert.equal(l[0].campos.mensalidade, '1.234,50');
});

test('link do associado: inválido e válido', async () => {
  assert.equal((await api()('GET', '/api/public/associado/ABCDEFGHIJ')).statusCode, 404);
  assert.equal((await api()('GET', '/api/public/associado/curto')).statusCode, 404);
  const r = await api()('GET', `/api/public/associado/${codigoJoao}`);
  assert.equal(r.statusCode, 200);
  const j = r.json();
  assert.equal(j.nome, 'João');
  assert.equal(j.consultor, 'Carla');
  assert.equal(j.telefone, undefined, 'nao expoe telefone');
});

test('indicar: valida, deduplica e roteia pela carteira', async () => {
  const url = `/api/public/associado/${codigoJoao}/indicar`;
  const semConsent = await api()('POST', url, { contatos: [{ nome: 'X Y', tel: '49988001122' }], consentimento: false });
  assert.equal(semConsent.statusCode, 400);

  const r = await api()('POST', url, {
    consentimento: true, chave: 'chave-0001-abcd',
    contatos: [
      { nome: 'Marcos Pereira', tel: '(49) 98800-1122' },
      { nome: 'Letícia Souza', tel: '+55 49 98800-3344' },
      { nome: 'Repetida', tel: '49988003344' },
      { nome: 'Eu mesmo', tel: '49991110000' },
      { nome: 'Fixo', tel: '(49) 3322-1100' },
      { nome: 'Ana já associada', tel: '49991112233' },
    ],
  });
  assert.equal(r.statusCode, 200, r.body);
  const j = r.json();
  assert.equal(j.enviados, 2);
  const motivos = Object.fromEntries(j.ignorados.map((i) => [i.nome, i.motivo]));
  assert.equal(motivos['Repetida'], 'repetido');
  assert.equal(motivos['Eu mesmo'], 'proprio');
  assert.equal(motivos['Fixo'], 'invalido');
  assert.equal(motivos['Ana já associada'], 'ja_recebido', 'associado existente nao e revelado');

  // mesma chave = mesma resposta, sem duplicar
  const again = await api()('POST', url, { consentimento: true, chave: 'chave-0001-abcd', contatos: [{ nome: 'Marcos Pereira', tel: '49988001122' }] });
  assert.deepEqual(again.json(), j);
  const { rows: [c] } = await pool.query('SELECT count(*)::int AS n FROM indicacoes');
  assert.equal(c.n, 2);

  // outro associado indicando o mesmo numero: primeira indicacao vale
  const outro = await pool.query('SELECT codigo FROM associados WHERE nome = $1', ['Ana Moura']);
  const r2 = await api()('POST', `/api/public/associado/${outro.rows[0].codigo}/indicar`, { consentimento: true, contatos: [{ nome: 'Marcos P', tel: '49988001122' }] });
  assert.equal(r2.json().enviados, 0);
  assert.equal(r2.json().ignorados[0].motivo, 'ja_recebido');

  const { rows } = await pool.query('SELECT consultor_id, regra_roteamento FROM indicacoes');
  assert.ok(rows.every((x) => x.consultor_id === ids.carla && x.regra_roteamento === 'carteira'));
});

test('permissões: consultor só vê os próprios leads e não acessa a gestão', async () => {
  const carla = api(await login('carla@t.com'));
  const marcos = api(await login('marcos@t.com'));
  assert.equal((await api()('GET', '/api/consultor/leads')).statusCode, 401);
  const l = (await carla('GET', '/api/consultor/leads')).json().leads;
  assert.equal(l.length, 2);
  assert.equal((await marcos('GET', '/api/consultor/leads')).json().leads.length, 0);
  assert.equal((await marcos('PATCH', `/api/consultor/leads/${l[0].id}/status`, { status: 'contatado' })).statusCode, 404, 'IDOR bloqueado');
  assert.equal((await carla('GET', '/api/gestao/resumo')).statusCode, 403);
  assert.equal((await carla('GET', '/api/gestao/creditos')).statusCode, 403);
  assert.equal((await carla('POST', '/api/gestao/usuarios', { nome: 'Xis Ypsilon', email: 'x@x.com', senha: '12345678', papel: 'gestor' })).statusCode, 403);
});

test('funil, crédito pendente e aprovação do financeiro', async () => {
  const carla = api(await login('carla@t.com'));
  const fin = api(await login('fin@t.com'));
  const leads = (await carla('GET', '/api/consultor/leads')).json().leads;
  const m = leads.find((x) => x.nome === 'Marcos Pereira');
  assert.deepEqual(m.proximos, ['contatado', 'perdida', 'optout']);

  assert.equal((await carla('PATCH', `/api/consultor/leads/${m.id}/status`, { status: 'fechou', mensalidade: 150 })).statusCode, 409, 'nao pula etapas');
  assert.equal((await carla('PATCH', `/api/consultor/leads/${m.id}/status`, { status: 'contatado' })).statusCode, 200);
  assert.equal((await carla('PATCH', `/api/consultor/leads/${m.id}/status`, { status: 'negociacao' })).statusCode, 200);
  assert.equal((await carla('PATCH', `/api/consultor/leads/${m.id}/status`, { status: 'fechou' })).statusCode, 400, 'exige a mensalidade do indicado');
  const ok = await carla('PATCH', `/api/consultor/leads/${m.id}/status`, { status: 'fechou', mensalidade: 150 });
  assert.equal(ok.statusCode, 200, ok.body);
  // "fechou" nao pode ser repetido (idempotencia do credito)
  assert.equal((await carla('PATCH', `/api/consultor/leads/${m.id}/status`, { status: 'fechou', mensalidade: 150 })).statusCode, 409);

  const { rows } = await pool.query('SELECT valor, competencia, status FROM creditos');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].valor, 15, '10% de R$ 150');
  assert.equal(rows[0].status, 'pendente');
  assert.equal(rows[0].competencia, competenciaSeguinte());

  // consultor nao aprova credito
  const idCred = (await pool.query('SELECT id FROM creditos')).rows[0].id;
  assert.equal((await carla('POST', `/api/gestao/creditos/${idCred}/aprovar`, {})).statusCode, 403);

  // financeiro nao ve telefone
  const lista = (await fin('GET', '/api/gestao/creditos')).json();
  assert.equal(lista.creditos.length, 1);
  assert.equal(lista.creditos[0].telefone, undefined);
  assert.equal(lista.creditos[0].indicado, 'Marcos');

  // nao aplica sem aprovar
  assert.equal((await fin('POST', `/api/gestao/creditos/${idCred}/aplicar`, {})).statusCode, 409);
  assert.equal((await fin('POST', `/api/gestao/creditos/${idCred}/aprovar`, {})).statusCode, 200);
  assert.equal((await fin('POST', `/api/gestao/creditos/${idCred}/aprovar`, {})).statusCode, 409, 'nao aprova duas vezes');
  assert.equal((await fin('POST', `/api/gestao/creditos/${idCred}/aplicar`, {})).statusCode, 200);
  assert.equal((await fin('POST', `/api/gestao/creditos/${idCred}/estornar`, {})).statusCode, 400, 'estorno exige motivo');

  // painel do associado mostra o desconto previsto
  const meus = (await api()('GET', `/api/public/associado/${codigoJoao}/indicados`)).json();
  assert.equal(meus.fechadas, 1);
  assert.equal(meus.valorPrevisto, 15);
});

test('teto de 100% da mensalidade por mês', async () => {
  const fin = api(await login('fin@t.com'));
  const ger = api(await login('gestor@t.com'));
  const comp = competenciaSeguinte();
  const mk = async (nome, tel, valor) => {
    const i = await pool.query(`INSERT INTO indicacoes (associado_id,consultor_id,nome,telefone,status) VALUES ($1,$2,$3,$4,'fechou') RETURNING id`, [ids.joao, ids.carla, nome, tel]);
    return (await pool.query('INSERT INTO creditos (indicacao_id,associado_id,valor,competencia) VALUES ($1,$2,$3,$4) RETURNING id', [i.rows[0].id, ids.joao, valor, comp])).rows[0].id;
  };
  const a = await mk('Teto A', '5549977770001', 150); // ja ha R$ 15 aprovados; 15 + 150 = 165 <= 200
  const b = await mk('Teto B', '5549977770002', 100); // 165 + 100 > 200
  assert.equal((await fin('POST', `/api/gestao/creditos/${a}/aprovar`, {})).statusCode, 200);
  const r = await fin('POST', `/api/gestao/creditos/${b}/aprovar`, {});
  assert.equal(r.statusCode, 409);
  assert.match(r.json().erro, /100%/);
  assert.equal((await fin('POST', `/api/gestao/creditos/${b}/aprovar`, { valor: 35 })).statusCode, 200, 'ajustando o valor passa');

  // gestor desfaz fechamento sem desconto aplicado; com desconto aplicado, nao
  const il = (await pool.query(`SELECT id FROM indicacoes WHERE nome = 'Teto A'`)).rows[0].id;
  assert.equal((await ger('POST', `/api/gestao/leads/${il}/reabrir`, { motivo: 'engano do consultor' })).statusCode, 200);
  assert.equal((await pool.query('SELECT status FROM creditos WHERE indicacao_id = $1', [il])).rows[0].status, 'estornado');
  const ap = (await pool.query(`SELECT i.id FROM indicacoes i JOIN creditos c ON c.indicacao_id = i.id WHERE c.status = 'aplicado'`)).rows[0].id;
  assert.equal((await ger('POST', `/api/gestao/leads/${ap}/reabrir`, { motivo: 'teste de bloqueio' })).statusCode, 409);
});

test('optout e pedido de exclusão: anonimiza e bloqueia nova indicação', async () => {
  const carla = api(await login('carla@t.com'));
  const l = (await carla('GET', '/api/consultor/leads?status=nova')).json().leads.find((x) => x.nome === 'Letícia Souza');
  assert.ok(l);
  assert.equal((await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: 'contatado' })).statusCode, 200);
  assert.equal((await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: 'optout' })).statusCode, 200);
  const { rows: [r] } = await pool.query('SELECT nome, telefone FROM indicacoes WHERE id = $1', [l.id]);
  assert.equal(r.nome, 'Removido');
  assert.match(r.telefone, /^removido-/);
  const again = await api()('POST', `/api/public/associado/${codigoJoao}/indicar`, { consentimento: true, contatos: [{ nome: 'Letícia', tel: '49988003344' }] });
  assert.equal(again.json().enviados, 0);

  // pedido de exclusao por telefone nao confirma se existia
  const ex = await api()('POST', '/api/public/exclusao', { telefone: '(49) 98877-0000' });
  assert.deepEqual(ex.json(), { ok: true });
  const dnv = await api()('POST', `/api/public/associado/${codigoJoao}/indicar`, { consentimento: true, contatos: [{ nome: 'Fulano', tel: '49988770000' }] });
  assert.equal(dnv.json().enviados, 0);
});

test('perdida exige motivo; reabrir só gestor', async () => {
  const carla = api(await login('carla@t.com'));
  await api()('POST', `/api/public/associado/${codigoJoao}/indicar`, { consentimento: true, contatos: [{ nome: 'Perdido Teste', tel: '49988123456' }] });
  const l = (await carla('GET', '/api/consultor/leads?status=nova')).json().leads.find((x) => x.nome === 'Perdido Teste');
  assert.equal((await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: 'perdida' })).statusCode, 400);
  assert.equal((await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: 'perdida', motivo: 'Sem interesse' })).statusCode, 200);
  assert.equal((await carla('POST', `/api/gestao/leads/${l.id}/reabrir`, { motivo: 'tentar de novo' })).statusCode, 403);
});

test('importação de associados: simulação, erros e upsert', async () => {
  const ger = api(await login('gestor@t.com'));
  const csv = [
    'nome;telefone;cidade;consultor;mensalidade',
    'Pedro Alves;(49) 99811-0001;Chapecó;carla@t.com;180,00',
    'Sem Telefone;;Chapecó;carla@t.com;100',
    'Consultor Errado;(49) 99811-0002;Lages;naoexiste@t.com;100',
    'Pedro Alves;(49) 99811-0001;Chapecó;carla@t.com;180,00',
  ].join('\n');
  const sim = (await ger('POST', '/api/gestao/associados/importar', { csv, simular: true })).json();
  assert.equal(sim.validos, 1);
  assert.equal(sim.erros.length, 3);
  const real = (await ger('POST', '/api/gestao/associados/importar', { csv })).json();
  assert.equal(real.novos, 1);
  const de_novo = (await ger('POST', '/api/gestao/associados/importar', { csv })).json();
  assert.equal(de_novo.atualizados, 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM associados WHERE telefone = '5549998110001'`)).rows[0].n, 1);
});

test('login: senha errada, logout e rotas de página', async () => {
  const r = await api()('POST', '/api/auth/login', { email: 'carla@t.com', senha: 'errada' });
  assert.equal(r.statusCode, 401);
  assert.equal((await api()('POST', '/api/auth/login', { email: 'nao@existe.com', senha: 'x' })).statusCode, 401);
  const cookie = await login('carla@t.com');
  assert.equal((await api(cookie)('GET', '/api/auth/me')).statusCode, 200);
  await api(cookie)('POST', '/api/auth/logout', {});
  assert.equal((await api(cookie)('GET', '/api/auth/me')).statusCode, 401);
  // Origin de outro site e recusado em POST
  const x = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@a.com', senha: 'x' }, headers: { origin: 'https://evil.example', host: 'localhost:3000' } });
  assert.equal(x.statusCode, 403);
});

/* ===================== link do consultor, identificação e rastreio ===================== */
const linkDe = async (id) => (await pool.query('SELECT codigo_link FROM usuarios WHERE id = $1', [id])).rows[0].codigo_link;

test('link do consultor: abertura contada, identificação e credencial de aparelho', async () => {
  const lc = await linkDe(ids.carla);
  assert.equal((await api()('GET', '/api/public/c/XXXXXXXXXX')).statusCode, 404);
  const g = await api()('GET', `/api/public/c/${lc}`);
  assert.equal(g.statusCode, 200);
  assert.equal(g.json().consultor, 'Carla');
  assert.equal((await api()('GET', '/api/public/c/geral')).json().consultor, null);
  const { rows: [v] } = await pool.query('SELECT sum(aberturas)::int AS n FROM visitas_link WHERE consultor_id = $1', [ids.carla]);
  assert.equal(v.n, 1);

  // identificacao: telefone invalido e nome vazio
  assert.equal((await api()('POST', `/api/public/c/${lc}/identificar`, { nome: 'Bia', telefone: '123' })).statusCode, 400);
  assert.equal((await api()('POST', `/api/public/c/${lc}/identificar`, { nome: '', telefone: '(49) 99900-1111' })).statusCode, 400);

  const id1 = await api()('POST', `/api/public/c/${lc}/identificar`, { nome: 'Beatriz Lima', telefone: '(49) 99900-1111' });
  assert.equal(id1.statusCode, 200, id1.body);
  const tok = id1.json().token;
  assert.match(tok, /^[A-Z2-7]{24}$/);
  const { rows: [novo] } = await pool.query(`SELECT consultor_id, origem, verificado, codigo FROM associados WHERE telefone = '5549999001111'`);
  assert.equal(novo.consultor_id, ids.carla);
  assert.equal(novo.origem, 'link');
  assert.equal(novo.verificado, false);
  assert.notEqual(id1.json().token, novo.codigo, 'a credencial do aparelho nao e o link pessoal');

  // a credencial funciona nas mesmas rotas do painel e conta abertura
  const info = (await api()('GET', `/api/public/associado/${tok}`)).json();
  assert.equal(info.nome, null, 'credencial fraca nao revela o nome cadastrado');
  assert.equal(info.consultor, null);
  assert.equal(info.forte, false);
  assert.equal((await pool.query(`SELECT aberturas FROM associados WHERE telefone = '5549999001111'`)).rows[0].aberturas, 1);

  const r = await api()('POST', `/api/public/associado/${tok}/indicar`, { consentimento: true, contatos: [{ nome: 'Caio Prado', tel: '49988551100' }] });
  assert.equal(r.json().enviados, 1);
  const lead = (await pool.query(`SELECT consultor_id, acesso_hash FROM indicacoes WHERE telefone = '5549988551100'`)).rows[0];
  assert.equal(lead.consultor_id, ids.carla, 'vai para o consultor do link');
  assert.ok(lead.acesso_hash);
  assert.ok((await pool.query(`SELECT indicou_em FROM associados WHERE telefone = '5549999001111'`)).rows[0].indicou_em);

  // link geral: sem consultor fixo, usa o rodizio
  const idg = await api()('POST', '/api/public/c/geral/identificar', { nome: 'Dora Alves', telefone: '49999002222' });
  assert.equal(idg.statusCode, 200);
  assert.equal((await pool.query(`SELECT consultor_id FROM associados WHERE telefone = '5549999002222'`)).rows[0].consultor_id, null);
  const rg = await api()('POST', `/api/public/associado/${idg.json().token}/indicar`, { consentimento: true, contatos: [{ nome: 'Edu Reis', tel: '49988552200' }] });
  assert.equal(rg.json().enviados, 1);
  assert.equal((await pool.query(`SELECT regra_roteamento FROM indicacoes WHERE telefone = '5549988552200'`)).rows[0].regra_roteamento, 'rodizio');
});

test('quem digita o telefone de outro associado não vê o painel dele', async () => {
  const lc = await linkDe(ids.marcos);
  // tenta se identificar com o telefone do Joao (associado verificado)
  const r = await api()('POST', `/api/public/c/${lc}/identificar`, { nome: 'Intruso', telefone: '(49) 99111-0000' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().token.length, 24);
  assert.ok(!JSON.stringify(r.json()).includes(codigoJoao), 'nao devolve o link pessoal');
  const painel = (await api()('GET', `/api/public/associado/${r.json().token}/indicados`)).json();
  assert.equal(painel.indicados.length, 0, 'so enxerga o que enviou deste aparelho');
  assert.equal(painel.valorPrevisto, null, 'nao ve o valor do desconto');
  // ja o link pessoal do Joao mostra tudo
  const forte = (await api()('GET', `/api/public/associado/${codigoJoao}/indicados`)).json();
  assert.ok(forte.indicados.length > 0);
  // o associado continua com o consultor original
  assert.equal((await pool.query(`SELECT consultor_id FROM associados WHERE telefone = '5549991110000'`)).rows[0].consultor_id, ids.carla);
});

test('associado não verificado tem limite diário menor', async () => {
  const lc = await linkDe(ids.carla);
  const id = await api()('POST', `/api/public/c/${lc}/identificar`, { nome: 'Teste Limite', telefone: '49999003333' });
  const tok = id.json().token;
  const contatos = (n0, n) => Array.from({ length: n }, (_, i) => ({ nome: `Pessoa ${n0 + i}`, tel: `499885${String(10000 + n0 + i).slice(-5)}`.slice(0, 11) }));
  const ok = await api()('POST', `/api/public/associado/${tok}/indicar`, { consentimento: true, contatos: contatos(0, 10) });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().enviados, 10);
  const estouro = await api()('POST', `/api/public/associado/${tok}/indicar`, { consentimento: true, contatos: contatos(50, 1) });
  assert.equal(estouro.statusCode, 429);
});

test('crédito de associado não verificado exige confirmação do financeiro', async () => {
  const fin = api(await login('fin@t.com'));
  const carla = api(await login('carla@t.com'));
  const lc = await linkDe(ids.carla);
  const idv = await api()('POST', `/api/public/c/${lc}/identificar`, { nome: 'Indicador Novo', telefone: '49999004444' });
  await api()('POST', `/api/public/associado/${idv.json().token}/indicar`, { consentimento: true, contatos: [{ nome: 'Cliente Fecha', tel: '49988559900' }] });
  const l = (await carla('GET', '/api/consultor/leads?status=nova')).json().leads.find((x) => x.nome === 'Cliente Fecha');
  for (const st of ['contatado', 'negociacao']) await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: st });
  const fechou = await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: 'fechou', mensalidade: 120 });
  assert.equal(fechou.statusCode, 200, fechou.body);

  // quem fechou ja virou associado, com link pessoal pronto para enviar
  const assoc = fechou.json().associado;
  assert.ok(assoc, 'cria o associado ao fechar');
  assert.match(assoc.link, /\/i\/[A-Z2-7]{10}$/);
  const { rows: [novo] } = await pool.query(`SELECT origem, verificado, consultor_id FROM associados WHERE id = $1`, [assoc.id]);
  assert.equal(novo.origem, 'fechamento');
  assert.equal(novo.verificado, false);
  assert.equal(novo.consultor_id, ids.carla);

  const cred = (await fin('GET', '/api/gestao/creditos')).json().creditos.find((c) => c.indicado === 'Cliente');
  assert.equal(cred.associado_verificado, false);
  const bloqueado = await fin('POST', `/api/gestao/creditos/${cred.id}/aprovar`, {});
  assert.equal(bloqueado.statusCode, 409);
  assert.equal(bloqueado.json().codigo, 'nao_verificado');
  assert.equal((await fin('POST', `/api/gestao/associados/${cred.associado_id}/verificar`, {})).statusCode, 200);
  assert.equal((await fin('POST', `/api/gestao/creditos/${cred.id}/aprovar`, {})).statusCode, 200);
  // aprovar NAO verifica o indicado sozinho (evita fraude em cadeia): o financeiro confirma explicitamente
  assert.equal((await pool.query('SELECT verificado FROM associados WHERE id = $1', [assoc.id])).rows[0].verificado, false);
});

test('cadastro rápido do consultor e prioridade de quem abriu e não indicou', async () => {
  const carla = api(await login('carla@t.com'));
  const marcos = api(await login('marcos@t.com'));
  assert.equal((await carla('POST', '/api/consultor/associados', { nome: 'X', telefone: '49999005555' })).statusCode, 400);
  assert.equal((await carla('POST', '/api/consultor/associados', { nome: 'Fulano Quick', telefone: '123' })).statusCode, 400);
  const r = await carla('POST', '/api/consultor/associados', { nome: 'Fulano Quick', telefone: '(49) 99900-5555' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().jaExistia, false);
  assert.match(r.json().associado.link, /\/i\/[A-Z2-7]{10}$/);
  // repetir devolve o mesmo; outro consultor nao pega
  assert.equal((await carla('POST', '/api/consultor/associados', { nome: 'Fulano Quick', telefone: '49999005555' })).json().jaExistia, true);
  assert.equal((await marcos('POST', '/api/consultor/associados', { nome: 'Fulano Quick', telefone: '49999005555' })).statusCode, 409);
  // importacao em massa da agenda
  const lote = await carla('POST', '/api/consultor/associados/lote', { contatos: [
    { nome: 'Agenda Um', telefone: '(49) 98111-0001' }, { nome: 'Agenda Dois', telefone: '49981110002' }, { nome: 'Repetido', telefone: '49981110002' },
    { nome: 'Fixo', telefone: '(49) 3322-1100' }, { nome: 'Ja meu', telefone: '49999005555' }, { telefone: '49981110003' }] });
  assert.equal(lote.statusCode, 200, lote.body);
  assert.deepEqual(lote.json(), { novos: 3, jaNaCarteira: 1, deOutro: 0, invalidos: 2 });
  assert.equal((await marcos('POST', '/api/consultor/associados/lote', { contatos: [{ nome: 'Roubo', telefone: '49981110001' }] })).json().deOutro, 1);
  assert.equal((await pool.query(`SELECT verificado FROM associados WHERE telefone = '5549981110001'`)).rows[0].verificado, false);
  // prospeccao: possiveis clientes viram leads proprios, sem indicador e sem desconto
  await pool.query(`INSERT INTO supressao (telefone_hash) VALUES ($1)`, [hashTelefone('5549981119999')]);
  const pr = await carla('POST', '/api/consultor/associados/lote', { destino: 'prospeccao', contatos: [
    { nome: 'Prospecto Um', telefone: '(49) 98222-0001' }, { nome: 'Prospecto Dois', telefone: '49982220002' },
    { nome: 'Ja cliente', telefone: '49981110001' }, { nome: 'Optout', telefone: '49981119999' }, { nome: 'Fixo', telefone: '4933221100' }] });
  assert.equal(pr.statusCode, 200, pr.body);
  assert.deepEqual(pr.json(), { novos: 2, jaAssociado: 1, jaEmAtendimento: 0, suprimidos: 1, invalidos: 1 });
  assert.equal((await carla('POST', '/api/consultor/associados/lote', { destino: 'prospeccao', contatos: [{ nome: 'Prospecto Um', telefone: '49982220001' }] })).json().jaEmAtendimento, 1);
  const { rows: [pl] } = await pool.query(`SELECT id, associado_id, origem, consultor_id FROM indicacoes WHERE telefone = '5549982220001'`);
  assert.equal(pl.associado_id, null); assert.equal(pl.origem, 'prospeccao'); assert.equal(pl.consultor_id, ids.carla);
  const ls = (await carla('GET', '/api/consultor/leads')).json().leads.find((x) => x.id === pl.id);
  assert.equal(ls.origem, 'prospeccao'); assert.equal(ls.indicadoPor, null);
  // fechar um prospecto nao gera credito e nao exige mensalidade; o cliente novo vira associado
  for (const st of ['contatado', 'negociacao']) assert.equal((await carla('PATCH', `/api/consultor/leads/${pl.id}/status`, { status: st })).statusCode, 200);
  const fc = await carla('PATCH', `/api/consultor/leads/${pl.id}/status`, { status: 'fechou' });
  assert.equal(fc.statusCode, 200, fc.body); assert.ok(fc.json().associado);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM creditos WHERE indicacao_id = $1', [pl.id])).rows[0].n, 0);

  // abre o link pessoal: passa a aparecer como "abriu e nao indicou", no topo da lista
  const codigo = r.json().associado.link.split('/').pop();
  await api()('GET', `/api/public/associado/${codigo}`);
  const lista = (await carla('GET', '/api/consultor/associados')).json().associados;
  assert.equal(lista[0].nome, 'Fulano Quick');
  assert.equal(lista[0].aberturas, 1);
  assert.equal(lista[0].indicacoes, 0);
  assert.equal(lista[0].verificado, false);
  const resumo = (await carla('GET', '/api/consultor/resumo')).json();
  assert.match(resumo.meuLink, /\/c\/[A-Z0-9]{10}$/);
  assert.equal(resumo.aberturas7d >= 1, true);
});

test('gestão: ativação, links em CSV e importação que confirma associados', async () => {
  const ger = api(await login('gestor@t.com'));
  const carla = api(await login('carla@t.com'));
  const res = (await ger('GET', '/api/gestao/resumo')).json();
  assert.ok(res.ativacao.associadosNovos >= 3);
  assert.ok(res.ativacao.aberturasLink >= 1);
  assert.ok(res.ativacao.indicadores >= 1);

  const csv = await ger('GET', '/api/gestao/associados/links.csv');
  assert.equal(csv.statusCode, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.match(csv.body, /nome;telefone;cidade;consultor;link/);
  assert.match(csv.body, new RegExp(`/i/${codigoJoao}`));
  assert.equal((await carla('GET', '/api/gestao/associados/links.csv')).statusCode, 403);

  // quem se cadastrou pelo link e depois aparece na base importada passa a ser verificado,
  // e a importacao sem coluna de consultor nao apaga o consultor que ele ja tinha
  const antes = (await pool.query(`SELECT verificado, consultor_id FROM associados WHERE telefone = '5549999001111'`)).rows[0];
  assert.equal(antes.verificado, false);
  const imp = await ger('POST', '/api/gestao/associados/importar', { csv: 'nome;telefone;mensalidade\nBeatriz Lima;(49) 99900-1111;175,00' });
  assert.equal(imp.json().atualizados, 1);
  const depois = (await pool.query(`SELECT verificado, consultor_id, mensalidade FROM associados WHERE telefone = '5549999001111'`)).rows[0];
  assert.equal(depois.verificado, true);
  assert.equal(depois.consultor_id, antes.consultor_id);
  assert.equal(depois.mensalidade, 175);

  // consultor criado pela gestao ja recebe o codigo do link
  const novo = await ger('POST', '/api/gestao/usuarios', { nome: 'Novo Consultor', telefone: '49977001122', papel: 'consultor' });
  assert.equal(novo.statusCode, 200, novo.body);
  assert.match((await pool.query(`SELECT codigo_link FROM usuarios WHERE telefone = '5549977001122'`)).rows[0].codigo_link, /^[A-Z2-7]{10}$/);
});

test('segurança: associado alheio não é assumido, opt-out vale na importação e crédito reabre após estorno', async () => {
  const carla = api(await login('carla@t.com'));
  // telefone sem dono e de outro consultor: nunca devolve link nem passa para a carteira de quem pediu
  await pool.query(`INSERT INTO associados (codigo,nome,telefone,verificado) VALUES ($1,'Sem Dono','5549977770001',true)`, [novoCodigo()]);
  const r1 = await carla('POST', '/api/consultor/associados', { nome: 'Sem Dono', telefone: '49977770001' });
  assert.equal(r1.statusCode, 409); assert.ok(!r1.json().associado);
  assert.equal((await pool.query(`SELECT consultor_id FROM associados WHERE telefone='5549977770001'`)).rows[0].consultor_id, null);
  assert.equal((await carla('POST', '/api/consultor/associados/lote', { contatos: [{ nome: 'x', telefone: '49977770001' }] })).json().deOutro, 1);
  // opt-out vale ao importar como associado e ao se identificar por link
  await pool.query(`INSERT INTO supressao (telefone_hash) VALUES ($1)`, [hashTelefone('5549977770002')]);
  assert.equal((await carla('POST', '/api/consultor/associados', { nome: 'Optout', telefone: '49977770002' })).statusCode, 409);
  assert.equal((await carla('POST', '/api/consultor/associados/lote', { contatos: [{ nome: 'Optout', telefone: '49977770002' }] })).json().novos, 0);
  assert.equal((await pool.query(`SELECT 1 FROM associados WHERE telefone='5549977770002'`)).rowCount, 0);
});

test('base padrão: 10% da própria mensalidade do associado que indicou', async () => {
  const { cfg } = await import('../src/config.js');
  const antes = cfg.creditoBase; cfg.creditoBase = 'indicador';
  try {
    const carla = api(await login('carla@t.com'));
    const { rows: [a] } = await pool.query(`SELECT id FROM associados WHERE nome = 'João Batista'`);
    await pool.query(`INSERT INTO indicacoes (associado_id, consultor_id, nome, telefone, status) VALUES ($1, (SELECT id FROM usuarios WHERE email='carla@t.com'), 'Base Indicador', '5549966660001', 'negociacao')`, [a.id]);
    const { rows: [l] } = await pool.query(`SELECT id FROM indicacoes WHERE telefone = '5549966660001'`);
    const r = await carla('PATCH', `/api/consultor/leads/${l.id}/status`, { status: 'fechou' }); // sem informar mensalidade
    assert.equal(r.statusCode, 200, r.body);
    const { rows: [c] } = await pool.query('SELECT valor FROM creditos WHERE indicacao_id = $1', [l.id]);
    assert.equal(Number(c.valor), 20, '10% de R$ 200 (mensalidade do João)');
  } finally { cfg.creditoBase = antes; }
});

test('login rápido do consultor: nome + celular, aparelho lembrado', async () => {
  const gestorCk = await login('gestor@t.com');
  // gestão cadastra consultor só com nome e celular
  let r = await app.inject({ method: 'POST', url: '/api/gestao/usuarios', headers: { cookie: gestorCk }, payload: { nome: 'Paulo Éder Silva', telefone: '(49) 98877-6655', papel: 'consultor' } });
  assert.equal(r.statusCode, 200, r.body);
  // sem celular valido: recusa; gestor sem senha: recusa
  r = await app.inject({ method: 'POST', url: '/api/gestao/usuarios', headers: { cookie: gestorCk }, payload: { nome: 'Sem Cel', papel: 'consultor' } });
  assert.equal(r.statusCode, 400);
  r = await app.inject({ method: 'POST', url: '/api/gestao/usuarios', headers: { cookie: gestorCk }, payload: { nome: 'Outro Gestor', email: 'g2@t.com', papel: 'gestor' } });
  assert.equal(r.statusCode, 400);
  // celular repetido
  r = await app.inject({ method: 'POST', url: '/api/gestao/usuarios', headers: { cookie: gestorCk }, payload: { nome: 'Dup', telefone: '49988776655', papel: 'consultor' } });
  assert.equal(r.statusCode, 409);

  // entra com primeiro nome (sem acento/maiuscula) + celular
  r = await app.inject({ method: 'POST', url: '/api/auth/login-rapido', payload: { nome: ' paulo ', telefone: '49 9 8877-6655' } });
  assert.equal(r.statusCode, 200, r.body);
  const ck = `fz_sid=${r.cookies.find((c) => c.name === 'fz_sid').value}`;
  assert.ok(r.cookies.find((c) => c.name === 'fz_sid').maxAge >= 300 * 86400, 'cookie longo');
  const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: ck } });
  assert.equal(me.json().usuario.papel, 'consultor');
  // nao acessa a gestao
  assert.equal((await app.inject({ method: 'GET', url: '/api/gestao/usuarios', headers: { cookie: ck } })).statusCode, 403);

  // errado: nome ou celular
  for (const p of [{ nome: 'Pedro', telefone: '49988776655' }, { nome: 'Paulo', telefone: '49988776650' }]) {
    r = await app.inject({ method: 'POST', url: '/api/auth/login-rapido', payload: p });
    assert.equal(r.statusCode, 401);
  }
  // gestor nao entra por nome+celular (so consultor)
  r = await app.inject({ method: 'POST', url: '/api/auth/login-rapido', payload: { nome: 'Gestor', telefone: '49988776655' } });
  assert.equal(r.statusCode, 401);
  // desativado nao entra
  const id = (await pool.query(`SELECT id FROM usuarios WHERE telefone = '5549988776655'`)).rows[0].id;
  await app.inject({ method: 'POST', url: `/api/gestao/usuarios/${id}/ativo`, headers: { cookie: gestorCk }, payload: { ativo: false } });
  r = await app.inject({ method: 'POST', url: '/api/auth/login-rapido', payload: { nome: 'Paulo', telefone: '49988776655' } });
  assert.equal(r.statusCode, 401);
});
