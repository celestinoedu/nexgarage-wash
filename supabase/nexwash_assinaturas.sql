-- =============================================================================
-- NexWash — mensalidade, avisos, bloqueio por atraso e Mercado Pago
-- =============================================================================
-- Mesma mecânica do NexLab (migrations 0025, 0026 e 0027 de lá), por CONTA:
--   * a Lotus controla a mensalidade de cada conta no painel /app/admin/;
--   * o cliente vê aviso (pop-up 1× por dia + tarja) perto do vencimento e no
--     atraso, nas duas versões (legado e nova);
--   * passados `dias_tolerancia` dias de atraso, a conta é bloqueada NO BANCO:
--     as funções de permissão usadas por todas as policies passam a negar o
--     acesso operacional; só a tela de pagamento continua funcionando;
--   * o pagamento pelo Mercado Pago dá baixa sozinho (Edge Function
--     `mercadopago-webhook`) e o acesso volta na hora.
--
-- Reexecutável. Aplicar no SQL Editor do projeto Supabase do NexWash, depois de
-- backup (docs/MIGRACAO-SEGURA.md). NUNCA aplicar no projeto do NexLab.
-- Nenhuma conta recebe cobrança ao aplicar: sem linha em `assinaturas`, nada
-- muda para o cliente. Passo a passo em docs/ASSINATURAS.md.
--
-- Trava de segurança: as funções de permissão só são substituídas se a
-- definição atual for exatamente a dos scripts do repositório (ou a desta
-- migration, em uma reaplicação). Qualquer diferença aborta tudo, sem alterar
-- nada — nesse caso, rode supabase/diagnostico_assinaturas.sql e revise.

begin;

-- -----------------------------------------------------------------------------
-- Quem pode abrir o painel da Lotus
-- -----------------------------------------------------------------------------
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

comment on table public.platform_admins is
  'Contas da Lotus com acesso ao painel administrativo central do NexWash. Começa vazia; ser proprietário de uma conta não dá acesso.';

alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.platform_admins a where a.user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated;

create or replace function public.exigir_platform_admin()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Acesso restrito à administração do NexWash.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.exigir_platform_admin() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Assinatura de cada conta
-- -----------------------------------------------------------------------------
-- Uma linha por conta. Sem linha a conta não recebe aviso nem bloqueio.
-- `ativa` = true é assinante PAGANTE; false é NÃO PAGANTE (parceria,
-- cortesia, piloto) — sem cobrança, sem aviso e sem bloqueio.
create table if not exists public.assinaturas (
  account_id uuid primary key references public.accounts (id) on delete cascade,
  valor_mensal numeric(10, 2) not null check (valor_mensal >= 0),
  proximo_vencimento date not null,
  -- Dia escolhido no cadastro. Preserva o dia 29/30/31 quando um mês mais
  -- curto obriga a cobrar antes (31/01 → 28/02 → 31/03).
  dia_vencimento smallint not null check (dia_vencimento between 1 and 31),
  dias_aviso smallint not null default 5 check (dias_aviso between 0 and 30),
  ativa boolean not null default true,
  dias_tolerancia smallint not null default 5 check (dias_tolerancia between 0 and 60),
  motivo_nao_pagante text check (length(motivo_nao_pagante) <= 120),
  mp_preapproval_id text unique,
  mp_preapproval_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.assinaturas is
  'Mensalidade NexWash por conta: valor, próximo vencimento, avisos, tolerância antes do bloqueio e débito automático.';
comment on column public.assinaturas.ativa is
  'true = assinante pagante (cobrança, avisos e bloqueio); false = não pagante (parceria/cortesia).';
comment on column public.assinaturas.dias_tolerancia is
  'Dias de atraso tolerados antes do bloqueio. Bloqueia quando hoje > proximo_vencimento + dias_tolerancia.';
comment on column public.assinaturas.motivo_nao_pagante is
  'Anotação interna da Lotus (ex.: "Parceria 100% OFF"). Não é exposta ao cliente.';
comment on column public.assinaturas.mp_preapproval_status is
  'Situação do débito automático no Mercado Pago: pending, authorized, paused ou cancelled.';

drop trigger if exists assinaturas_updated_at on public.assinaturas;
create trigger assinaturas_updated_at
  before update on public.assinaturas
  for each row execute function public.set_updated_at();

-- Histórico que o cliente vê em Plano e cobrança.
create table if not exists public.faturas_assinatura (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts (id) on delete cascade,
  competencia date not null,
  valor numeric(10, 2) not null check (valor >= 0),
  status text not null default 'pendente' check (status in ('pendente', 'paga', 'vencida', 'cancelada')),
  data_vencimento date not null,
  data_pagamento date,
  origem text not null default 'manual' check (origem in ('manual', 'mercadopago')),
  forma_pagamento text,
  mp_payment_id text,
  nota_fiscal_numero text,
  nota_fiscal_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, competencia)
);

