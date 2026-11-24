// Regras da mensalidade NexWash — mesma mecânica do NexLab. Usado pelo legado
// (js/assinatura-ui.js), pela versão nova (src/lib/assinatura.ts) e pelo teste
// (scripts/check-assinaturas.mjs). Datas trafegam como 'AAAA-MM-DD' e o "hoje"
// é sempre o de Brasília, para o aviso não virar de dia às 21h por causa do UTC.
// Precisa bater com supabase/nexwash_assinaturas.sql.

/** Contato exibido nos avisos de cobrança (conta oficial da Lotus). */
export const LOTUS_EMAIL_SUPORTE = "lotus@lotusnegocios.com";

/** Dia de vencimento padrão das mensalidades NexWash. */
export const DIA_VENCIMENTO_PADRAO = 25;

export const SITUACAO_LABEL = {
  atrasada: { label: "Em atraso", tom: "danger" },
  vence_em_breve: { label: "Vence em breve", tom: "warning" },
  em_dia: { label: "Em dia", tom: "success" },
  sem_cobranca: { label: "Sem cobrança", tom: "neutral" },
};

export function hojeLocal(data = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(data);
}

/** Dias corridos de `hoje` até `data` — negativo quando a data já passou. */
export function diasAte(data, hoje = hojeLocal()) {
  return Math.round((Date.parse(`${data}T00:00:00Z`) - Date.parse(`${hoje}T00:00:00Z`)) / 86_400_000);
}

export function calcularSituacao(assinatura, hoje = hojeLocal()) {
  if (!assinatura?.ativa || !assinatura.proximo_vencimento) return "sem_cobranca";
  const dias = diasAte(assinatura.proximo_vencimento, hoje);
  if (dias < 0) return "atrasada";
  if (dias <= (assinatura.dias_aviso ?? 0)) return "vence_em_breve";
  return "em_dia";
}

/** Mesmo cálculo de `quitar_mensalidade`: mês seguinte, preservando o dia contratado. */
export function proximoVencimentoApos(vencimento, diaVencimento) {
  const [ano, mes] = vencimento.split("-").map(Number);
  const ultimoDia = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ano, mes, Math.min(diaVencimento, ultimoDia))).toISOString().slice(0, 10);
}

/** Próxima data (hoje inclusive) que cai no dia contratado — sugestão do painel. */
export function proximoVencimentoNoDia(dia, hoje = hojeLocal()) {
  const [ano, mes] = hoje.split("-").map(Number);
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const nesteMes = new Date(Date.UTC(ano, mes - 1, Math.min(dia, ultimoDia))).toISOString().slice(0, 10);
  return nesteMes >= hoje ? nesteMes : proximoVencimentoApos(nesteMes, dia);
}

/** Mesma regra de `public.account_blocked`: bloqueia quando hoje > vencimento + tolerância. */
export function calcularBloqueio(assinatura, hoje = hojeLocal()) {
  if (!assinatura?.ativa || !assinatura.proximo_vencimento) return { bloqueada: false, diasParaBloquear: null, bloqueiaEm: null };
  const tolerancia = assinatura.dias_tolerancia ?? 5;
  const atraso = -diasAte(assinatura.proximo_vencimento, hoje);
  const [ano, mes, dia] = assinatura.proximo_vencimento.split("-").map(Number);
  const bloqueiaEm = new Date(Date.UTC(ano, mes - 1, dia + tolerancia + 1)).toISOString().slice(0, 10);
  if (atraso > tolerancia) return { bloqueada: true, diasParaBloquear: null, bloqueiaEm };
  return { bloqueada: false, diasParaBloquear: atraso > 0 ? tolerancia + 1 - atraso : null, bloqueiaEm };
}

/**
 * Mensalidades ainda não pagas: sempre o vencimento atual e, quando o atraso
 * passa de um mês, também os vencimentos seguintes que já chegaram (máx. 12).
 */
export function parcelasEmAberto(assinatura, hoje = hojeLocal()) {
  if (!assinatura?.ativa || !assinatura.proximo_vencimento) return [];
  const dia = assinatura.dia_vencimento ?? Number(assinatura.proximo_vencimento.slice(8, 10));
  const parcelas = [];
  let vencimento = assinatura.proximo_vencimento;
  do {
    parcelas.push({ vencimento, competencia: `${vencimento.slice(0, 8)}01`, atrasada: vencimento < hoje });
    vencimento = proximoVencimentoApos(vencimento, dia);
  } while (vencimento <= hoje && parcelas.length < 12);
  return parcelas;
}

/**
 * O que mostrar ao cliente agora. Com débito automático ativo, só o atraso
 * (ex.: cartão recusado) merece aviso; bloqueada, a tela inteira vira pagamento.
 */
export function avisoDoDia(assinatura, hoje = hojeLocal()) {
  const situacao = calcularSituacao(assinatura, hoje);
  const bloqueio = calcularBloqueio(assinatura, hoje);
  const debitoAtivo = assinatura?.mp_preapproval_status === "authorized";
  const exibir = Boolean(assinatura) && !bloqueio.bloqueada
    && (situacao === "atrasada" || (situacao === "vence_em_breve" && !debitoAtivo));
  return { situacao, bloqueio, debitoAtivo, exibir };
}

export function descreverPrazo(dias) {
  if (dias === 0) return "vence hoje";
  if (dias === 1) return "vence amanhã";
  if (dias > 1) return `vence em ${dias} dias`;
  if (dias === -1) return "venceu ontem";
  return `venceu há ${-dias} dias`;
}

