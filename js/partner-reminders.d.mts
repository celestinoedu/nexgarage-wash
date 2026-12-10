import type { SupabaseClient } from "@supabase/supabase-js";

export function businessDate(now?: Date): string;
export const reminderFields: readonly string[];
export function readReminderDates(form: FormData): string[];
export function duePartnerReminders(
  client: SupabaseClient,
  stores: readonly { id: string; account_id: string }[],
  date: string,
): Promise<{ id: string; name: string }[]>;