comment on table public.faturas_assinatura is
  'Mensalidades NexWash pagas por conta (baixa manual no painel ou Mercado Pago).';
comment on column public.faturas_assinatura.forma_pagamento is
  'Como o cliente pagou (pix, cartao_credito, cartao_debito, boleto, saldo_mercadopago). Nulo em baixas manuais.';

create index if not exists faturas_assinatura_account_competencia_idx
  on public.faturas_assinatura (account_id, competencia desc);

drop trigger if exists faturas_assinatura_updated_at on public.faturas_assinatura;
create trigger faturas_assinatura_updated_at
  before update on public.faturas_assinatura
  for each row execute function public.set_updated_at();

-- Um pagamento do Mercado Pago só é processado uma vez, mesmo que o webhook
-- chegue repetido (payment.created, payment.updated, reenvios).
create table if not exists public.pagamentos_mercadopago (
  mp_payment_id text primary key,
  account_id uuid not null references public.accounts (id) on delete cascade,
  valor numeric(10, 2) not null,
  parcelas integer not null check (parcelas between 1 and 12),
  forma_pagamento text,
  processado_em timestamptz not null default now()
);

comment on table public.pagamentos_mercadopago is
  'Pagamentos do Mercado Pago já processados pelo webhook — garante que cada um dê baixa uma única vez.';

alter table public.assinaturas enable row level security;
alter table public.faturas_assinatura enable row level security;
alter table public.pagamentos_mercadopago enable row level security;
revoke all on public.assinaturas from anon, authenticated;
revoke all on public.faturas_assinatura from anon, authenticated;
revoke all on public.pagamentos_mercadopago from anon, authenticated;

-- O cliente lê a própria assinatura, menos a anotação interna da Lotus.
grant select (
  account_id, valor_mensal, proximo_vencimento, dia_vencimento, dias_aviso, ativa,
  dias_tolerancia, mp_preapproval_id, mp_preapproval_status, created_at, updated_at
) on public.assinaturas to authenticated;
grant select on public.faturas_assinatura to authenticated;

-- -----------------------------------------------------------------------------
-- Regra do bloqueio
-- -----------------------------------------------------------------------------
create or replace function public.account_blocked(p_account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.assinaturas a
     where a.account_id = p_account
       and a.ativa
       and a.proximo_vencimento + a.dias_tolerancia < (now() at time zone 'America/Sao_Paulo')::date
  );
$$;

create or replace function public.store_blocked(p_store uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.stores s
      join public.assinaturas a on a.account_id = s.account_id
     where s.id = p_store
       and a.ativa
       and a.proximo_vencimento + a.dias_tolerancia < (now() at time zone 'America/Sao_Paulo')::date
  );
$$;

-- Executáveis pelo usuário logado porque a policy de parceiros chama
-- account_blocked diretamente; só dizem se a conta está bloqueada.
revoke all on function public.account_blocked(uuid) from public, anon;
revoke all on function public.store_blocked(uuid) from public, anon;
grant execute on function public.account_blocked(uuid) to authenticated;
grant execute on function public.store_blocked(uuid) to authenticated;

