"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle, CalendarClock } from "lucide-react";
import { avisoDoDia, hojeLocal, marcaPopup, marcarPopupVisto, popupJaVisto, textosAviso } from "@/lib/assinatura";
import { useAssinatura } from "../AssinaturaProvider";

export const LINK_COBRANCA = "/settings#cobranca";
/** Já em Configurações, troca para a aba Plano e cobrança sem recarregar. */
export const EVENTO_ABRIR_COBRANCA = "nexwash:abrir-cobranca";

/**
 * Aviso de mensalidade perto do vencimento ou em atraso: pop-up uma vez por
 * dia e tarja fixa no rodapé enquanto a situação durar. Some sozinho quando a
 * Lotus ou o Mercado Pago dão baixa.
 */
export function AvisoAssinatura() {
  const router = useRouter();
  const pathname = usePathname();
  const { accountId, assinatura } = useAssinatura();
  const [fechadoEm, setFechadoEm] = useState<string | null>(null);
  const hoje = hojeLocal();

  if (!assinatura || !accountId || !avisoDoDia(assinatura, hoje).exibir) return null;
  const t = textosAviso(assinatura, hoje);
  const marca = marcaPopup(assinatura, hoje);
  const popupAberto = fechadoEm !== marca && !popupJaVisto(accountId, assinatura, hoje);

  function irParaCobranca() {
    if (pathname.startsWith("/settings")) {
      window.dispatchEvent(new Event(EVENTO_ABRIR_COBRANCA));
      window.setTimeout(() => document.getElementById("pagar-mensalidade")?.scrollIntoView({ behavior: "smooth" }), 50);
    } else {
      router.push(LINK_COBRANCA);
    }
  }

  function fecharPopup() {
    if (!assinatura || !accountId) return;
    marcarPopupVisto(accountId, assinatura, hoje);
    setFechadoEm(marca);
  }

  return (
    <>
      <div
        role="status"
        className={`fixed inset-x-0 bottom-[4.5rem] z-30 flex items-center gap-3 border-t px-4 py-2.5 text-sm lg:bottom-0 lg:left-72 lg:px-8 ${t.atrasada ? "border-rose-700 bg-rose-600 text-white" : "border-amber-300 bg-amber-50 text-amber-900"}`}
      >
        <AlertTriangle size={17} className="shrink-0" />
        <p className="min-w-0 flex-1">
          <span className="font-extrabold">{t.tarjaTitulo}</span>
          <span> · {t.tarjaDetalhe}</span>
          <span className="hidden sm:inline">{t.tarjaExtra}</span>
        </p>
        <Link
          href={LINK_COBRANCA}
          onClick={(event) => { event.preventDefault(); irParaCobranca(); }}
          className="shrink-0 font-extrabold underline underline-offset-2"
        >
          Pagar agora
        </Link>
      </div>

      {popupAberto ? (
        <div className="fixed inset-0 z-[60] grid place-items-center p-4">
          <button className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm" onClick={fecharPopup} aria-label="Fechar aviso" />
          <div role="dialog" aria-modal="true" aria-labelledby="aviso-assinatura-titulo" className="relative w-full max-w-md rounded-2xl border border-line bg-white p-6 shadow-float">
            <span className={`mb-3 grid h-11 w-11 place-items-center rounded-xl ${t.atrasada ? "bg-rose-50 text-rose-600" : "bg-amber-50 text-amber-700"}`}>
              {t.atrasada ? <AlertTriangle size={22} /> : <CalendarClock size={22} />}
            </span>
            <h2 id="aviso-assinatura-titulo" className="text-lg font-extrabold text-ink">{t.popupTitulo}</h2>
            <p className="mt-2 text-sm text-slate-600">{t.popupTexto}</p>
            <p className="mt-3 text-sm text-slate-500">{t.popupRodape}</p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={fecharPopup} className="min-h-11 rounded-xl border border-line px-4 text-sm font-bold text-slate-700 hover:bg-slate-50">Entendi</button>
              <button
                type="button"
                onClick={() => { fecharPopup(); irParaCobranca(); }}
                className="min-h-11 rounded-xl bg-wash-700 px-4 text-sm font-extrabold text-white hover:bg-wash-800"
              >
                Pagar agora
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
