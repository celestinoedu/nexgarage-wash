"use client";

import { useEffect, useState } from "react";
import { businessDate, duePartnerReminders } from "../../js/partner-reminders.mjs";
import { useAuth } from "@/components/AuthProvider";
import { useStore } from "@/components/StoreProvider";
import { supabase } from "@/lib/supabase";

export const PAYMENT_REMINDERS_UPDATED = "nexwash:payment-reminders-updated";

export function PaymentReminderBanner() {
  const { user } = useAuth();
  const { scopeStoreIds, stores } = useStore();
  const scope = [user?.id, ...scopeStoreIds].join(",");
  const [result, setResult] = useState<{ scope: string; names: string[]; failed: boolean }>();

  useEffect(() => {
    const client = supabase;
    if (!client || !user?.id || !scopeStoreIds.length) return;
    const selectedStores = stores.filter(({ id }) => scopeStoreIds.includes(id));
    let active = true;
    let revision = 0;

    async function refresh() {
      if (!client) return;
      const request = ++revision;
      try {
        const partners = await duePartnerReminders(client, selectedStores, businessDate());
        if (active && request === revision) {
          setResult({ scope, names: partners.map(({ name }) => name), failed: false });
        }
      } catch {
        if (active && request === revision) setResult({ scope, names: [], failed: true });
      }
    }

    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(PAYMENT_REMINDERS_UPDATED, refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(PAYMENT_REMINDERS_UPDATED, refresh);
    };
  }, [scope, scopeStoreIds, stores, user?.id]);

  const visible = result?.scope === scope && (result.failed || result.names.length > 0) ? result : null;
  return <div role="status" aria-live="polite">
    {visible ? <div className="mb-4 break-words rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      {visible.failed ? "Não foi possível carregar os lembretes de pagamento." : <>
        <p className="font-bold">Lembretes de pagamento para hoje</p>
        <p className="mt-1">{visible.names.join(", ")}</p>
      </>}
    </div> : null}
  </div>;
}