-- Usuário da conta (vínculo com a conta ou com alguma loja dela), mesmo
-- bloqueada: só para o que a tela de pagamento precisa ler.
create or replace function public.is_account_user(p_account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null and (
    exists (
      select 1 from public.account_memberships am
       where am.account_id = p_account and am.user_id = (select auth.uid()) and am.active
    )
    or exists (
      select 1 from public.store_memberships sm
        join public.stores s on s.id = sm.store_id
       where s.account_id = p_account and s.active and sm.user_id = (select auth.uid()) and sm.active
    )
  );
$$;

revoke all on function public.is_account_user(uuid) from public, anon;
grant execute on function public.is_account_user(uuid) to authenticated;

drop policy if exists assinaturas_select_propria on public.assinaturas;
create policy assinaturas_select_propria on public.assinaturas for select to authenticated
  using (public.is_account_user(account_id));

drop policy if exists faturas_assinatura_select on public.faturas_assinatura;
create policy faturas_assinatura_select on public.faturas_assinatura for select to authenticated
  using (public.is_account_user(account_id));

-- -----------------------------------------------------------------------------
-- Funções de permissão passam a respeitar o bloqueio
-- -----------------------------------------------------------------------------
-- `has_store_membership` guarda a regra de acesso de sempre e continua
-- liberando a lista de lojas (as duas versões precisam dela para abrir a tela
-- de pagamento). Todas as demais funções ganham "e a conta não está bloqueada".
-- `is_account_member` não muda: conta e dados do negócio seguem legíveis; a
-- única policy operacional que a usava (partners_select) é ajustada abaixo.

-- Um único bloco: confere as seis definições atuais e só então troca. Se
-- qualquer uma divergir, nada é alterado. (Sem tabela temporária: o SQL
-- Editor do Supabase não a mantém entre comandos.)
do $bloco$
declare
  f record;
  atual text;
  divergentes text[] := '{}';
  funcoes constant text[] := array[
    array[
      'public.is_account_admin(uuid)',
      $f$
      select exists(select 1 from account_memberships where account_id = target_account and user_id = auth.uid() and active and role in ('owner', 'admin'));
    $f$,
      null::text,
      $f$
      select exists(select 1 from account_memberships where account_id = target_account and user_id = auth.uid() and active and role in ('owner', 'admin'))
         and not public.account_blocked(target_account);
    $f$
    ],
    array[
      'public.has_store_access(uuid)',
      $f$
      select exists(
        select 1 from stores s
        where s.id = target_store and s.active and (
          exists(select 1 from account_memberships am where am.account_id = s.account_id and am.user_id = auth.uid() and am.active and am.role in ('owner', 'admin'))
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active)
        )
      );
    $f$,
      null::text,
      $f$
      select public.has_store_membership(target_store) and not public.store_blocked(target_store);
    $f$
    ],
    array[
      'public.can_manage_store(uuid)',
      $f$
      select exists(
        select 1 from stores s where s.id = target_store and (
          is_account_admin(s.account_id)
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active and sm.role in ('admin', 'manager'))
        )
      );
    $f$,
      null::text,
      $f$
      select exists(
        select 1 from stores s where s.id = target_store and (
          is_account_admin(s.account_id)
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active and sm.role in ('admin', 'manager'))
        )
      ) and not public.store_blocked(target_store);
    $f$
    ],
    array[
      'public.can_operate_store(uuid)',
      $f$
      select exists(
        select 1 from stores s where s.id = target_store and (
          is_account_admin(s.account_id)
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active and sm.role in ('admin', 'manager', 'operator'))
        )
      );
    $f$,
      null::text,
      $f$
      select exists(
        select 1 from stores s where s.id = target_store and (
          is_account_admin(s.account_id)
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active and sm.role in ('admin', 'manager', 'operator'))
        )
      ) and not public.store_blocked(target_store);
    $f$
    ],
    array[
      'public.can_manage_finance(uuid)',
      $f$
      select exists(
        select 1 from stores s where s.id = target_store and (
          is_account_admin(s.account_id)
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active and sm.role in ('admin', 'manager', 'finance'))
        )
      );
    $f$,
      null::text,
      $f$
      select exists(
        select 1 from stores s where s.id = target_store and (
          is_account_admin(s.account_id)
          or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active and sm.role in ('admin', 'manager', 'finance'))
        )
      ) and not public.store_blocked(target_store);
    $f$
    ],
    array[
      'public.can_operate_account(uuid)',
      -- Versão de supabase/nexwash_account_partners.sql (a que está em uso).
      $f$
      select public.is_account_admin(target_account) or exists(
        select 1
        from public.stores s
        join public.store_memberships sm on sm.store_id = s.id
        where s.account_id = target_account
          and s.active
          and sm.user_id = auth.uid()
          and sm.active
          and sm.role in ('admin', 'manager', 'operator')
      );
    $f$,
      -- Versão original de supabase/nexwash_multistore.sql.
      $f$
      select is_account_admin(target_account) or exists(
        select 1
        from stores s
        join store_memberships sm on sm.store_id = s.id
        where s.account_id = target_account
          and s.active
          and sm.user_id = auth.uid()
          and sm.active
          and sm.role in ('admin', 'manager', 'operator')
      );
    $f$,
      $f$
      select (public.is_account_admin(target_account) or exists(
        select 1
        from public.stores s
        join public.store_memberships sm on sm.store_id = s.id
        where s.account_id = target_account
          and s.active
          and sm.user_id = auth.uid()
          and sm.active
          and sm.role in ('admin', 'manager', 'operator')
      )) and not public.account_blocked(target_account);
    $f$
    ]
  ];
