"use client";

import { Lock } from "lucide-react";
import { diasAte, formatarData } from "@/lib/assinatura";
import { useAssinatura } from "../AssinaturaProvider";
import { PagarMensalidadeCard } from "./PagarMensalidadeCard";

/**
 * Exibida no lugar de qualquer página quando a conta está bloqueada por atraso
 * (regra `public.account_blocked`). O banco já recusa os dados operacionais;
 * esta tela explica o motivo e leva ao pagamento.
 */
export function AcessoSuspenso() {
  const { assinatura, podeGerenciarDebito } = useAssinatura();
  if (!assinatura) return null;
  const atraso = -diasAte(assinatura.proximo_vencimento);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      <section className="flex flex-col items-center gap-3 rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-soft">
        <span className="grid h-12 w-12 place-items-center rounded-xl bg-rose-50 text-rose-600"><Lock size={22} /></span>
        <div>
          <h2 className="text-xl font-extrabold text-ink">Acesso suspenso por falta de pagamento</h2>
          <p className="mx-auto mt-1 max-w-xl text-sm text-slate-500">
            A mensalidade do NexWash venceu em {formatarData(assinatura.proximo_vencimento)} ({atraso} dias de atraso). Seus dados estão guardados
            em segurança. Assim que o pagamento for confirmado, o acesso volta na hora — com Pix ou cartão, em poucos segundos.
          </p>
        </div>
      </section>
      <PagarMensalidadeCard podeGerenciarDebito={podeGerenciarDebito} />
    </div>
  );
}
