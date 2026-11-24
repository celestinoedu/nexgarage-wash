"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CreditCard, ExternalLink, LoaderCircle, RefreshCw, ShieldCheck } from "lucide-react";
import {
  LOTUS_EMAIL_SUPORTE,
  chamarMercadoPago,
  descreverPrazo,
  diasAte,
  formatarData,
  formatarMoeda,
  hojeLocal,
  parcelasEmAberto,
  type AcaoMercadoPago,
} from "@/lib/assinatura";
import { useAssinatura } from "../AssinaturaProvider";

/** Âncora do card de pagamento (botões "Pagar agora" levam até ele). */
export const ID_PAGAR_MENSALIDADE = "pagar-mensalidade";

/** Valor em aberto, pagamento pelo Mercado Pago e débito automático. */
export function PagarMensalidadeCard({ podeGerenciarDebito }: { podeGerenciarDebito: boolean }) {
  const { accountId, assinatura, recarregar } = useAssinatura();
  const [executando, setExecutando] = useState<AcaoMercadoPago | null>(null);
  const [confirmandoCancelamento, setConfirmandoCancelamento] = useState(false);
  const [mensagem, setMensagem] = useState<{ tom: "ok" | "erro"; texto: string } | null>(null);
  // Mercado Pago aberto em outra aba: guarda o estado de antes para perceber a confirmação.
  const [aguardando, setAguardando] = useState<{ vencimento: string; debito: string | null } | null>(null);

  useEffect(() => {
    if (!aguardando || !assinatura) return;
    const pagou = assinatura.proximo_vencimento !== aguardando.vencimento;
    const ativouDebito = assinatura.mp_preapproval_status === "authorized" && aguardando.debito !== "authorized";
    if (pagou || ativouDebito) {
      const timer = window.setTimeout(() => {
        setMensagem({ tom: "ok", texto: pagou ? "Pagamento confirmado! Pode fechar a aba do Mercado Pago." : "Débito automático ativado! Pode fechar a aba do Mercado Pago." });
        setAguardando(null);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    const atualizar = window.setInterval(() => void recarregar(), 5_000);
    const desistir = window.setTimeout(() => setAguardando(null), 15 * 60_000);
    return () => { window.clearInterval(atualizar); window.clearTimeout(desistir); };
  }, [aguardando, assinatura, recarregar]);

  if (!assinatura || !accountId) return null;
  const hoje = hojeLocal();
  const parcelas = parcelasEmAberto(assinatura, hoje);
  if (!parcelas.length) return null;

  const vencidas = parcelas.filter((parcela) => parcela.atrasada);
  const total = parcelas.length * assinatura.valor_mensal;
  const primeira = parcelas[0];
  const debito = assinatura.mp_preapproval_status;
  const debitoAtivo = debito === "authorized";
  // Com débito automático em dia, pagar manualmente cobraria duas vezes.
  const mostrarPagar = !debitoAtivo || vencidas.length > 0;

  async function executar(acao: AcaoMercadoPago) {
    if (!assinatura || !accountId) return;
    setMensagem(null);
    // A aba é aberta já no clique, antes da chamada à função, para o navegador não bloquear como pop-up.
    const aba = acao === "cancelar_debito" ? null : window.open("", "_blank");
    setExecutando(acao);
    try {
      const resposta = await chamarMercadoPago(acao, accountId);
      if (resposta?.url) {
        if (aba) {
          aba.opener = null;
          aba.location.href = resposta.url;
          setAguardando({ vencimento: assinatura.proximo_vencimento, debito: assinatura.mp_preapproval_status });
        } else {
          window.location.assign(resposta.url);
        }
      }
      if (acao === "cancelar_debito") {
        setConfirmandoCancelamento(false);
        await recarregar();
        setMensagem({ tom: "ok", texto: "Débito automático cancelado." });
      }
    } catch (error) {
      aba?.close();
      setMensagem({ tom: "erro", texto: error instanceof Error ? error.message : "Não foi possível concluir agora." });
    } finally {
      setExecutando(null);
    }
  }

  const tom = vencidas.length
    ? "bg-rose-50 text-rose-700"
    : debitoAtivo
      ? "bg-emerald-50 text-emerald-700"
      : "bg-amber-50 text-amber-800";

  return (
    <section id={ID_PAGAR_MENSALIDADE} className="scroll-mt-24 rounded-2xl border border-line bg-white shadow-soft">
      <div className="flex items-center gap-3 border-b border-line p-5">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-wash-50 text-wash-700"><ShieldCheck size={19} /></span>
        <div>
          <h2 className="text-lg font-extrabold">Mensalidade NexWash</h2>
          <p className="text-sm text-slate-500">Pagamento seguro pelo Mercado Pago.</p>
        </div>
      </div>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        {mensagem ? (
          <p className={`rounded-xl px-4 py-3 text-sm font-semibold md:col-span-2 ${mensagem.tom === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>{mensagem.texto}</p>
        ) : null}
        <div className={`flex flex-col justify-center rounded-2xl p-5 ${tom}`}>
          <p className="text-[11px] font-bold uppercase tracking-[0.12em]">
            {vencidas.length ? "Valor em aberto" : debitoAtivo ? "Próxima cobrança automática" : "Próxima fatura"}
          </p>
          <p className="mt-1 text-3xl font-extrabold tracking-[-0.03em] text-ink">{formatarMoeda(vencidas.length ? total : assinatura.valor_mensal)}</p>
          <p className="mt-2 text-sm">
            {parcelas.length > 1
              ? `${parcelas.length} mensalidades de ${formatarMoeda(assinatura.valor_mensal)} · a mais antiga venceu em ${formatarData(primeira.vencimento)}`
              : `Vencimento em ${formatarData(primeira.vencimento)} · ${descreverPrazo(diasAte(primeira.vencimento, hoje))}`}
          </p>
        </div>

        <div className="flex flex-col justify-center gap-3">
          {aguardando ? (
            <div className="flex items-start gap-3 rounded-2xl bg-wash-50 p-4 text-sm text-wash-900">
              <LoaderCircle size={18} className="mt-0.5 shrink-0 animate-spin" />
              <div>
                <p className="font-bold">Aguardando a confirmação do Mercado Pago…</p>
                <p className="mt-0.5">Conclua na aba que abriu. Pagou com Pix? Assim que o banco confirmar, esta tela atualiza sozinha e você pode fechar a aba do QR Code.</p>
                <button type="button" className="mt-2 font-bold underline underline-offset-2" onClick={() => setAguardando(null)}>Voltar</button>
              </div>
            </div>
          ) : mostrarPagar ? (
            <>
              <button
                type="button"
                onClick={() => void executar("pagar")}
                disabled={Boolean(executando)}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-wash-700 px-4 text-base font-extrabold text-white shadow-float hover:bg-wash-800 disabled:opacity-60"
              >
                {executando === "pagar" ? <LoaderCircle size={18} className="animate-spin" /> : <ExternalLink size={18} />}
                Pagar {formatarMoeda(total)} agora
              </button>
              <p className="text-center text-sm text-slate-500">Pix, cartão de crédito ou boleto. O Mercado Pago abre numa nova aba e a confirmação aparece aqui automaticamente.</p>
            </>
          ) : (
            <div className="flex items-start gap-3 rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-800">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
              <p>Tudo certo. A mensalidade de {formatarData(primeira.vencimento)} será cobrada automaticamente no cartão.</p>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3 rounded-2xl border border-line p-4 sm:flex-row sm:items-center sm:justify-between md:col-span-2">
          <div className="flex items-start gap-3">
            <CreditCard size={18} className={`mt-0.5 shrink-0 ${debitoAtivo ? "text-emerald-600" : "text-slate-400"}`} />
            <div className="text-sm">
              <p className="font-bold text-slate-800">
                {debitoAtivo ? "Débito automático ativo" : debito === "pending" ? "Débito automático aguardando o cartão" : "Débito automático no cartão"}
              </p>
              <p className="text-slate-500">
                {debitoAtivo
                  ? "As mensalidades são cobradas no cartão cadastrado no Mercado Pago, sem você precisar fazer nada."
                  : debito === "pending"
                    ? "O cadastro do cartão não foi concluído. Continue de onde parou para ativar."
                    : "Cadastre o cartão uma vez e as próximas mensalidades são pagas sozinhas."}
                {!podeGerenciarDebito && " Somente o proprietário ou administrador da conta pode alterar."}
              </p>
            </div>
          </div>
          {podeGerenciarDebito ? (
            debitoAtivo ? (
              confirmandoCancelamento ? (
                <div className="flex shrink-0 gap-2">
                  <button type="button" onClick={() => void executar("cancelar_debito")} disabled={Boolean(executando)} className="flex min-h-10 items-center gap-2 rounded-xl bg-rose-600 px-3 text-sm font-bold text-white disabled:opacity-60">
                    {executando === "cancelar_debito" ? <LoaderCircle size={16} className="animate-spin" /> : null}Confirmar cancelamento
                  </button>
                  <button type="button" onClick={() => setConfirmandoCancelamento(false)} className="min-h-10 rounded-xl border border-line px-3 text-sm font-bold text-slate-700">Voltar</button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmandoCancelamento(true)} className="min-h-10 shrink-0 rounded-xl px-3 text-sm font-bold text-slate-500 hover:bg-slate-50">Cancelar débito automático</button>
              )
            ) : (
              <button type="button" onClick={() => void executar("ativar_debito")} disabled={Boolean(executando)} className="flex min-h-10 shrink-0 items-center gap-2 rounded-xl border border-line bg-white px-3 text-sm font-bold text-wash-800 hover:bg-wash-50 disabled:opacity-60">
                {executando === "ativar_debito" ? <LoaderCircle size={16} className="animate-spin" /> : debito === "pending" ? <RefreshCw size={16} /> : <CreditCard size={16} />}
                {debito === "pending" ? "Continuar ativação" : "Ativar débito automático"}
              </button>
            )
          ) : null}
        </div>

        <p className="text-xs text-slate-400 md:col-span-2">
          Dúvidas sobre a cobrança? Fale com a Lotus pelo e-mail{" "}
          <a href={`mailto:${LOTUS_EMAIL_SUPORTE}`} className="font-bold text-wash-700 underline underline-offset-2">{LOTUS_EMAIL_SUPORTE}</a>.
        </p>
      </div>
    </section>
  );
}
