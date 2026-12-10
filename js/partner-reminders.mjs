import { allPages } from "./pagination.mjs";

const dateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });

export function businessDate(now = new Date()) {
  const parts = Object.fromEntries(dateFormatter.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const reminderFields = ["reminder_1", "reminder_2", "reminder_3"];

export function readReminderDates(form) {
  const dates = reminderFields.map((name) => String(form.get(name) || "")).filter(Boolean);
  if (new Set(dates).size !== dates.length) throw new Error("Informe uma data diferente para cada lembrete.");
  return dates.sort();
}

export async function duePartnerReminders(client, stores, date) {
  if (!stores.length) return [];
  const accounts = [...new Set(stores.map((store) => store.account_id))];
  const storeIds = stores.map((store) => store.id);
  return allPages(() => client.from("payment_reminder_partners")
    .select("id,name")
    .in("account_id", accounts)
    .or(`shared.eq.true,store_id.in.(${storeIds.join(",")})`)
    .eq("active", true)
    .contains("payment_reminder_dates", [date])
    .order("name")
    .order("id"));
}
