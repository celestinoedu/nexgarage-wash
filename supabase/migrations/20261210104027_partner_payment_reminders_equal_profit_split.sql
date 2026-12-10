-- Executar após nexwash_shared_catalog.sql e nexwash_account_partners.sql.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table public.parceiros
  add column if not exists payment_reminder_dates date[] not null default '{}';
alter table public.partners
  add column if not exists payment_reminder_dates date[] not null default '{}';

create or replace function public.valid_partner_reminder_dates(dates date[])
returns boolean
language sql immutable strict
set search_path = ''
as $$
  select cardinality(dates) <= 3
    and coalesce(array_ndims(dates), 1) = 1
    and coalesce(array_lower(dates, 1), 1) = 1
    and cardinality(dates) = (
      select count(distinct day) from unnest(dates) as reminder(day) where isfinite(day)
    );
$$;

do $$
declare
  target regclass;
begin
  foreach target in array array['public.parceiros'::regclass, 'public.partners'::regclass] loop
    if not exists (
      select 1 from pg_constraint
      where conrelid = target and conname = 'partner_reminder_dates_valid'
    ) then
      execute format(
        'alter table %s add constraint partner_reminder_dates_valid check (public.valid_partner_reminder_dates(payment_reminder_dates))',
        target
      );
    end if;
  end loop;
end;
$$;

-- Cadastros migrados com o mesmo ID e conta usam o lembrete do legado quando
-- sua linha é visível. A view respeita as políticas das duas tabelas.
create or replace view public.payment_reminder_partners
with (security_invoker = true)
as
select p.id, p.account_id, p.store_id, p.nome as name,
       p.show_all_stores as shared, coalesce(p.ativo, true) as active,
       p.payment_reminder_dates, 'parceiros'::text as source
from public.parceiros p
union all
select p.id, p.account_id, p.store_id, p.name,
       true as shared, p.active,
       p.payment_reminder_dates, 'partners'::text as source
from public.partners p
where not exists (
  select 1 from public.parceiros legacy
  where legacy.id = p.id and legacy.account_id = p.account_id
);

revoke all on public.payment_reminder_partners from public, anon;
grant select on public.payment_reminder_partners to authenticated;
grant execute on function public.valid_partner_reminder_dates(date[]) to authenticated;

-- O mês do caixa permanece baseado no pagamento. A regra do serviço usa a data
-- do atendimento vinculado, preservando os snapshots e as entradas avulsas.
create or replace view public.v_rateio_socios
with (security_invoker = true)
as
with entradas as (
  select f.store_id, date_trunc('month', f.data)::date as mes, f.valor,
         f.base_antiga and not coalesce(a.data >= date '2026-12-01', false) as base_antiga
  from public.financeiro f
  left join public.atendimentos a on a.id = f.atendimento_id and a.store_id = f.store_id
  where f.tipo = 'ENTRADA'
)
select
  store_id,
  mes,
  sum(valor) filter (where base_antiga) as entradas_base_antiga,
  sum(valor) filter (where not base_antiga) as entradas_comuns,
  sum(valor) as entradas_total,
  round(
    coalesce(sum(valor) filter (where base_antiga), 0) * 0.40
    + coalesce(sum(valor) filter (where not base_antiga), 0) * 0.50,
    2
  ) as rennan,
  round(
    coalesce(sum(valor) filter (where base_antiga), 0) * 0.60
    + coalesce(sum(valor) filter (where not base_antiga), 0) * 0.50,
    2
  ) as yuri
from entradas
group by store_id, mes
order by mes desc;

commit;
