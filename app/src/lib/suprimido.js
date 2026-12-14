import { hashTelefone } from './phone.js';

/** O numero pediu para nao ser contatado? Vale para qualquer caminho que cria associado ou lead. */
export async function suprimido(db, e164) {
  const r = await db.query('SELECT 1 FROM supressao WHERE telefone_hash = $1', [hashTelefone(e164)]);
  return r.rowCount > 0;
}
