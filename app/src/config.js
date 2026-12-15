const publicBaseUrl = (process.env.PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const prod = process.env.NODE_ENV === 'production';

if (prod && !process.env.APP_SECRET) {
  console.error('APP_SECRET precisa estar definido em producao.');
  process.exit(1);
}

// Limites de taxa; em testes automatizados use RATE_RELAX=true
const rate = (n) => (process.env.RATE_RELAX === 'true' ? 100000 : n);

export const cfg = {
  rate,
  port: Number(process.env.PORT) || 3000,
  databaseUrl: process.env.DATABASE_URL || 'postgres://flexi:flexi@localhost:5432/flexizero',
  publicBaseUrl,
  prod,
  cookieSecure: publicBaseUrl.startsWith('https://'),
  trustProxy: process.env.TRUST_PROXY === 'true',
  appSecret: process.env.APP_SECRET || 'dev-only-secret',
  // Regra do programa (ainda a confirmar com a diretoria):
  // 'indicado'  -> 10% da mensalidade do indicado (texto do briefing)
  // 'indicador' -> 10% da mensalidade do associado que indicou
  // Decidido: 10% da própria mensalidade do associado que indicou. 'indicado' (10% da mensalidade de quem fechou) só se CREDITO_BASE=indicado.
  creditoBase: process.env.CREDITO_BASE === 'indicado' ? 'indicado' : 'indicador',
  creditoPct: Number(process.env.CREDITO_PCT) || 10,
  retencaoDias: Number(process.env.RETENCAO_DIAS) || 90,
  maxPorEnvio: 20,
  maxPorDia: 50,
  maxPorDiaNaoVerificado: 10, // ate alguem confirmar que o indicador e associado ativo
  sessaoDias: 60,
  sessaoRapidaDias: 365, // consultor: entra uma vez com nome + celular e o aparelho fica lembrado
};
