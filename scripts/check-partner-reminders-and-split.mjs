import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { businessDate, duePartnerReminders, readReminderDates } from "../js/partner-reminders.mjs";
import { calcRateio, splitEntrada, withEffectiveEntrySplit } from "../js/rateio.mjs";

const cutoff = "2026-12-01";
const prior = "2026-11-30";
assert.equal(businessDate(new Date("2026-12-01T02:59:59Z")), prior);
assert.equal(businessDate(new Date("2026-12-01T03:00:00Z")), cutoff);

const form = new FormData();
form.set("reminder_3", prior);
form.set("reminder_1", cutoff);
assert.deepEqual(readReminderDates(form), [prior, cutoff]);
form.set("reminder_2", prior);
assert.throws(() => readReminderDates(form), /data diferente/);
assert.deepEqual(readReminderDates(new FormData()), []);

const dates = [];
const supabase = {
  from: () => ({
    select() { return this; },
    in(column, values) { assert.equal(column, "account_id"); assert.deepEqual(values, ["account"]); return this; },
    or(expression) { assert.equal(expression, "shared.eq.true,store_id.in.(store)"); return this; },
    eq(column, value) { assert.equal(column, "active"); assert.equal(value, true); return this; },
    contains(column, value) { assert.equal(column, "payment_reminder_dates"); dates.push(...value); return this; },
    order() { return this; },
    range: () => ({ data: [{ id: 1, name: "Parceiro de teste" }], error: null }),
  }),
};
assert.deepEqual(await duePartnerReminders(supabase, [], cutoff), []);
assert.deepEqual(await duePartnerReminders(supabase, [{ id: "store", account_id: "account" }], cutoff), [
  { id: 1, name: "Parceiro de teste" },
]);
assert.deepEqual(dates, [cutoff]);

const entry = { store_id: 10, valor: 100, base_antiga: true, data: "2026-12-08" };
const old = withEffectiveEntrySplit(entry, { store_id: 10, data: prior });
const current = withEffectiveEntrySplit(entry, { store_id: 10, data: cutoff });
assert.equal(old.base_antiga, true, "Recebimento em dezembro de atendimento anterior");
assert.equal(current.base_antiga, false, "Atendimento da base antiga já feito em dezembro");
assert.equal(withEffectiveEntrySplit(entry, undefined), entry, "Entrada avulsa mantém sua regra");
assert.equal(withEffectiveEntrySplit(entry, { store_id: 20, data: cutoff }), entry);
assert.deepEqual(splitEntrada(old, 0.1), { recebido: 100, empresa: 10, rennan: 36, yuri: 54 });
assert.deepEqual(splitEntrada(current, 0.1), { recebido: 100, empresa: 10, rennan: 45, yuri: 45 });
const total = calcRateio([old, current], 0, 0.1);
assert.deepEqual([total.rennan, total.yuri], [81, 99]);

const db = new PGlite();
try {
  await db.exec(`
    create role authenticated;
    create role anon;
    create table parceiros(id integer primary key, account_id integer, store_id integer, nome text, show_all_stores boolean, ativo boolean);
    create table partners(id integer primary key, account_id integer, store_id integer, name text, active boolean);
    create table atendimentos(id integer primary key, store_id integer, data date);
    create table financeiro(store_id integer, atendimento_id integer, data date, tipo text, valor numeric(10,2), base_antiga boolean not null);
    create view public.v_rateio_socios with (security_invoker = true) as
      select store_id, date_trunc('month', data)::date as mes,
        sum(valor) as entradas_base_antiga, sum(valor) as entradas_comuns, sum(valor) as entradas_total,
        round(sum(valor),2) as rennan, round(sum(valor),2) as yuri
      from financeiro group by store_id, mes;
    insert into parceiros values (1, 100, 10, 'Parceiro A', true, true), (4, 200, 20, 'Externo', true, true);
    insert into partners values (1, 100, 10, 'Espelho do parceiro A', true), (2, 100, null, 'Parceiro novo', true), (3, 100, null, 'Inativo', false);
    insert into atendimentos values (1, 10, '${prior}'), (2, 10, '${cutoff}'), (3, 20, '${cutoff}');
    insert into financeiro values
      (10, 1, '${prior}', 'ENTRADA', 100, true), (10, 1, '2026-12-08', 'ENTRADA', 100, true),
      (10, 2, '2026-12-08', 'ENTRADA', 100, true), (20, 3, '2026-12-08', 'ENTRADA', 100, true);
    grant select, update on parceiros, partners to authenticated;
    grant select on atendimentos, financeiro, v_rateio_socios to authenticated;
    alter table parceiros enable row level security;
    alter table partners enable row level security;
    alter table atendimentos enable row level security;
    alter table financeiro enable row level security;
    create policy account_legacy on parceiros for all to authenticated using (account_id = 100);
    create policy account_modern on partners for all to authenticated using (account_id = 100);
    create policy store_service on atendimentos for select to authenticated using (store_id = 10);
    create policy store_finance on financeiro for select to authenticated using (store_id = 10);
  `);
  const migration = await readFile(new URL("../supabase/migrations/20261210104027_partner_payment_reminders_equal_profit_split.sql", import.meta.url), "utf8");
  await db.exec(migration);
  await db.exec("set role authenticated;");
  const view = (await db.query("select id, source, active, payment_reminder_dates from payment_reminder_partners order by id")).rows;
  assert.deepEqual(view.map(({ id, source, active }) => ({ id, source, active })), [
    { id: 1, source: "parceiros", active: true }, { id: 2, source: "partners", active: true },
    { id: 3, source: "partners", active: false },
  ]);
  assert.deepEqual(view[0].payment_reminder_dates, []);
  await db.exec("update parceiros set payment_reminder_dates = '{2026-12-08,2026-12-15,2026-12-22}' where id = 1;");
  await db.exec("update partners set payment_reminder_dates = '{2026-12-08}' where id = 2;");
  for (const invalid of ["{2026-12-08,2026-12-08}", "{NULL}", "{infinity}", "{2026-12-08,2026-12-15,2026-12-22,2026-12-29}"]) {
    await assert.rejects(
      db.query("update partners set payment_reminder_dates = $1::date[] where id = 2", [invalid]),
      /partner_reminder_dates_valid/,
    );
  }
  const calculate = () => db.query("select rennan::float, yuri::float from v_rateio_socios order by mes");
  assert.deepEqual((await calculate()).rows, [{ rennan: 40, yuri: 60 }, { rennan: 90, yuri: 110 }]);
  await db.exec("reset role;");
  await db.exec(migration);
  await db.exec("set role authenticated;");
  assert.deepEqual((await db.query("select id from payment_reminder_partners where payment_reminder_dates @> array['2026-12-08'::date] order by id")).rows, [{ id: 1 }, { id: 2 }]);
  await db.exec("update parceiros set payment_reminder_dates = '{}' where id = 1;");
  assert.equal((await db.query("select cardinality(payment_reminder_dates) as total from payment_reminder_partners where id = 1")).rows[0].total, 0);
  await db.exec("reset role; set role anon;");
  await assert.rejects(db.query("select * from payment_reminder_partners"), /permission denied/);
} finally {
  await db.close();
}
console.log("OK: lembretes, isolamento, relógio de São Paulo e virada do rateio.");
