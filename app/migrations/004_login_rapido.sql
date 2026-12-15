-- Login rapido do consultor: nome + celular (cadastrado pela gestao). E-mail e senha ficam so para gestor/financeiro.
ALTER TABLE usuarios ALTER COLUMN email DROP NOT NULL;
ALTER TABLE usuarios ALTER COLUMN senha_hash DROP NOT NULL;
ALTER TABLE usuarios ADD COLUMN telefone text;                 -- 55 + DDD + numero
CREATE UNIQUE INDEX ux_usuarios_telefone ON usuarios (telefone) WHERE telefone IS NOT NULL;
ALTER TABLE usuarios ADD CONSTRAINT ck_usuario_acesso
  CHECK (telefone IS NOT NULL OR (email IS NOT NULL AND senha_hash IS NOT NULL));
