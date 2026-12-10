"use client";

import { FormEvent, useState } from "react";
import { Building2, LoaderCircle, Plus, X } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PAYMENT_REMINDERS_UPDATED } from "@/components/PaymentReminderBanner";
import { useAccountRows } from "@/hooks/useStoreRows";
import { supabase } from "@/lib/supabase";
import { brl } from "@/lib/utils";
import { businessDate, readReminderDates, reminderFields } from "../../../js/partner-reminders.mjs";

type Partner = {
  id: string;
  account_id: string;
  name: string;
  phone: string | null;
  service_orders: { id: string; total: number; payment_status: string; created_at: string }[];
};

type PartnerReminder = {
  id: string;
  account_id: string;
  name: string;
  source: "parceiros" | "partners";
  payment_reminder_dates: string[];
};

const displayDate = (date: string) => date.split("-").reverse().join("/");

export default function PartnersPage() {
  const { rows, loading, error, refresh, accountId } = useAccountRows<Partner>("partners", {
    select: "id,account_id,name,phone,service_orders(id,total,payment_status,created_at)",
    orderBy: "name", ascending: true,
  });
  const reminders = useAccountRows<PartnerReminder>("payment_reminder_partners", {
    select: "id,account_id,name,source,payment_reminder_dates", orderBy: "name", ascending: true,
  });
  const [form, setForm] = useState<{ accountId: string; partner?: PartnerReminder } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const visibleForm = form?.accountId === accountId ? form : null;
  const editing = visibleForm?.partner;
  const visibleReminders = reminders.rows.filter((row) => row.account_id === accountId);
  const remindersById = new Map(visibleReminders.map((row) => [row.id, row]));
  const partners = rows.filter((row) => row.account_id === accountId);
  const partnerIds = new Set(partners.map((row) => row.id));
  const legacyOnly = visibleReminders.filter((row) => !partnerIds.has(row.id));
  const currentMonth = businessDate().slice(0, 7);
  function openForm(next: "new" | PartnerReminder | null) {
    setFormError(null);
    setForm(next && accountId ? { accountId, partner: next === "new" ? undefined : next } : null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !accountId || !visibleForm || saving) return;
    const fields = new FormData(event.currentTarget);
    setFormError(null);
    setSaving(true);
    try {
      const payment_reminder_dates = readReminderDates(fields);
      const result = editing
        ? await supabase.from(editing.source).update({ payment_reminder_dates })
            .eq("id", editing.id).eq("account_id", editing.account_id).select("id").single()
        : await supabase.from("partners").insert({
            account_id: accountId,
            name: String(fields.get("name") || "").trim(),
            contact_name: String(fields.get("contact") || "").trim() || null,
            phone: String(fields.get("phone") || "").trim() || null,
            document: String(fields.get("document") || "").trim() || null,
            payment_reminder_dates,
          });
      if (result.error) throw new Error(result.error.message);
      openForm(null);
      refresh();
      reminders.refresh();
      window.dispatchEvent(new Event(PAYMENT_REMINDERS_UPDATED));
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Não foi possível salvar os lembretes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell title="Parceiros" action={
      <button onClick={() => openForm("new")} className="hidden min-h-11 items-center gap-2 rounded-xl bg-wash-700 px-4 text-sm font-bold text-white sm:flex">
        <Plus size={17} /> Novo parceiro
      </button>
    }>
      <button onClick={() => openForm("new")} className="mb-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-wash-700 text-sm font-bold text-white sm:hidden">
        <Plus size={17} /> Novo parceiro
      </button>
      {visibleForm ? (
        <form onSubmit={submit} className="mb-4 rounded-2xl border border-wash-200 bg-white p-4 shadow-soft" key={editing?.id ?? "new"}>
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-extrabold">{editing ? `Lembretes de ${editing.name}` : "Novo parceiro"}</h2>
            <button type="button" aria-label="Fechar formulário" disabled={saving} onClick={() => openForm(null)}><X size={18} /></button>
          </div>
          {!editing ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <input required name="name" aria-label="Empresa" className="field" placeholder="Empresa" />
              <input name="contact" aria-label="Contato" className="field" placeholder="Contato" />
              <input name="phone" aria-label="Telefone" className="field" placeholder="Telefone" />
              <input name="document" aria-label="CNPJ ou CPF" className="field" placeholder="CNPJ/CPF" />
            </div>
          ) : null}
          <fieldset className="mt-4 min-w-0 rounded-xl border border-line p-3" disabled={saving}>
            <legend className="px-1 text-sm font-bold">Lembretes de pagamento (até 3)</legend>
            <p className="mb-3 text-sm text-slate-500">O aviso aparece no NexWash na data cadastrada.</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {reminderFields.map((name, index) => (
                <label key={name} className="grid min-w-0 gap-1 text-sm font-semibold">
                  Data {index + 1}
                  <input type="date" name={name} className="field min-w-0 w-full" defaultValue={editing?.payment_reminder_dates[index] ?? ""} />
                </label>
              ))}
            </div>
          </fieldset>
          {formError ? <p role="alert" className="mt-3 text-sm font-semibold text-rose-700">{formError}</p> : null}
          <button disabled={saving} className="mt-4 flex min-h-11 items-center justify-center rounded-xl bg-wash-700 px-5 text-sm font-extrabold text-white">
            {saving ? "Salvando…" : editing ? "Salvar lembretes" : "Salvar parceiro"}
          </button>
        </form>
      ) : null}

      {reminders.error ? <p role="alert" className="mb-4 text-sm text-rose-700">Não foi possível carregar os lembretes.</p> : null}
      {loading ? <div className="grid min-h-48 place-items-center text-wash-700"><LoaderCircle className="animate-spin" /></div>
        : error ? <p className="rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-700">{error}</p>
        : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {partners.map((partner) => {
            const thisMonth = partner.service_orders.filter((item) => businessDate(new Date(item.created_at)).startsWith(currentMonth));
            const pending = partner.service_orders.filter((item) => item.payment_status !== "paid").reduce((sum, item) => sum + Number(item.total), 0);
            return <PartnerCard key={partner.id} name={partner.name} reminder={remindersById.get(partner.id)} onEdit={openForm}>
              <p className="mt-1 text-sm text-slate-500">{thisMonth.length} atendimentos neste mês</p>
              <div className="mt-4 rounded-xl bg-slate-50 p-3">
                <p className="text-xs font-bold text-slate-500">Saldo pendente</p>
                <strong className="text-lg">{brl(pending)}</strong>
              </div>
              {partner.phone ? <p className="mt-4 text-sm text-slate-500">{partner.phone}</p> : null}
            </PartnerCard>;
          })}
          {legacyOnly.map((partner) => <PartnerCard key={partner.id} name={partner.name} reminder={partner} onEdit={openForm} />)}
        </div>}
    </AppShell>
  );
}

function PartnerCard({ name, reminder, onEdit, children }: {
  name: string;
  reminder?: PartnerReminder;
  onEdit: (partner: PartnerReminder) => void;
  children?: React.ReactNode;
}) {
  return (
    <article className="rounded-2xl border border-line bg-white p-5 shadow-soft">
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-wash-50 text-wash-700"><Building2 size={21} /></span>
      <h2 className="mt-4 font-extrabold">{name}</h2>
      {children}
      {reminder ? (
        <div className="mt-3">
          {reminder.payment_reminder_dates.length ? (
            <p className="text-sm text-slate-600">Lembretes: {reminder.payment_reminder_dates.map(displayDate).join(", ")}</p>
          ) : null}
          <button type="button" onClick={() => onEdit(reminder)} className="min-h-11 text-left text-sm font-bold text-wash-800">Editar lembretes</button>
        </div>
      ) : null}
    </article>
  );
}
