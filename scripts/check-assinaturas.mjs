// Ensaio PostgreSQL descartável (PGlite) da mensalidade e do bloqueio por
// atraso; nunca usa credenciais de produção.  npm run test:assinaturas
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import * as regras from "../js/assinatura.mjs";

const db = new PGlite();
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const sql = (s) => db.exec(s);
const rows = async (q, params) => (await db.query(q, params)).rows;
const count = async (table) => Number((await rows(`select count(*) as n from ${table}`))[0].n);
const ler = (arquivo) => readFile(new URL(`../supabase/${arquivo}`, import.meta.url), "utf8");

// Mínimo do Supabase: auth.users, auth.uid() e os papéis.
await sql(`create schema auth;
  create role anon; create role authenticated; create role service_role;
  create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;`);
// gen_random_uuid() já é nativo; o PGlite não traz a extensão pgcrypto.
await sql((await ler("nexwash_multistore.sql")).replace("create extension if not exists pgcrypto;", ""));
await sql(await ler("nexwash_account_partners.sql"));
await sql(`grant select, insert, update, delete on all tables in schema public to authenticated;`);

// Conta 1 (dono 101, operador de loja 102) e conta 2 (dono 103).
await sql(`insert into auth.users(id, email) values
    ('${id(101)}','dono@a.com'),('${id(102)}','operador@a.com'),('${id(103)}','dono@b.com'),('${id(900)}','lotus@lotus.com');
  insert into accounts(id, name, owner_user_id) values ('${id(1)}','Conta A','${id(101)}'),('${id(2)}','Conta B','${id(103)}');
  insert into business_profiles(account_id, trade_name) values ('${id(1)}','Lava A');
  insert into account_memberships values ('${id(1)}','${id(101)}','owner',true,now()),('${id(2)}','${id(103)}','owner',true,now());
  insert into stores(id, account_id, name, slug) values ('${id(11)}','${id(1)}','Loja A1','a1'),('${id(21)}','${id(2)}','Loja B1','b1');
  insert into store_memberships values ('${id(11)}','${id(102)}','operator',true,now());
  insert into customers(store_id, name) values ('${id(11)}','Cliente A'),('${id(21)}','Cliente B');
  insert into partners(account_id, store_id, name) values ('${id(1)}','${id(11)}','Parceiro A');`);

const migration = await ler("nexwash_assinaturas.sql");
await sql(migration);
await sql(migration); // reaplicação

