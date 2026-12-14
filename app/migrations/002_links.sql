-- Links por consultor, identificacao do associado pelo proprio link e rastreio de aberturas

-- Cada consultor tem um link unico (igual para todos os associados dele)
ALTER TABLE usuarios ADD COLUMN codigo_link text UNIQUE;
UPDATE usuarios SET codigo_link = upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
 WHERE papel = 'consultor' AND codigo_link IS NULL;

ALTER TABLE associados
  ADD COLUMN verificado boolean NOT NULL DEFAULT false,   -- confirmado como associado ativo (base importada ou financeiro)
  ADD COLUMN origem text NOT NULL DEFAULT 'importado'
    CHECK (origem IN ('importado','link','fechamento','cadastro_rapido')),
  ADD COLUMN aberturas integer NOT NULL DEFAULT 0,
  ADD COLUMN primeira_abertura_em timestamptz,
  ADD COLUMN ultima_abertura_em timestamptz,
  ADD COLUMN indicou_em timestamptz;
-- quem ja existia veio da base da associacao
UPDATE associados SET verificado = true;

-- Quem se identifica digitando o telefone recebe uma credencial "fraca": so enxerga as proprias indicacoes
-- feitas naquele aparelho. O codigo pessoal do associado (link pessoal) continua sendo a credencial "forte".
CREATE TABLE acessos (
  token_hash   text PRIMARY KEY,
  associado_id integer NOT NULL REFERENCES associados(id) ON DELETE CASCADE,
  criado_em    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_acessos_associado ON acessos(associado_id);

ALTER TABLE indicacoes ADD COLUMN acesso_hash text;

-- Aberturas dos links dos consultores por dia (sem dado pessoal). consultor_id 0 = link geral da campanha.
CREATE TABLE visitas_link (
  consultor_id integer NOT NULL,
  dia          date NOT NULL,
  aberturas    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (consultor_id, dia)
);
