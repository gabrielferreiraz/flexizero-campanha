# FlexiZero: sistema de indicação

Back-end (Node + Fastify + Postgres) e telas mobile-first (HTML/CSS/JS puro) no mesmo container.

## Subir para testar no celular

1. Copie `.env.example` para `.env` e preencha `DB_PASSWORD`, `APP_SECRET`, `ADMIN_EMAIL` e `ADMIN_PASSWORD`.
   - `APP_SECRET`: texto longo e aleatório (ex.: `openssl rand -hex 32`).
   - Para testar no celular na mesma rede Wi-Fi, ponha em `PUBLIC_BASE_URL` o IP do seu PC (ex.: `http://192.168.0.10:3000`). Os links dos associados usam esse endereço.
   - Para ter dados de exemplo, use `SEED_DEMO=true` e `DEMO_PASSWORD=` (mín. 8 caracteres).
2. `docker compose up --build`
3. No celular abra:
   - `/consultor`: consultor entra com **nome + celular** cadastrados pela gestão (aba Equipe); o aparelho fica lembrado por 1 ano. Demonstração: `Carla` + `(67) 98888-0001` ou `Marcos` + `(67) 98888-0002`
   - `/gestao`: gestor (o `ADMIN_EMAIL`) e financeiro (`financeiro@demo.flexizero`) continuam com e-mail + senha, pois aprovam créditos
   - `/i/CODIGO`: página do associado. Os links com código aparecem no log do container quando `SEED_DEMO=true`, e na aba Associados do consultor.
   - `/sair`: pedido de exclusão para quem foi indicado.

O seletor de contatos da agenda só existe no Chrome do Android. No iPhone e em navegadores internos o formulário manual é usado. Para ver o botão de simulação no computador, abra o link do associado com `?demo=1`.

## Publicar (Easypanel, Coolify ou VPS)

- Use a imagem do `Dockerfile` e um Postgres gerenciado ou um container com volume persistente (`DATABASE_URL`).
- Defina `PUBLIC_BASE_URL` com o endereço https final e `TRUST_PROXY=true` atrás do proxy.
- O cookie de sessão só é `Secure` quando `PUBLIC_BASE_URL` começa com `https://`.
- Na subida o container aplica as migrações e cria o primeiro gestor se ainda não existir nenhum.

## Regras implementadas

- Funil sem pular etapas: nova, contatado, negociação, fechou. Perdida exige motivo. Reabrir só o gestor.
- "Fechou" cria um crédito **pendente** (um por indicação, garantido no banco). Quem aprova e aplica é o financeiro. O consultor não aprova.
- Competência do desconto: mês seguinte ao fechamento (mês-calendário, fuso de Campo Grande (MS), sem data de corte).
- Teto: a soma dos descontos aprovados de um associado no mês não passa de 100% da mensalidade.
- Base do 10%: **a própria mensalidade do associado que indicou** (`CREDITO_BASE=indicador`, padrão). `CREDITO_BASE=indicado` calcula sobre a mensalidade de quem fechou. Sem mensalidade cadastrada do associado, o crédito nasce "valor a definir" e o financeiro informa o valor; importar a base (CSV) com a coluna mensalidade deixa o cálculo automático.
- A primeira indicação válida de um número vale. Números que já são associados, já indicados, ou que pediram exclusão, são recusados sem revelar o motivo ao associado.
- Roteamento: carteira do associado; sem consultor, rodízio por menos leads em aberto.
- Importação de associados por CSV (`nome; telefone; cidade; consultor (e-mail); mensalidade`), com simulação.
- LGPD: pedido de exclusão em `/sair`, lista de supressão por hash, anonimização de perdidas após `RETENCAO_DIAS` (padrão 90), histórico de mudanças de status.

## Ainda não feito

- Envio automático de WhatsApp (por decisão, o contato é manual por enquanto).
- Integração com o sistema da associação (SGA). A base entra por CSV.
- Roteamento por região (DDD/cidade) e tela de reatribuição (a rota `POST /api/gestao/leads/:id/reatribuir` já existe).
- Backups do Postgres, monitoramento e página de regulamento.

## Testes

