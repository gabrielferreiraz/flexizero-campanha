const TZ = 'America/Campo_Grande';

/** 'YYYY-MM-DD' no fuso de Campo Grande (MS). */
export function dataSP(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Primeiro dia do mes seguinte (mes-calendario, sem data de corte). */
export function competenciaSeguinte(d = new Date()) {
  const [y, m] = dataSP(d).split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

export function competenciaAtual(d = new Date()) {
  const [y, m] = dataSP(d).split('-');
  return `${y}-${m}-01`;
}

/** Aceita 'YYYY-MM' e devolve 'YYYY-MM-01', ou null se invalido. */
export function competenciaDe(texto) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(texto || ''));
  return m ? `${m[1]}-${m[2]}-01` : null;
}

export function mesSeguinteDe(yyyyMm01) {
  const [y, m] = yyyyMm01.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}