begin
  for f in
    select funcoes[i][1]::regprocedure as assinatura, funcoes[i][2] as original, funcoes[i][3] as original_alternativa, funcoes[i][4] as novo
      from generate_subscripts(funcoes, 1) as i
  loop
    select btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g')) into atual from pg_proc p where p.oid = f.assinatura::oid;
    if atual is distinct from btrim(regexp_replace(f.original, '\s+', ' ', 'g'))
       and atual is distinct from btrim(regexp_replace(coalesce(f.original_alternativa, ''), '\s+', ' ', 'g'))
       and atual is distinct from btrim(regexp_replace(f.novo, '\s+', ' ', 'g')) then
      divergentes := divergentes || f.assinatura::text;
    end if;
  end loop;
  if cardinality(divergentes) > 0 then
    raise exception 'Nada foi alterado: a definição atual difere da esperada em %. Rode supabase/diagnostico_assinaturas.sql e revise antes de aplicar.',
      array_to_string(divergentes, ', ');
  end if;

  -- Regra de acesso de sempre, sem o bloqueio: usada só na lista de lojas.
  create or replace function public.has_store_membership(target_store uuid) returns boolean
  language sql stable security definer set search_path = public as $fn$
    select exists(
      select 1 from stores s
      where s.id = target_store and s.active and (
        exists(select 1 from account_memberships am where am.account_id = s.account_id and am.user_id = auth.uid() and am.active and am.role in ('owner', 'admin'))
        or exists(select 1 from store_memberships sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active)
      )
    );
  $fn$;

  for f in
    select funcoes[i][4] as novo, p.proname, p.proargnames[1] as parametro
      from generate_subscripts(funcoes, 1) as i
      join pg_proc p on p.oid = (funcoes[i][1]::regprocedure)::oid
  loop
    -- Só o corpo muda: nome, parâmetros, retorno, security definer e
    -- search_path continuam os mesmos, e as policies seguem apontando para ela.
    execute format(
      'create or replace function public.%I(%I uuid) returns boolean language sql stable security definer set search_path = public as %L',
      f.proname, f.parametro, f.novo
    );
  end loop;
end;
$bloco$;

revoke all on function public.has_store_membership(uuid) from public, anon;
grant execute on function public.has_store_membership(uuid) to authenticated;

-- A lista de lojas continua visível com a conta bloqueada (tela de pagamento).
drop policy if exists stores_select_access on public.stores;
create policy stores_select_access on public.stores for select
  using (public.has_store_membership(id));

-- Parceiros da versão nova são dados operacionais: entram no bloqueio.
drop policy if exists partners_select on public.partners;
create policy partners_select on public.partners for select
  using (public.is_account_member(account_id) and not public.account_blocked(account_id));

-- -----------------------------------------------------------------------------
-- Núcleo da baixa (sem checagem de permissão — só chamado por funções que já
-- validaram quem está chamando)
-- -----------------------------------------------------------------------------
create or replace function public.quitar_mensalidade(
  p_account_id uuid,
  p_valor numeric,
  p_data_pagamento date,
  p_origem text default 'manual',
  p_forma_pagamento text default null,
  p_mp_payment_id text default null
)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assinatura public.assinaturas;
  v_mes date;
  v_ultimo_dia integer;
  v_proximo date;
begin
  select * into v_assinatura from public.assinaturas
   where account_id = p_account_id
   for update;
  if not found then
    raise exception 'Configure a assinatura antes de registrar pagamentos.';
  end if;
  if p_valor is null or p_valor < 0 then
    raise exception 'Informe o valor pago.';
  end if;

  insert into public.faturas_assinatura (
    account_id, competencia, valor, status, data_vencimento, data_pagamento,
    origem, forma_pagamento, mp_payment_id
  )
  values (
    p_account_id,
    date_trunc('month', v_assinatura.proximo_vencimento)::date,
    p_valor,
    'paga',
    v_assinatura.proximo_vencimento,
    coalesce(p_data_pagamento, (now() at time zone 'America/Sao_Paulo')::date),
    p_origem,
    p_forma_pagamento,
    p_mp_payment_id
  )
  on conflict (account_id, competencia) do update
     set valor = excluded.valor,
         status = 'paga',
         data_vencimento = excluded.data_vencimento,
         data_pagamento = excluded.data_pagamento,
         origem = excluded.origem,
         forma_pagamento = excluded.forma_pagamento,
         mp_payment_id = excluded.mp_payment_id;

  v_mes := (date_trunc('month', v_assinatura.proximo_vencimento) + interval '1 month')::date;
  v_ultimo_dia := extract(day from (v_mes + interval '1 month' - interval '1 day'))::integer;
  v_proximo := v_mes + (least(v_assinatura.dia_vencimento, v_ultimo_dia) - 1);

  update public.assinaturas set proximo_vencimento = v_proximo where account_id = p_account_id;
  return v_proximo;
