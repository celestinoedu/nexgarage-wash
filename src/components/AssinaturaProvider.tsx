"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { COLUNAS_ASSINATURA, type MinhaAssinatura } from "@/lib/assinatura";
import { supabase } from "@/lib/supabase";
import { useAuth } from "./AuthProvider";
import { useStore } from "./StoreProvider";

type AssinaturaContextValue = {
  accountId: string | null;
  /** Nulo = sem cobrança configurada (ou migration ainda não aplicada): nenhum aviso. */
  assinatura: MinhaAssinatura | null;
  carregando: boolean;
  /** Proprietário ou administrador da conta: pode ativar/cancelar o débito automático. */
  podeGerenciarDebito: boolean;
  /** Conta da Lotus com acesso ao painel /admin. */
  ehLotus: boolean;
  recarregar: () => Promise<MinhaAssinatura | null>;
};

const AssinaturaContext = createContext<AssinaturaContextValue | null>(null);
const QUINZE_MINUTOS = 15 * 60_000;

/**
 * Mensalidade da conta da loja ativa. Consulta a cada 15 minutos e ao voltar
 * para a aba, para o aviso sumir sozinho quando a Lotus ou o Mercado Pago dão baixa.
 */
export function AssinaturaProvider({ children }: { children: React.ReactNode }) {
  const { currentStore } = useStore();
  const { user } = useAuth();
  const [papel, setPapel] = useState<{ accountId: string | null; admin: boolean }>({ accountId: null, admin: false });
  const [ehLotus, setEhLotus] = useState(false);
  const accountId = currentStore && currentStore.account_id !== "preview" ? currentStore.account_id : null;
  const [estado, setEstado] = useState<{ accountId: string | null; assinatura: MinhaAssinatura | null }>({ accountId: null, assinatura: null });
  const [carregando, setCarregando] = useState(false);
  const contaAtual = useRef(accountId);

  const recarregar = useCallback(async () => {
    const conta = accountId;
    if (!supabase || !conta) return null;
    const { data, error } = await supabase.from("assinaturas").select(COLUNAS_ASSINATURA).eq("account_id", conta).maybeSingle();
    if (contaAtual.current !== conta) return null;
    if (error) {
      // Tabela ainda inexistente (migration pendente) ou falha de rede: mantém o que havia.
      console.warn("[assinatura]", error.message);
      return null;
    }
    const assinatura = data ? ({ ...data, valor_mensal: Number(data.valor_mensal) } as MinhaAssinatura) : null;
    setEstado({ accountId: conta, assinatura });
    return assinatura;
  }, [accountId]);

  useEffect(() => {
    contaAtual.current = accountId;
    if (!accountId) return;
    let ativo = true;
    const timer = window.setTimeout(async () => {
      setCarregando(true);
      await recarregar();
      if (ativo) setCarregando(false);
    }, 0);
    const intervalo = window.setInterval(() => void recarregar(), QUINZE_MINUTOS);
    const aoVoltar = () => { if (document.visibilityState === "visible") void recarregar(); };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      ativo = false;
      window.clearTimeout(timer);
      window.clearInterval(intervalo);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [accountId, recarregar]);

  useEffect(() => {
    if (!supabase || !accountId || !user) return;
    let ativo = true;
    void supabase
      .from("account_memberships")
      .select("role")
      .eq("account_id", accountId)
      .eq("user_id", user.id)
      .eq("active", true)
      .maybeSingle()
      .then(({ data }) => {
        if (ativo) setPapel({ accountId, admin: data?.role === "owner" || data?.role === "admin" });
      });
    return () => { ativo = false; };
  }, [accountId, user]);

  useEffect(() => {
    if (!supabase || !user) return;
    let ativo = true;
    // Sem a migration, a função não existe e o painel simplesmente não aparece.
    void supabase.rpc("is_platform_admin").then(({ data }) => { if (ativo) setEhLotus(data === true); });
    return () => { ativo = false; };
  }, [user]);

  const assinatura = estado.accountId === accountId ? estado.assinatura : null;
  const podeGerenciarDebito = papel.accountId === accountId && papel.admin;
  const value = useMemo(
    () => ({ accountId, assinatura, carregando: carregando && !assinatura, podeGerenciarDebito, ehLotus: Boolean(user) && ehLotus, recarregar }),
    [accountId, assinatura, carregando, ehLotus, podeGerenciarDebito, recarregar, user],
  );
  return <AssinaturaContext.Provider value={value}>{children}</AssinaturaContext.Provider>;
}

export function useAssinatura() {
  const context = useContext(AssinaturaContext);
  if (!context) throw new Error("useAssinatura precisa estar dentro de AssinaturaProvider");
  return context;
}