/** Textos do aviso, iguais nas duas versões. */
export function textosAviso(assinatura, hoje = hojeLocal()) {
  const { situacao, bloqueio } = avisoDoDia(assinatura, hoje);
  const atrasada = situacao === "atrasada";
  const dias = diasAte(assinatura.proximo_vencimento, hoje);
  const vencimento = formatarData(assinatura.proximo_vencimento);
  const valor = formatarMoeda(assinatura.valor_mensal);
  const vencidas = parcelasEmAberto(assinatura, hoje).filter((parcela) => parcela.atrasada).length;
  const avisoBloqueio = bloqueio.diasParaBloquear === null || !bloqueio.bloqueiaEm
    ? ""
    : bloqueio.diasParaBloquear === 1
      ? `O acesso ao NexWash será bloqueado amanhã (${formatarData(bloqueio.bloqueiaEm)}).`
      : `O acesso ao NexWash será bloqueado em ${bloqueio.diasParaBloquear} dias (${formatarData(bloqueio.bloqueiaEm)}).`;
  const bloqueioCurto = bloqueio.diasParaBloquear === null ? "" : bloqueio.diasParaBloquear === 1 ? "acesso bloqueado amanhã" : `acesso bloqueado em ${bloqueio.diasParaBloquear} dias`;
  return {
    atrasada,
    tarjaTitulo: atrasada ? "Mensalidade em atraso" : `Mensalidade ${descreverPrazo(dias)}`,
    tarjaDetalhe: `${atrasada ? `venceu em ${vencimento}` : `${valor} em ${vencimento}`}${atrasada && bloqueioCurto ? ` · ${bloqueioCurto}` : ""}`,
    tarjaExtra: atrasada ? ". Pague com Pix ou cartão para confirmar na hora." : ".",
    popupTitulo: atrasada ? "Mensalidade em atraso" : `Sua mensalidade ${descreverPrazo(dias)}`,
    popupTexto: atrasada && vencidas > 1
      ? `Há ${vencidas} mensalidades do NexWash em aberto, somando ${formatarMoeda(vencidas * assinatura.valor_mensal)}. A mais antiga ${descreverPrazo(dias)} (${vencimento}). ${avisoBloqueio} Pague com Pix ou cartão para a confirmação ser imediata.`
      : atrasada
        ? `A mensalidade do NexWash de ${valor} ${descreverPrazo(dias)} (${vencimento}). ${avisoBloqueio} Pague com Pix ou cartão para a confirmação ser imediata.`
        : `O pagamento de ${valor} do NexWash vence em ${vencimento}. Mantenha em dia para continuar usando o sistema sem interrupções.`,
    popupRodape: `Pagou pelo Mercado Pago? A confirmação é automática e este aviso some sozinho. Dúvidas: ${LOTUS_EMAIL_SUPORTE}`,
  };
}

/** Chave do "já vi hoje" do pop-up. A tarja não depende disso. */
export const chavePopup = (accountId) => `nexwash:aviso-assinatura:${accountId}`;
export const marcaPopup = (assinatura, hoje = hojeLocal()) => `${hoje}|${assinatura.proximo_vencimento}`;

export function popupJaVisto(accountId, assinatura, hoje = hojeLocal()) {
  try { return window.localStorage.getItem(chavePopup(accountId)) === marcaPopup(assinatura, hoje); } catch { return false; }
}

export function marcarPopupVisto(accountId, assinatura, hoje = hojeLocal()) {
  try { window.localStorage.setItem(chavePopup(accountId), marcaPopup(assinatura, hoje)); } catch { /* ignora */ }
}

export const FORMAS_PAGAMENTO = {
  pix: "Pix",
  cartao_credito: "cartão de crédito",
  cartao_debito: "cartão de débito",
  boleto: "boleto",
  saldo_mercadopago: "saldo Mercado Pago",
};

export function descreverOrigem(pagamento) {
  if (pagamento.origem !== "mercadopago") return "baixa manual";
  const forma = pagamento.forma_pagamento ? FORMAS_PAGAMENTO[pagamento.forma_pagamento] ?? pagamento.forma_pagamento : null;
  return forma ? `Mercado Pago (${forma})` : "Mercado Pago";
}

export function formatarMoeda(valor) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(valor || 0));
}

export function formatarData(valor) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${valor}T00:00:00Z`));
}

export function formatarCompetencia(valor) {
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${valor}T00:00:00Z`));
}

/** Linhas do histórico: parcelas em aberto no topo, depois as pagas. */
export function linhasHistorico(assinatura, faturas, hoje = hojeLocal()) {
  const registradas = new Set((faturas ?? []).map((fatura) => fatura.competencia));
  const abertas = parcelasEmAberto(assinatura, hoje)
    .filter((parcela) => !registradas.has(parcela.competencia))
    .map((parcela) => ({
      id: `aberta-${parcela.vencimento}`,
      competencia: parcela.competencia,
      valor: assinatura.valor_mensal,
      status: parcela.atrasada ? "vencida" : "pendente",
      data_vencimento: parcela.vencimento,
      data_pagamento: null,
      origem: null,
      forma_pagamento: null,
      emAberto: true,
    }));
  return [...abertas, ...(faturas ?? []).map((fatura) => ({ ...fatura, emAberto: false }))];
}

export const STATUS_FATURA = {
  paga: { label: "Paga", tom: "success" },
  pendente: { label: "Em aberto", tom: "warning" },
  vencida: { label: "Vencida", tom: "danger" },
  cancelada: { label: "Cancelada", tom: "neutral" },
};
