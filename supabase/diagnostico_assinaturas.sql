-- NexWash — diagnóstico da mensalidade (somente leitura; pode rodar à vontade).
-- Rode no SQL Editor do projeto do NexWash antes e depois de aplicar
-- supabase/nexwash_assinaturas.sql.

-- 1) A migration já foi aplicada?
select
  to_regclass('public.assinaturas') is not null as tabela_assinaturas,
  to_regclass('public.faturas_assinatura') is not null as tabela_faturas,
  to_regprocedure('public.account_blocked(uuid)') is not null as funcao_bloqueio,
  to_regprocedure('public.has_store_membership(uuid)') is not null as funcao_lista_lojas,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'has_store_access'
      and p.prosrc like '%store_blocked%') = 1 as bloqueio_ativo_nas_permissoes;

-- 2) Definição atual das funções de permissão que a migration altera.
--    Se a migration recusar aplicar ("a definição atual difere da esperada"),
--    copie este resultado para revisão.
select p.proname as funcao, pg_get_functiondef(p.oid) as definicao_atual
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('is_account_admin', 'has_store_access', 'can_manage_store', 'can_operate_store', 'can_manage_finance', 'can_operate_account')
 order by p.proname;

-- 3) Contas e situação da mensalidade (só funciona depois da migration).
--    Descomente depois de aplicar:
-- select c.name as conta, a.valor_mensal, a.proximo_vencimento, a.dia_vencimento,
--        a.ativa as pagante, a.dias_tolerancia, a.mp_preapproval_status as debito_automatico,
--        public.account_blocked(c.id) as bloqueada
--   from public.accounts c left join public.assinaturas a on a.account_id = c.id
--  order by c.name;
