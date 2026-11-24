-- NexWash — programa a mensalidade das contas existentes (23/11/2026).
-- R$ 100,00 por mês, vencimento todo dia 25, primeiro vencimento 25/11/2026.
-- Aviso 5 dias antes; bloqueio após 5 dias de atraso (a partir de 01/12/2026
-- se a mensalidade de 25/11 não for paga).
--
-- Rodar no SQL Editor DEPOIS de supabase/nexwash_assinaturas.sql.
-- Reexecutável: conta que já tem assinatura não é alterada (ajustes depois
-- são feitos no painel /app/admin/).

insert into public.assinaturas (account_id, valor_mensal, proximo_vencimento, dia_vencimento, dias_aviso, dias_tolerancia, ativa)
select c.id, 100.00, date '2026-11-25', 25, 5, 5, true
  from public.accounts c
 where not exists (select 1 from public.assinaturas a where a.account_id = c.id)
on conflict (account_id) do nothing;

-- Conferência
select c.name as conta, a.valor_mensal, a.proximo_vencimento, a.dia_vencimento, a.dias_aviso, a.dias_tolerancia, a.ativa as pagante
  from public.accounts c
  left join public.assinaturas a on a.account_id = c.id
 order by c.name;
