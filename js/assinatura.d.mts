// Tipos de js/assinatura.mjs para a versão nova (TypeScript).

export type SituacaoAssinatura = "sem_cobranca" | "em_dia" | "vence_em_breve" | "atrasada";
export type Tom = "success" | "warning" | "danger" | "neutral";
export type StatusFatura = "pendente" | "paga" | "vencida" | "cancelada";

export interface DadosAssinatura {
  ativa: boolean | null;
  proximo_vencimento: string | null;
  dias_aviso?: number | null;
  dias_tolerancia?: number | null;
  dia_vencimento?: number | null;
  valor_mensal?: number | null;
  mp_preapproval_status?: string | null;
}

export interface Bloqueio {
  bloqueada: boolean;
  diasParaBloquear: number | null;
  bloqueiaEm: string | null;
}

export interface ParcelaEmAberto {
  vencimento: string;
  competencia: string;
  atrasada: boolean;
}

export interface Fatura {
  id: string;
  competencia: string;
  valor: number;
  status: StatusFatura;
  data_vencimento: string;
  data_pagamento: string | null;
  origem: "manual" | "mercadopago" | null;
  forma_pagamento: string | null;
  nota_fiscal_numero?: string | null;
  nota_fiscal_url?: string | null;
}

export interface LinhaHistorico extends Fatura {
  emAberto: boolean;
}

export interface TextosAviso {
  atrasada: boolean;
  tarjaTitulo: string;
  tarjaDetalhe: string;
  tarjaExtra: string;
  popupTitulo: string;
  popupTexto: string;
  popupRodape: string;
}

export const LOTUS_EMAIL_SUPORTE: string;
export const DIA_VENCIMENTO_PADRAO: number;
export const SITUACAO_LABEL: Record<SituacaoAssinatura, { label: string; tom: Tom }>;
export const STATUS_FATURA: Record<StatusFatura, { label: string; tom: Tom }>;
export const FORMAS_PAGAMENTO: Record<string, string>;

export function hojeLocal(data?: Date): string;
export function diasAte(data: string, hoje?: string): number;
export function calcularSituacao(assinatura: DadosAssinatura | null | undefined, hoje?: string): SituacaoAssinatura;
export function proximoVencimentoApos(vencimento: string, diaVencimento: number): string;
export function proximoVencimentoNoDia(dia: number, hoje?: string): string;
export function calcularBloqueio(assinatura: DadosAssinatura | null | undefined, hoje?: string): Bloqueio;
export function parcelasEmAberto(assinatura: DadosAssinatura | null | undefined, hoje?: string): ParcelaEmAberto[];
export function avisoDoDia(
  assinatura: DadosAssinatura | null | undefined,
  hoje?: string,
): { situacao: SituacaoAssinatura; bloqueio: Bloqueio; debitoAtivo: boolean; exibir: boolean };
export function descreverPrazo(dias: number): string;
export function textosAviso(assinatura: DadosAssinatura & { proximo_vencimento: string; valor_mensal: number }, hoje?: string): TextosAviso;
export function chavePopup(accountId: string): string;
export function marcaPopup(assinatura: { proximo_vencimento: string }, hoje?: string): string;
export function popupJaVisto(accountId: string, assinatura: { proximo_vencimento: string }, hoje?: string): boolean;
export function marcarPopupVisto(accountId: string, assinatura: { proximo_vencimento: string }, hoje?: string): void;
export function descreverOrigem(pagamento: { origem: string | null; forma_pagamento: string | null }): string;
export function formatarMoeda(valor: number | null | undefined): string;
export function formatarData(valor: string): string;
export function formatarCompetencia(valor: string): string;
export function linhasHistorico(
  assinatura: DadosAssinatura & { valor_mensal: number },
  faturas: Fatura[] | null | undefined,
  hoje?: string,
): LinhaHistorico[];
