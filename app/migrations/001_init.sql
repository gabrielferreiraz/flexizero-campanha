-- FlexiZero: esquema inicial

CREATE TABLE usuarios (
  id          serial PRIMARY KEY,
  nome        text NOT NULL,
  email       text NOT NULL UNIQUE,
  senha_hash  text NOT NULL,
  papel       text NOT NULL CHECK (papel IN ('consultor','gestor','financeiro')),
  ativo       boolean NOT NULL DEFAULT true,
  criado_em   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessoes (
  token_hash  text PRIMARY KEY,
  usuario_id  integer NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em   timestamptz NOT NULL,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_sessoes_usuario ON sessoes(usuario_id);

-- Associados que indicam. O codigo do link e aleatorio (nao derivado de id ou telefone).
CREATE TABLE associados (
  id               serial PRIMARY KEY,
  codigo           text NOT NULL UNIQUE,
  nome             text NOT NULL,
  telefone         text NOT NULL UNIQUE,           -- 55 + DDD + numero
  cidade           text,
  consultor_id     integer REFERENCES usuarios(id),
  mensalidade      numeric(10,2),
  ativo            boolean NOT NULL DEFAULT true,
  link_enviado_em  timestamptz,
  criado_em        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_associados_consultor ON associados(consultor_id);

CREATE TABLE indicacoes (
  id                   serial PRIMARY KEY,
  associado_id         integer NOT NULL REFERENCES associados(id),
  consultor_id         integer REFERENCES usuarios(id),
  nome                 text NOT NULL,
  telefone             text NOT NULL,               -- 55 + DDD + numero
  status               text NOT NULL DEFAULT 'nova'
                       CHECK (status IN ('nova','contatado','negociacao','fechou','perdida','optout')),
  motivo               text,
  mensalidade_indicado numeric(10,2),
  regra_roteamento     text,                        -- carteira | rodizio
  criado_em            timestamptz NOT NULL DEFAULT now(),
  atualizado_em        timestamptz NOT NULL DEFAULT now()
);
-- A mesma pessoa nao pode ter duas indicacoes ativas: a primeira indicacao valida vale.
CREATE UNIQUE INDEX uq_indicacao_ativa ON indicacoes(telefone) WHERE status NOT IN ('perdida','optout');
CREATE INDEX ix_indicacoes_consultor ON indicacoes(consultor_id, status);
CREATE INDEX ix_indicacoes_associado ON indicacoes(associado_id);

-- Historico imutavel de mudancas
CREATE TABLE indicacao_eventos (
  id            bigserial PRIMARY KEY,
  indicacao_id  integer NOT NULL REFERENCES indicacoes(id) ON DELETE CASCADE,
  usuario_id    integer REFERENCES usuarios(id),
  de_status     text,
  para_status   text,
  detalhe       text,
  criado_em     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_eventos_indicacao ON indicacao_eventos(indicacao_id);

-- Livro de creditos: um credito por indicacao fechada (UNIQUE garante idempotencia)
CREATE TABLE creditos (
  id            serial PRIMARY KEY,
  indicacao_id  integer NOT NULL UNIQUE REFERENCES indicacoes(id),
  associado_id  integer NOT NULL REFERENCES associados(id),
  valor         numeric(10,2),                      -- 10% da base definida em CREDITO_BASE; pode faltar ate o financeiro informar
  competencia   date NOT NULL,                      -- primeiro dia do mes em que o desconto vale
  status        text NOT NULL DEFAULT 'pendente'
                CHECK (status IN ('pendente','aprovado','aplicado','estornado')),
  decidido_por  integer REFERENCES usuarios(id),
  decidido_em   timestamptz,
  observacao    text,
  criado_em     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_creditos_competencia ON creditos(competencia, status);
CREATE INDEX ix_creditos_associado ON creditos(associado_id, competencia);

-- Telefones que pediram para nao ser contatados (guardamos so o hash)
CREATE TABLE supressao (
  telefone_hash text PRIMARY KEY,
  criado_em     timestamptz NOT NULL DEFAULT now()
);

-- Evita duplicar o envio quando o associado toca duas vezes ou a rede falha
CREATE TABLE idempotencia (
  chave         text PRIMARY KEY,
  associado_id  integer NOT NULL REFERENCES associados(id),
  resposta      jsonb NOT NULL,
  criado_em     timestamptz NOT NULL DEFAULT now()
);