end;
$$;

revoke all on function public.quitar_mensalidade(uuid, numeric, date, text, text, text) from public, anon, authenticated;

-- Chamada pela Edge Function do webhook (service role). Um pagamento pode
-- quitar várias mensalidades atrasadas de uma vez; cada uma avança um mês.
create or replace function public.registrar_pagamento_mercadopago(
  p_account_id uuid,
  p_mp_payment_id text,
  p_valor_total numeric,
  p_parcelas integer,
  p_data_pagamento date,
  p_forma_pagamento text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_parcelas integer := greatest(1, least(coalesce(p_parcelas, 1), 12));
  v_valor_parcela numeric := round(p_valor_total / v_parcelas, 2);
begin
  insert into public.pagamentos_mercadopago (mp_payment_id, account_id, valor, parcelas, forma_pagamento)
  values (p_mp_payment_id, p_account_id, p_valor_total, v_parcelas, p_forma_pagamento)
  on conflict (mp_payment_id) do nothing;
  if not found then
    return false; -- já processado antes
  end if;

  for i in 1..v_parcelas loop
    perform public.quitar_mensalidade(
      p_account_id, v_valor_parcela, p_data_pagamento, 'mercadopago', p_forma_pagamento, p_mp_payment_id
    );
  end loop;
  return true;
end;
$$;

revoke all on function public.registrar_pagamento_mercadopago(uuid, text, numeric, integer, date, text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.registrar_pagamento_mercadopago(uuid, text, numeric, integer, date, text) to service_role;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Funções do painel (somente platform_admins)
-- -----------------------------------------------------------------------------
drop function if exists public.admin_listar_assinaturas();
create function public.admin_listar_assinaturas()
returns table (
  account_id uuid,
  nome text,
  email text,
  telefone text,
  criada_em timestamptz,
  lojas bigint,
  usuarios_ativos bigint,
  valor_mensal numeric,
  proximo_vencimento date,
  dia_vencimento smallint,
  dias_aviso smallint,
  ativa boolean,
  ultimo_pagamento date,
  debito_automatico text,
  dias_tolerancia smallint,
  motivo_nao_pagante text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.exigir_platform_admin();

  return query
  select c.id,
         coalesce(nullif(btrim(bp.trade_name), ''), c.name),
         coalesce(nullif(btrim(bp.email), ''), u.email::text),
         coalesce(nullif(btrim(bp.whatsapp), ''), nullif(btrim(bp.phone), '')),
         c.created_at,
         (select count(*) from public.stores s where s.account_id = c.id and s.active),
         (select count(distinct x.user_id) from (
            select am.user_id from public.account_memberships am where am.account_id = c.id and am.active
            union
            select sm.user_id from public.store_memberships sm
              join public.stores s on s.id = sm.store_id
             where s.account_id = c.id and sm.active
          ) x),
         a.valor_mensal,
         a.proximo_vencimento,
         a.dia_vencimento,
         a.dias_aviso,
         a.ativa,
         (select max(f.data_pagamento) from public.faturas_assinatura f
           where f.account_id = c.id and f.status = 'paga'),
         a.mp_preapproval_status,
         a.dias_tolerancia,
         a.motivo_nao_pagante
    from public.accounts c
    left join public.business_profiles bp on bp.account_id = c.id
    left join auth.users u on u.id = c.owner_user_id
    left join public.assinaturas a on a.account_id = c.id
   order by 2;
end;
$$;

drop function if exists public.admin_salvar_assinatura(uuid, numeric, date, integer, boolean, integer, text);
create function public.admin_salvar_assinatura(
  p_account_id uuid,
  p_valor_mensal numeric,
  p_proximo_vencimento date,
  p_dias_aviso integer,
  p_ativa boolean,
  p_dias_tolerancia integer,
  p_motivo_nao_pagante text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.exigir_platform_admin();

  if p_valor_mensal is null or p_valor_mensal < 0 then
    raise exception 'Informe o valor da mensalidade.';
  end if;
  if p_proximo_vencimento is null then
    raise exception 'Informe o próximo vencimento.';
  end if;

  insert into public.assinaturas as a (
    account_id, valor_mensal, proximo_vencimento, dia_vencimento, dias_aviso, ativa, dias_tolerancia,
    motivo_nao_pagante
  )
  values (
    p_account_id,
    p_valor_mensal,
    p_proximo_vencimento,
    extract(day from p_proximo_vencimento)::smallint,
    coalesce(p_dias_aviso, 5),
    coalesce(p_ativa, true),
    coalesce(p_dias_tolerancia, 5),
    case when coalesce(p_ativa, true) then null else nullif(btrim(p_motivo_nao_pagante), '') end
  )
  on conflict (account_id) do update
     set valor_mensal = excluded.valor_mensal,
         -- Só redefine o dia quando a data foi realmente trocada; salvar sem
         -- mexer num 28/02 não pode transformar um cliente "dia 31" em "dia 28".
         dia_vencimento = case
           when a.proximo_vencimento = excluded.proximo_vencimento then a.dia_vencimento
           else excluded.dia_vencimento
         end,
         proximo_vencimento = excluded.proximo_vencimento,
         dias_aviso = excluded.dias_aviso,
         ativa = excluded.ativa,
         dias_tolerancia = excluded.dias_tolerancia,
         motivo_nao_pagante = excluded.motivo_nao_pagante;
end;
$$;

-- Dá baixa no vencimento atual e avança para o mês seguinte.
create or replace function public.admin_registrar_pagamento(
  p_account_id uuid,
  p_valor numeric,
  p_data_pagamento date
)
returns date
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.exigir_platform_admin();
  return public.quitar_mensalidade(p_account_id, p_valor, p_data_pagamento);
end;
$$;

-- Corrige um pagamento registrado por engano: remove o último pagamento e
-- devolve o vencimento para a data que ele havia quitado.
create or replace function public.admin_desfazer_ultimo_pagamento(p_account_id uuid)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fatura public.faturas_assinatura;
begin
  perform public.exigir_platform_admin();

  select * into v_fatura from public.faturas_assinatura
   where account_id = p_account_id and status = 'paga'
   order by data_vencimento desc
   limit 1;
  if not found then
    raise exception 'Não há pagamento para desfazer.';
  end if;

  delete from public.faturas_assinatura where id = v_fatura.id;
  update public.assinaturas
     set proximo_vencimento = v_fatura.data_vencimento
   where account_id = p_account_id;
  return v_fatura.data_vencimento;
end;
$$;

drop function if exists public.admin_listar_pagamentos(uuid);
create function public.admin_listar_pagamentos(p_account_id uuid)
returns table (
  id uuid,
  competencia date,
  valor numeric,
  data_vencimento date,
  data_pagamento date,
  origem text,
  forma_pagamento text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.exigir_platform_admin();

  return query
  select f.id, f.competencia, f.valor, f.data_vencimento, f.data_pagamento, f.origem, f.forma_pagamento
    from public.faturas_assinatura f
   where f.account_id = p_account_id and f.status = 'paga'
   order by f.data_vencimento desc
   limit 24;
end;
$$;

revoke all on function public.admin_listar_assinaturas() from public, anon;
revoke all on function public.admin_salvar_assinatura(uuid, numeric, date, integer, boolean, integer, text) from public, anon;
revoke all on function public.admin_registrar_pagamento(uuid, numeric, date) from public, anon;
revoke all on function public.admin_desfazer_ultimo_pagamento(uuid) from public, anon;
revoke all on function public.admin_listar_pagamentos(uuid) from public, anon;
grant execute on function public.admin_listar_assinaturas() to authenticated;
grant execute on function public.admin_salvar_assinatura(uuid, numeric, date, integer, boolean, integer, text) to authenticated;
grant execute on function public.admin_registrar_pagamento(uuid, numeric, date) to authenticated;
grant execute on function public.admin_desfazer_ultimo_pagamento(uuid) to authenticated;
grant execute on function public.admin_listar_pagamentos(uuid) to authenticated;

commit;

-- Depois de aplicar, libere o painel para a SUA conta de login do NexWash:
--   insert into public.platform_admins (user_id)
--   select id from auth.users where email = 'SEU_EMAIL_DE_LOGIN'
--   on conflict do nothing;
