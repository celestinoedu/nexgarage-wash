// Regras da mensalidade: o mesmo arquivo usado pelo legado (js/assinatura.mjs),
// para as duas versões avisarem e bloquearem exatamente igual.
export * from "../../js/assinatura.mjs";
import type { DadosAssinatura } from "../../js/assinatura.mjs";
import { supabase } from "./supabase";

/** Mensalidade da conta, como o cliente a enxerga (sem a anotação interna da Lotus). */
export interface MinhaAssinatura extends DadosAssinatura {
  account_id: string;
  valor_mensal: number;
  proximo_vencimento: string;
  dia_vencimento: number;
  dias_aviso: number;
  dias_tolerancia: number;
  ativa: boolean;
  mp_preapproval_status: string | null;
}

export const COLUNAS_ASSINATURA =
  "account_id, valor_mensal, proximo_vencimento, dia_vencimento, dias_aviso, dias_tolerancia, ativa, mp_preapproval_status";

export type AcaoMercadoPago = "pagar" | "ativar_debito" | "cancelar_debito";

/**
 * Chama a Edge Function `mercadopago-pagamento`. "pagar" e "ativar_debito"
 * devolvem a URL do Mercado Pago; a baixa só acontece quando o webhook confirma.
 */
export async function chamarMercadoPago(acao: AcaoMercadoPago, accountId: string) {
  if (!supabase) throw new Error("Pagamento indisponível no modo de prévia.");
  const { data, error } = await supabase.functions.invoke<{ url?: string; ok?: boolean }>("mercadopago-pagamento", {
    body: { acao, account_id: accountId, versao: "nova" },
  });
  if (error) {
    // A função responde { error } em português para erros esperados.
    const detalhe = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(detalhe?.error ?? "Não foi possível abrir o Mercado Pago agora. Tente novamente.");
  }
  return data;
}
