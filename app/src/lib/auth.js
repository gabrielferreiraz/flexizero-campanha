import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const N = 16384;

export async function hashSenha(senha) {
  const salt = randomBytes(16);
  const key = await scryptAsync(senha, salt, 64, { N });
  return `scrypt$${N}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function conferirSenha(senha, guardado) {
  const [alg, n, saltHex, keyHex] = String(guardado || '').split('$');
  if (alg !== 'scrypt') return false;
  const key = await scryptAsync(String(senha), Buffer.from(saltHex, 'hex'), 64, { N: Number(n) });
  const esperado = Buffer.from(keyHex, 'hex');
  return key.length === esperado.length && timingSafeEqual(key, esperado);
}

export const novoToken = () => randomBytes(32).toString('hex');
export const hashToken = (t) => createHash('sha256').update(t).digest('hex');

/** Codigo aleatorio em base32 (A-Z, 2-7). 10 caracteres = link pessoal (~50 bits); 24 = credencial de aparelho (~120 bits). */
export function novoCodigo(tamanho = 10) {
  const alfabeto = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const b = randomBytes(tamanho);
  let s = '';
  for (let i = 0; i < tamanho; i++) s += alfabeto[b[i] % 32];
  return s;
}
