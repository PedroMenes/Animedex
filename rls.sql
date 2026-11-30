-- ============================================================
-- Row-Level Security — AnimeDex
-- Projeto Final de Redes de Computadores e Cloud Computing
--
-- Para rodar no SQL Editor do Supabase.
-- As seções 1 e 2 já foram aplicadas; a 3 é o roteiro da apresentação.
-- ============================================================


-- ------------------------------------------------------------
-- COMO A PROTEÇÃO FUNCIONA AQUI
-- ------------------------------------------------------------
-- A aplicação tem autenticação própria (bcrypt + cookie assinado) e é o
-- único cliente do banco: o navegador fala com o servidor Node, e só o
-- servidor fala com o PostgreSQL. Isso dá duas camadas independentes:
--
--   1ª  Permissões de tabela (GRANT)
--       Os papéis públicos `anon` e `authenticated`, que a API REST do
--       Supabase usa, não receberam SELECT/INSERT/UPDATE/DELETE nestas
--       tabelas. Qualquer requisição com a chave pública é recusada.
--
--   2ª  Row-Level Security
--       Com o RLS ativo e nenhuma política permissiva, esses papéis não
--       enxergam linha alguma — mesmo que um GRANT seja concedido por
--       engano no futuro. É a rede de proteção da primeira camada.
--
-- A aplicação continua funcionando porque conecta como `postgres`, que é
-- dona das tabelas, e o dono ignora o RLS por padrão.


-- ------------------------------------------------------------
-- 1. ATIVAÇÃO (já aplicada)
-- ------------------------------------------------------------

ALTER TABLE users   ENABLE ROW LEVEL SECURITY;
ALTER TABLE lists   ENABLE ROW LEVEL SECURITY;
ALTER TABLE reading ENABLE ROW LEVEL SECURITY;


-- ------------------------------------------------------------
-- 2. CONFERÊNCIA — mostra o estado atual
-- ------------------------------------------------------------

SELECT c.relname                     AS tabela,
       c.relrowsecurity              AS rls_ativo,
       pg_get_userbyid(c.relowner)   AS dono
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relname IN ('users', 'lists', 'reading')
 ORDER BY 1;

-- Esperado: rls_ativo = true nas três, dono = postgres.

-- A segunda camada: quais privilégios os papéis públicos realmente têm.
-- Esta consulta é a prova mais forte, porque mostra a ausência de SELECT.

SELECT grantee,
       table_name,
       string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privilegios
  FROM information_schema.role_table_grants
 WHERE table_schema = 'public'
   AND grantee IN ('anon', 'authenticated')
 GROUP BY grantee, table_name
 ORDER BY table_name, grantee;

-- Esperado: apenas REFERENCES, TRIGGER, TRUNCATE — nenhum SELECT, INSERT,
-- UPDATE ou DELETE. Esses três não permitem ler nem gravar dado algum.


-- ------------------------------------------------------------
-- 3. DEMONSTRAÇÃO AO VIVO
-- ------------------------------------------------------------
-- Os dois blocos abaixo rodam dentro de transações revertidas: ao final,
-- nada do que eles fazem permanece no banco. Em PostgreSQL o DDL também é
-- transacional, então o ROLLBACK desfaz inclusive o ALTER TABLE.

-- 3a. O cenário SEM proteção: uma permissão concedida sem RLS expõe tudo
BEGIN;
  ALTER TABLE lists DISABLE ROW LEVEL SECURITY;
  GRANT SELECT ON lists TO anon;

  SET LOCAL ROLE anon;
  SELECT count(*) AS linhas_que_o_publico_veria FROM lists;
ROLLBACK;

-- 3b. O mesmo GRANT, agora COM o RLS ativo
BEGIN;
  GRANT SELECT ON lists TO anon;

  SET LOCAL ROLE anon;
  SELECT count(*) AS linhas_que_o_publico_ve FROM lists;
ROLLBACK;

-- 3a devolve o total de linhas da tabela; 3b devolve 0.
-- A diferença entre os dois números é o que o RLS está fazendo.

-- 3c. E a aplicação? Continua enxergando tudo, porque conecta como dona:
SELECT (SELECT count(*) FROM lists)   AS animes,
       (SELECT count(*) FROM reading) AS leituras;


-- ------------------------------------------------------------
-- 4. CAMINHO PARA O SUPABASE AUTH  (NÃO aplicado — referência)
-- ------------------------------------------------------------
-- Se um dia a autenticação migrar para o Supabase Auth, o isolamento entre
-- usuários passa a ser feito pelo próprio banco, e não mais pela aplicação.
-- A política abaixo é a que faria isso. Ela está comentada de propósito:
-- com a autenticação atual, `auth.uid()` é sempre nulo, então ela não teria
-- efeito nenhum e só daria uma falsa sensação de proteção.
--
--   ALTER TABLE lists ADD COLUMN user_uuid UUID REFERENCES auth.users(id);
--
--   CREATE POLICY lista_propria ON lists
--     FOR ALL
--     USING      (user_uuid = auth.uid())
--     WITH CHECK (user_uuid = auth.uid());
--
-- Hoje o isolamento entre usuários é garantido pela aplicação: toda consulta
-- filtra por user_id, e o identificador vem de um cookie assinado que o
-- cliente não consegue forjar.
