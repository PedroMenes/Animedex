# Migração para o Supabase

Esta branch (`supabase`) faz o AnimeDex rodar sobre PostgreSQL gerenciado, mantendo
o mesmo schema documentado na Parte 1 do projeto: três tabelas (`users`, `lists`,
`reading`), com os dados descritivos em uma coluna `data` do tipo `JSONB`.

A branch `main` continua no Turso e **não é afetada**.

## Como o banco é escolhido

O `server.js` decide em tempo de execução, nesta ordem:

| Variável presente | Banco usado |
| --- | --- |
| `DATABASE_URL` | PostgreSQL (Supabase) |
| `TURSO_URL` + `TURSO_TOKEN` | Turso |
| nenhuma | JSON local (`data.json`) |

Como produção só tem `TURSO_*` configurado no painel do Render, ela permanece no
Turso mesmo que esta branch seja mesclada em `main`.

O SSL é ligado automaticamente para qualquer host remoto e desligado para
`localhost`, para permitir testes contra um PostgreSQL local.

## 1. Criar o projeto no Supabase

1. Criar um projeto novo, **plano Free**, sem cadastrar cartão.
2. Convidar os outros dois integrantes com contas individuais (requisito de
   governança/IAM da Parte 3).

As tabelas **não precisam ser criadas à mão**: o `initDb()` executa o
`CREATE TABLE IF NOT EXISTS` das três tabelas na primeira vez que o servidor sobe.

## 2. Pegar a connection string

No painel: **Project Settings → Database → Connection string**.

Use a opção **Session pooler**, não a conexão direta. A conexão direta exige IPv6,
que não funciona em boa parte das redes nem no Render; o pooler de sessão funciona
sobre IPv4 e mantém o suporte a tudo que o driver precisa.

A string tem este formato:

```
postgresql://postgres.<ref>:<senha>@aws-0-<regiao>.pooler.supabase.com:5432/postgres
```

## 3. Rodar localmente

Criar um arquivo `.env` na raiz (já está no `.gitignore`, nunca é versionado):

```
DATABASE_URL=postgresql://postgres.<ref>:<senha>@aws-0-<regiao>.pooler.supabase.com:5432/postgres
SESSION_SECRET=qualquer-string-longa-e-aleatoria
```

Depois:

```bash
npm install
npm start
```

O log deve mostrar `[db] usando PostgreSQL (Supabase)`.

## 4. Publicar para a apresentação

Criar um **segundo serviço** no Render apontando para o mesmo repositório, mas para
a branch `supabase`, com suas próprias variáveis de ambiente. O serviço `animedex`
original continua seguindo `main` e não é tocado.

As chaves vão no painel do Render, nunca no `render.yaml`.

## 5. Row-Level Security (Parte 3)

Rodar no SQL Editor do Supabase:

```sql
ALTER TABLE lists   ENABLE ROW LEVEL SECURITY;
ALTER TABLE reading ENABLE ROW LEVEL SECURITY;
ALTER TABLE users   ENABLE ROW LEVEL SECURITY;
```

Já aplicado. O script completo, com a conferência e o roteiro de demonstração,
está em [rls.sql](rls.sql).

**São duas camadas independentes**, e vale saber a diferença na hora de apresentar:

| Camada | O que faz |
| --- | --- |
| Permissões de tabela (`GRANT`) | Os papéis `anon` e `authenticated`, usados pela API REST do Supabase, nunca receberam `SELECT` nestas tabelas. Uma requisição com a chave pública é recusada por falta de permissão. |
| Row-Level Security | Com o RLS ativo e nenhuma política permissiva, esses papéis não enxergam linha alguma — mesmo que um `GRANT` seja concedido por engano depois. |

Como as tabelas foram criadas por SQL direto (pelo `initDb()`), e não pelo painel,
elas já nasceram sem permissão para os papéis públicos. Ou seja: **mesmo antes do
RLS a API pública não lia nada.** O RLS é a segunda barreira, não a primeira.

Por isso a demonstração não é "com a chave pública não vem nada" — isso já era
verdade. O contraste que mostra o RLS trabalhando está na seção 3 do `rls.sql`:
conceder a permissão de leitura dentro de uma transação, ler como `anon` com e sem
RLS, e comparar os números. Tudo roda dentro de `BEGIN`/`ROLLBACK`, então nada
permanece no banco — em PostgreSQL o DDL também é transacional.

A aplicação continua funcionando porque conecta como `postgres`, dona das tabelas,
e o dono ignora o RLS por padrão.

**Observação honesta para a apresentação:** o isolamento *entre usuários* é
garantido pela aplicação (cada consulta filtra por `user_id`, e a sessão vem de um
cookie assinado), não por `auth.uid()`. Usar `auth.uid()` exigiria migrar a
autenticação para o Supabase Auth, o que não foi feito nesta entrega — o caminho
está documentado na seção 4 do `rls.sql`.

## O que mudou no código

Apenas a camada de acesso a dados, cerca de 126 linhas:

- Um adaptador `dbQuery(sql, args)` que converte os marcadores `?` do libSQL para
  `$1, $2…` do PostgreSQL, permitindo que cada consulta seja escrita uma vez só.
- `parseData()`, porque o `JSONB` volta como objeto e o `TEXT` do Turso como string.
- `initTurso()` virou `initDb()`, gerando o DDL com os tipos de cada banco.
- `created_at` recebe `Number()`, porque o driver do PostgreSQL devolve `BIGINT`
  como string para não perder precisão.

Os 17 endpoints da API e todo o frontend ficaram inalterados.

O `ON CONFLICT (...) DO UPDATE SET ... excluded.*` do upsert é idêntico nos dois
bancos e foi aproveitado sem mudança.
