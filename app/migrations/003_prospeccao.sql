-- Prospeccao propria do consultor: contato da agenda que ainda nao e cliente.
-- Entra como lead sem indicador (associado_id nulo), sem desconto e fora das metricas do programa de indicacao.
ALTER TABLE indicacoes ALTER COLUMN associado_id DROP NOT NULL;
ALTER TABLE indicacoes ADD COLUMN origem text NOT NULL DEFAULT 'indicacao' CHECK (origem IN ('indicacao','prospeccao'));
ALTER TABLE indicacoes ADD CONSTRAINT ck_indicacao_origem CHECK (origem = 'prospeccao' OR associado_id IS NOT NULL);
CREATE INDEX ix_indicacoes_origem ON indicacoes(origem);
