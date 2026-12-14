import { buildApp } from './app.js';
import { cfg } from './config.js';
import { pool } from './db.js';

const app = await buildApp();

// Retencao (LGPD): indicacoes perdidas ha mais de N dias perdem nome e telefone.
async function limpar() {
  try {
    const r = await pool.query(
      `UPDATE indicacoes SET nome = 'Removido', telefone = 'removido-' || id, atualizado_em = now()
        WHERE status = 'perdida' AND atualizado_em < now() - ($1 || ' days')::interval AND nome <> 'Removido'`,
      [String(cfg.retencaoDias)]);
    await pool.query('DELETE FROM sessoes WHERE expira_em < now()');
    await pool.query(`DELETE FROM idempotencia WHERE criado_em < now() - interval '2 days'`);
    if (r.rowCount) app.log.info({ anonimizadas: r.rowCount }, 'retencao aplicada');
  } catch (e) {
    app.log.error({ err: { message: e.message } }, 'falha na limpeza');
  }
}
limpar();
setInterval(limpar, 6 * 3600 * 1000).unref();

const parar = async () => { await app.close(); await pool.end(); process.exit(0); };
process.on('SIGTERM', parar);
process.on('SIGINT', parar);

await app.listen({ port: cfg.port, host: '0.0.0.0' });