const asUser = (n) => sql(`reset role; select set_config('request.jwt.claim.sub','${id(n)}',false); set role authenticated;`);
const asAdmin = () => sql(`reset role; select set_config('request.jwt.claim.sub','',false);`);
const hoje = (await rows(`select (now() at time zone 'America/Sao_Paulo')::date::text as d`))[0].d;
const somarDias = (data, dias) => new Date(Date.parse(`${data}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);

// Sem assinatura: tudo como antes.
await asUser(101);
assert.equal(await count("customers"), 1);
assert.equal(await count("partners"), 1);
await asUser(102);
assert.equal(await count("customers"), 1, "Operador de loja vê a loja");

// Só a Lotus abre o painel.
await assert.rejects(() => rows("select * from admin_listar_assinaturas()"), /restrito/);
await asAdmin();
await sql(`insert into platform_admins(user_id) values ('${id(900)}')`);
await asUser(900);
const lista = await rows("select * from admin_listar_assinaturas()");
assert.equal(lista.length, 2);
const contaA = lista.find((linha) => linha.account_id === id(1));
assert.equal(contaA.nome, "Lava A");
assert.equal(contaA.email, "dono@a.com");
assert.equal(Number(contaA.usuarios_ativos), 2);
assert.equal(Number(contaA.lojas), 1);

// Dia 31 respeita fevereiro e volta para 31.
await sql(`select admin_salvar_assinatura('${id(1)}', 99.90, '2027-01-31', 5, true, 5, null)`);
assert.equal((await rows(`select admin_registrar_pagamento('${id(1)}', 99.90, '2027-01-30') as d`))[0].d.toISOString().slice(0, 10), "2027-02-28");
assert.equal((await rows(`select admin_registrar_pagamento('${id(1)}', 99.90, '2027-02-27') as d`))[0].d.toISOString().slice(0, 10), "2027-03-31");
assert.equal(regras.proximoVencimentoApos("2027-01-31", 31), "2027-02-28");
assert.equal(regras.proximoVencimentoApos("2027-02-28", 31), "2027-03-31");
assert.equal((await rows(`select admin_desfazer_ultimo_pagamento('${id(1)}') as d`))[0].d.toISOString().slice(0, 10), "2027-02-28");
assert.equal((await rows(`select count(*)::int as n from admin_listar_pagamentos('${id(1)}')`))[0].n, 1);

// Atraso dentro da tolerância: aviso, sem bloqueio.
await sql(`select admin_salvar_assinatura('${id(1)}', 99.90, '${somarDias(hoje, -5)}', 5, true, 5, null)`);
await asUser(101);
assert.equal(await count("customers"), 1, "Dentro da tolerância o acesso continua");
assert.equal(regras.calcularBloqueio({ ativa: true, proximo_vencimento: somarDias(hoje, -5), dias_tolerancia: 5 }, hoje).bloqueada, false);

// Passou da tolerância: bloqueio no banco, inclusive para o operador da loja.
await asUser(900);
await sql(`select admin_salvar_assinatura('${id(1)}', 99.90, '${somarDias(hoje, -6)}', 5, true, 5, null)`);
assert.equal(regras.calcularBloqueio({ ativa: true, proximo_vencimento: somarDias(hoje, -6), dias_tolerancia: 5 }, hoje).bloqueada, true);
for (const usuario of [101, 102]) {
  await asUser(usuario);
  assert.equal(await count("customers"), 0, "Conta bloqueada não lê dados operacionais");
  assert.equal(await count("stores"), 1, "A lista de lojas continua para a tela de pagamento");
  assert.equal(await count("assinaturas"), 1, "Assinatura legível para pagar");
  await assert.rejects(() => sql(`insert into customers(store_id, name) values ('${id(11)}','Novo')`), /row-level security/);
}
await asUser(101);
assert.equal(await count("partners"), 0);
assert.equal(await count("accounts"), 1, "Dados da conta seguem legíveis");
await assert.rejects(() => rows("select motivo_nao_pagante from assinaturas"), /permission/);
await assert.rejects(() => sql(`update assinaturas set proximo_vencimento = '2099-01-01'`), /permission/);
await asUser(103);
assert.equal(await count("customers"), 1, "Outra conta não é afetada");
assert.equal(await count("assinaturas"), 0, "Outra conta não vê a assinatura alheia");

// Mercado Pago: duas mensalidades num pagamento só, processado uma única vez.
await asAdmin();
await sql(`set role service_role`);
assert.equal((await rows(`select registrar_pagamento_mercadopago('${id(1)}', 'mp-1', 199.80, 2, '${hoje}', 'pix') as ok`))[0].ok, true);
assert.equal((await rows(`select registrar_pagamento_mercadopago('${id(1)}', 'mp-1', 199.80, 2, '${hoje}', 'pix') as ok`))[0].ok, false);
await asAdmin();
assert.equal(Number((await rows(`select count(*) as n from faturas_assinatura where account_id = '${id(1)}' and mp_payment_id = 'mp-1'`))[0].n), 2);
await asUser(102);
assert.equal(await count("customers"), 1, "Pagamento confirmado devolve o acesso na hora");

// Não pagante nunca bloqueia.
await asUser(900);
await sql(`select admin_salvar_assinatura('${id(1)}', 0, '${somarDias(hoje, -60)}', 5, false, 5, 'Parceria 100% OFF')`);
await asUser(101);
assert.equal(await count("customers"), 1);

// A trava recusa função alterada fora do repositório.
await asAdmin();
await sql(`create or replace function public.can_manage_finance(target_store uuid) returns boolean language sql stable security definer set search_path = public as $$ select true $$;`);
await assert.rejects(() => sql(migration), /Nada foi alterado.*can_manage_finance/);
await sql("rollback");

// Regras do cliente.
assert.equal(regras.calcularSituacao({ ativa: true, proximo_vencimento: "2026-11-25", dias_aviso: 5 }, "2026-11-23"), "vence_em_breve");
assert.equal(regras.calcularSituacao({ ativa: true, proximo_vencimento: "2026-12-25", dias_aviso: 5 }, "2026-11-23"), "em_dia");
assert.equal(regras.calcularSituacao({ ativa: true, proximo_vencimento: "2026-11-20", dias_aviso: 5 }, "2026-11-23"), "atrasada");
assert.equal(regras.parcelasEmAberto({ ativa: true, proximo_vencimento: "2026-09-25", dia_vencimento: 25, dias_aviso: 5 }, "2026-11-25").length, 3);
assert.equal(regras.proximoVencimentoNoDia(25, "2026-11-23"), "2026-11-25");
assert.equal(regras.proximoVencimentoNoDia(25, "2026-11-26"), "2026-12-25");
assert.equal(regras.proximoVencimentoNoDia(31, "2027-02-01"), "2027-02-28");

await db.close();
console.log("OK: painel só da Lotus, dia contratado preservado, aviso na tolerância, bloqueio no banco (dono e operador), outra conta isolada, Mercado Pago idempotente, desbloqueio imediato, não pagante e trava contra função divergente.");
