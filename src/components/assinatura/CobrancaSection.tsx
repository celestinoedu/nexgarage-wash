"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, FileText, LoaderCircle } from "lucide-react";
import {
  STATUS_FATURA,
  descreverOrigem,
  formatarCompetencia,
  formatarData,
  formatarMoeda,
  linhasHistorico,
  type Fatura,
  type LinhaHistorico,
} from "@/lib/assinatura";
import { supabase } from "@/lib/supabase";
import { useAssinatura } from "../AssinaturaProvider";
import { PagarMensalidadeCard } from "./PagarMensalidadeCard";

const TOM_BADGE = {
  success: "bg-emerald-50 text-emerald-700",
  warning: "bg-amber-50 text-amber-800",
  danger: "bg-rose-50 text-rose-700",
  neutral: "bg-slate-100 text-slate-600",
};

/** Configurações → Plano e cobrança: pagamento da mensalidade e histórico. */
export function CobrancaSection({ storesCount, usersCount }: { storesCount: number; usersCount: number }) {
  const { accountId, assinatura, carregando, podeGerenciarDebito, recarregar } = useAssinatura();
  const [faturas, setFaturas] = useState<Fatura[] | null>(null);
  const [erro, setErro] = useState(false);
  const [retorno, setRetorno] = useState<string | null>(null);

  const carregarFaturas = useCallback(async () => {
    if (!supabase || !accountId) return;
    const { data, error } = await supabase
      .from("faturas_assinatura")
      .select("id, competencia, valor, status, data_vencimento, data_pagamento, origem, forma_pagamento, nota_fiscal_numero, nota_fiscal_url")
      .eq("account_id", accountId)
      .order("competencia", { ascending: false });
    setErro(Boolean(error));
    setFaturas(error ? [] : (data ?? []).map((fatura) => ({ ...fatura, valor: Number(fatura.valor) }) as Fatura));
  }, [accountId]);

  // Recarrega o histórico sempre que a mensalidade muda (baixa confirmada).
  const marcaAssinatura = assinatura ? `${assinatura.proximo_vencimento}|${assinatura.mp_preapproval_status}` : "";
  useEffect(() => {
    const timer = window.setTimeout(() => void carregarFaturas(), 0);
    return () => window.clearTimeout(timer);
  }, [carregarFaturas, marcaAssinatura]);

  // Voltando do Mercado Pago (back_url ?pagamento=... ou ?debito=...).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const valor = params.get("pagamento") ?? params.get("debito");
    if (!valor) return;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.hash}`);
    const timer = window.setTimeout(() => {
      setRetorno(valor);
      void recarregar();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [recarregar]);

  const pagante = Boolean(assinatura?.ativa);
  const linhas: LinhaHistorico[] = assinatura && pagante ? linhasHistorico(assinatura, faturas) : [];

  return (
    <div className="space-y-5">
      {retorno ? (
        <p className={`rounded-xl px-4 py-3 text-sm font-semibold ${retorno === "falhou" ? "bg-rose-50 text-rose-800" : "bg-wash-50 text-wash-900"}`}>
          {retorno === "falhou"
            ? "O pagamento não foi concluído. Tente novamente."
            : retorno === "pendente"
              ? "Pagamento em processamento. A confirmação aparece aqui sozinha."
              : "Recebemos o retorno do Mercado Pago. A confirmação aparece aqui em instantes."}
        </p>
      ) : null}

      {pagante ? <PagarMensalidadeCard podeGerenciarDebito={podeGerenciarDebito} /> : null}

      <section className="rounded-2xl border border-line bg-white shadow-soft">
        <div className="border-b border-line p-5">
          <h2 className="text-lg font-extrabold">Plano e cobrança</h2>
          <p className="text-sm text-slate-500">Resumo da conta e histórico das mensalidades do NexWash.</p>
        </div>
        <div className="grid gap-4 p-5 sm:grid-cols-3">
          <Metric
            label="Assinatura"
            value={carregando ? "Carregando…" : !assinatura ? "Conta ativa" : pagante ? `${formatarMoeda(assinatura.valor_mensal)}/mês` : "Assinatura sem custo"}
          />
          <Metric label="Lojas" value={String(storesCount)} />
          <Metric label="Usuários" value={String(usersCount)} />
        </div>
      </section>

      {pagante ? (
        <section className="rounded-2xl border border-line bg-white shadow-soft">
          <div className="border-b border-line p-5">
            <h2 className="text-lg font-extrabold">Pagamentos</h2>
            <p className="text-sm text-slate-500">Mensalidades pagas e em aberto.</p>
          </div>
          {faturas === null ? (
            <div className="flex justify-center py-10"><LoaderCircle className="animate-spin text-wash-700" /></div>
          ) : erro ? (
            <p className="px-5 py-10 text-center text-sm text-slate-500">Não foi possível carregar os pagamentos agora.</p>
          ) : !linhas.length ? (
            <div className="flex flex-col items-center px-5 py-10 text-center">
              <FileText className="text-slate-300" size={30} />
              <p className="mt-2 text-sm font-bold text-slate-700">Nenhum pagamento registrado ainda</p>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {linhas.map((linha) => {
                const status = STATUS_FATURA[linha.status] ?? STATUS_FATURA.pendente;
                return (
                  <li key={linha.id} className={`flex items-center justify-between gap-3 px-5 py-4 ${linha.emAberto ? "bg-amber-50/40" : ""}`}>
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800 first-letter:uppercase">{formatarCompetencia(linha.competencia)}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {formatarMoeda(linha.valor)} · vence {formatarData(linha.data_vencimento)}
                        {!linha.emAberto && linha.data_pagamento ? ` · pago em ${formatarData(linha.data_pagamento)} (${descreverOrigem(linha)})` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${TOM_BADGE[status.tom]}`}>{status.label}</span>
                      {linha.nota_fiscal_url ? (
                        <a href={linha.nota_fiscal_url} target="_blank" rel="noreferrer" className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-bold text-wash-700 hover:bg-wash-50">
                          <Download size={14} />NF
                        </a>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <article className="rounded-xl bg-slate-50 p-4">
      <p className="text-xs font-bold text-slate-500">{label}</p>
      <strong className="mt-1 block text-xl">{value}</strong>
    </article>
  );
}
