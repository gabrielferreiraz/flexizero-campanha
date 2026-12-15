// Cria o primeiro gestor e, se pedido, dados de demonstracao para testar no celular.
import { pool } from './db.js';
import { cfg } from './config.js';
import { hashSenha, novoCodigo } from './lib/auth.js';

export async function seed() {
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminSenha = process.env.ADMIN_PASSWORD;

  const { rows: [g] } = await pool.query(`SELECT count(*)::int AS n FROM usuarios WHERE papel = 'gestor'`);
  if (!g.n) {
    if (!adminEmail || !adminSenha || adminSenha.length < 8) {
      console.warn('Nenhum gestor existe. Defina ADMIN_EMAIL e ADMIN_PASSWORD (min. 8 caracteres) para criar o primeiro.');
    } else {
      await pool.query(`INSERT INTO usuarios (nome, email, senha_hash, papel) VALUES ('Gestão', $1, $2, 'gestor')`, [adminEmail, await hashSenha(adminSenha)]);
      console.log('gestor criado:', adminEmail);
    }
  }

  if (process.env.SEED_DEMO !== 'true') return;
  const demoSenha = process.env.DEMO_PASSWORD;
  if (!demoSenha || demoSenha.length < 8) {
    console.warn('SEED_DEMO=true precisa de DEMO_PASSWORD (min. 8 caracteres). Dados de exemplo nao criados.');
    return;
  }
  const { rows: [a] } = await pool.query('SELECT count(*)::int AS n FROM associados');
  if (a.n) return;

  const hash = await hashSenha(demoSenha);
  const mk = async (nome, email, papel, telefone = null) => (await pool.query(
    'INSERT INTO usuarios (nome, email, senha_hash, papel, codigo_link, telefone) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [nome, email, hash, papel, papel === 'consultor' ? novoCodigo(10) : null, telefone])).rows[0].id;
  const carla = await mk('Carla Moreira', 'carla@demo.flexizero', 'consultor', '5567988880001');
  const marcos = await mk('Marcos Tavares', 'marcos@demo.flexizero', 'consultor', '5567988880002');
  await mk('Financeiro Demo', 'financeiro@demo.flexizero', 'financeiro');

  const assoc = [
    ['João Batista', '5567991110000', 'Campo Grande', carla, 180],
    ['Ana Beatriz Moura', '5567991112233', 'Campo Grande', carla, 165],
    ['Mariana Costa', '5567991114455', 'Sidrolândia', carla, 150],
    ['Eduardo Klein', '5567991116677', 'Campo Grande', marcos, 210],
    ['Sandra Pires', '5567991118899', 'Terenos', marcos, 140],
  ];
  const ids = [];
  for (const [nome, tel, cid, cons, m] of assoc) {
    const { rows: [r] } = await pool.query(
      'INSERT INTO associados (codigo, nome, telefone, cidade, consultor_id, mensalidade, verificado) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id, codigo',
      [novoCodigo(), nome, tel, cid, cons, m]);
    ids.push(r);
  }
  const leads = [
    [0, carla, 'Marcos Pereira', '5567988001122', 'nova', 0.4],
    [1, carla, 'Letícia Souza', '5567988003344', 'nova', 5],
    [1, carla, 'Rafael Dutra', '5567988005566', 'contatado', 26],
    [2, carla, 'Thiago Brandão', '5567988007711', 'negociacao', 30],
    [3, marcos, 'Paulo Henrique', '5567988007788', 'negociacao', 30],
    [3, marcos, 'Gustavo Reis', '5567988001212', 'perdida', 200],
  ];
  for (const [ai, cons, nome, tel, st, horas] of leads) {
    await pool.query(
      `INSERT INTO indicacoes (associado_id, consultor_id, nome, telefone, status, motivo, regra_roteamento, criado_em)
       VALUES ($1,$2,$3,$4,$5,$6,'carteira', now() - ($7 || ' hours')::interval)`,
      [ids[ai].id, cons, nome, tel, st, st === 'perdida' ? 'Sem interesse' : null, String(horas)]);
  }
  console.log('\nDados de demonstracao criados.');
  console.log('Consultor: Carla Moreira + (67) 98888-0001 | Financeiro: financeiro@demo.flexizero (senha: DEMO_PASSWORD)');
  const { rows: lk } = await pool.query("SELECT nome, codigo_link FROM usuarios WHERE papel = 'consultor' ORDER BY id");
  console.log('Links dos consultores (iguais para todos os associados deles):');
  lk.forEach((u) => console.log(`  ${u.nome}: ${cfg.publicBaseUrl}/c/${u.codigo_link}`));
  console.log(`  Link geral da campanha: ${cfg.publicBaseUrl}/c/geral`);
  console.log('Links pessoais de associado:');
  ids.forEach((r, i) => console.log(`  ${assoc[i][0]}: ${cfg.publicBaseUrl}/i/${r.codigo}`));
}

if (process.argv[1]?.endsWith('seed.js')) {
  seed().then(() => pool.end()).catch((e) => { console.error('falha no seed:', e.message); process.exit(1); });
}