Precisam de um Postgres vazio: `TEST_DATABASE_URL=postgres://usuario@host:5432/flexi_test npm test`. Atenção: o teste apaga e recria o schema `public` desse banco.

## Links e identificação (como o associado entra)

- **Link pessoal** `/i/CODIGO`: gerado quando o indicado fecha (consultor toca "Enviar link FlexiZero") ou em Associados > Adicionar > Um cliente novo (nome + telefone). Credencial forte: mostra tudo do associado.
- **Link do consultor** `/c/CODIGO` e **link geral** `/c/geral` (flyer/QR): o associado digita nome e WhatsApp uma vez (o navegador pode preencher sozinho) e o aparelho lembra. Esse acesso é fraco: só vê as indicações enviadas daquele aparelho, sem valores.
- Aberturas são contadas por associado e por consultor; a lista do consultor mostra primeiro quem abriu e não indicou. A gestão vê a ativação.
- Associado não verificado indica no máximo 10 por dia; o financeiro confirma o associado antes de aprovar o crédito (aprovar um crédito do indicado também verifica o associado). Importar a base verifica por telefone.
- Indicados: seletor de contatos (só Android/Chrome), "colar lista" (um contato por linha) ou digitação.
- `GET /api/gestao/associados/links.csv` exporta os links pessoais para canais da associação.

- Consultor importa contatos da própria agenda em massa (aba Associados > Adicionar > Vários contatos da agenda): seletor do Android ou lista colada. Entram na carteira dele como não verificados; quem já é de outro consultor é ignorado. Rota: POST /api/consultor/associados/lote (até 500 por vez).

- Na importação da agenda o consultor escolhe o destino: **clientes FlexiAuto CG** (viram associados) ou **possíveis clientes** (leads de prospecção própria, sem indicador e sem desconto; fecham normalmente mas não geram crédito). Prospecção respeita a lista de opt-out e não entra nas métricas do programa de indicação; a gestão vê num bloco à parte. Migração 003.

## Revisão (segurança, QA, UX)
- Consultor não assume associado de outro nem sem dono; aprovar crédito não verifica o indicado sozinho; teto de 100% trava o associado (e vale sem mensalidade: máx. 10 créditos); opt-out vale em importações e identificação por link; refechar após estorno reabre o crédito; token fraco não revela nome/consultor cadastrados.
- Pendências conhecidas: ver relatório da revisão (retenção LGPD ampliada, /exclusao com prova de posse, tela de reatribuir lead, rate limit por conta).

## PWA (app instalável)

O sistema é um PWA: `manifest.webmanifest`, `sw.js` (service worker), `offline.html` e `js/pwa.js`. Ícones em `public/img/icons/`.

- **O que é cacheado** (cache `fz-static-<VERSION>`): `offline.html`, logos e ícone, mais CSS/JS/imagens locais à medida que são usados. CSS/JS vão "rede primeiro" (sempre revalida; o cache só serve offline), imagens "cache e atualiza em segundo plano".
- **Nunca cacheado**: `/api/*` (dados pessoais, sessão, LGPD), páginas HTML (`/consultor`, `/i/CODE` etc.), requisições de outras origens, o próprio `sw.js` e o manifest. Sem internet, a navegação cai em `offline.html`.
- **A cada release** que mudar CSS/JS/imagens/offline: suba `VERSION` no topo de `public/sw.js` (ex.: `v1` para `v2`). Quem já usa o app vê o aviso "Nova versão disponível. Atualizar"; ao tocar, a página recarrega com a versão nova. Os caches antigos são apagados no `activate`. Mesmo sem subir a versão, o `index.html` e o JS/CSS novos chegam, porque são buscados na rede; a versão só limpa o cache e dispara o aviso.
- **Instalar**: Android/Chrome mostra o botão "Instalar app" (só para consultor e gestão, depois do login; dispensa vale 14 dias). No iPhone (Safari): Compartilhar > Adicionar à Tela de Início (dica mostrada uma vez). Associados (`/i/` e `/c/`) não veem convite. Exige HTTPS (ou localhost).
- Ao abrir o app instalado, a tela inicial é `/consultor`.
