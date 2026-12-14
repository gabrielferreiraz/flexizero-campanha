import { createHmac } from 'node:crypto';
import { cfg } from '../config.js';

/** Devolve so os digitos nacionais (DDD + numero), sem +55. */
export function nacional(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('0055')) d = d.slice(4);
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  // celular antigo sem o nono digito
  if (d.length === 10 && /^[6-9]/.test(d[2])) d = d.slice(0, 2) + '9' + d.slice(2);
  return d;
}

/** Celular brasileiro: DDD valido + 9 + 8 digitos, sem sequencia repetida. */
export function celularValido(d) {
  return /^[1-9][1-9]9\d{8}$/.test(d) && !/^(\d)\1+$/.test(d.slice(2));
}

export const comPais = (d) => '55' + d;

/** Hash estavel para a lista de supressao (nao guardamos o numero). */
export function hashTelefone(e164) {
  return createHmac('sha256', cfg.appSecret).update(e164).digest('hex');
}
