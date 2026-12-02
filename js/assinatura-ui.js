// Mensalidade NexWash no legado: aviso (tarja + pop-up 1× por dia), tela de
// acesso suspenso e card de pagamento pelo Mercado Pago. Mesma mecânica do
// NexLab e da versão nova (regras em js/assinatura.mjs). O bloqueio de verdade
// está no banco (supabase/nexwash_assinaturas.sql); estas telas só explicam e
// levam ao pagamento.
import * as db from "./db.js?v=2.2.10";
import { $, esc, toast } from "./ui.js?v=2.2.0";
import {
  LOTUS_EMAIL_SUPORTE,
  STATUS_FATURA,
  avisoDoDia,
  calcularBloqueio,
  descreverOrigem,
  descreverPrazo,
  diasAte,
  formatarCompetencia,
  formatarData,
  formatarMoeda,
  hojeLocal,
  linhasHistorico,
  marcarPopupVisto,
  parcelasEmAberto,
  popupJaVisto,
  textosAviso,
} from "./assinatura.mjs?v=2.3.0";

const COLUNAS = "account_id, valor_mensal, proximo_vencimento, dia_vencimento, dias_aviso, dias_tolerancia, ativa, mp_preapproval_status";
const QUINZE_MINUTOS = 15 * 60_000;

const estado = { accountId: null, assinatura: null, dia: null, ouvintes: new Set(), timer: null, aguardando: null, espera: null };

const normalizar = (linha) => (linha ? { ...linha, valor_mensal: Number(linha.valor_mensal) } : null);
const assinaturaChave = (a) => (a ? `${a.ativa}|${a.proximo_vencimento}|${a.mp_preapproval_status}|${a.valor_mensal}|${a.dias_tolerancia}|${a.dias_aviso}` : "");

// Sem a migration aplicada (tabela inexistente) ou sem linha: sem cobrança.
async function buscar(accountId) {
  if (!db.supabase || !accountId) return null;
  const { data, error } = await db.supabase.from("assinaturas").select(COLUNAS).eq("account_id", accountId).maybeSingle();
  if (error) {
    console.warn("[assinatura]", error.message);
    return estado.accountId === accountId ? estado.assinatura : null;
  }
  return normalizar(data);
}

export const assinaturaAtual = () => estado.assinatura;
export const contaBloqueada = () => calcularBloqueio(estado.assinatura).bloqueada;

export function aoMudarAssinatura(fn) {
  estado.ouvintes.add(fn);
  return () => estado.ouvintes.delete(fn);
}

export async function recarregarAssinatura() {
  const accountId = estado.accountId;
  const nova = await buscar(accountId);
  if (accountId !== estado.accountId) return estado.assinatura;
  // A virada do dia também conta como mudança: o bloqueio (e o texto do aviso)
  // depende da data de hoje, mesmo sem nada mudar no banco. Sem isso, quem
  // deixava o sistema aberto continuava nele depois do bloqueio e recebia
  // erros do banco ("Account admin access required" em Configurações).
  const hoje = hojeLocal();
  const mudou = assinaturaChave(nova) !== assinaturaChave(estado.assinatura) || hoje !== estado.dia;
  const anterior = estado.assinatura;
  estado.assinatura = nova;
  estado.dia = hoje;
  if (mudou) estado.ouvintes.forEach((fn) => fn(nova, anterior));
  return nova;
}

/** Carrega a assinatura da conta da loja ativa e passa a consultá-la a cada 15 minutos. */
export async function iniciarAssinatura(accountId) {
  if (estado.accountId !== accountId) {
    estado.accountId = accountId;
    estado.assinatura = await buscar(accountId);
    estado.dia = hojeLocal();
  }
  if (!estado.timer) {
    estado.timer = window.setInterval(() => void recarregarAssinatura(), QUINZE_MINUTOS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void recarregarAssinatura();
    });
  }
  return estado.assinatura;
}

export function encerrarAssinatura() {
  estado.accountId = null;
  estado.assinatura = null;
  pararEspera();
  $("#avisoAssinatura")?.remove();
}

// ---------------------------------------------------------------- AVISO
/** Tarja fixa no rodapé da área principal + pop-up uma vez por dia. */
export function montarAvisoAssinatura() {
  $("#avisoAssinatura")?.remove();
  const assinatura = estado.assinatura;
  const hoje = hojeLocal();
  if (!assinatura || !avisoDoDia(assinatura, hoje).exibir) return;
  const t = textosAviso(assinatura, hoje);

  const tarja = document.createElement("div");
  tarja.id = "avisoAssinatura";
  tarja.setAttribute("role", "status");
  tarja.className = `assinatura-tarja ${t.atrasada ? "danger" : "warn"}`;
  tarja.innerHTML = `<span aria-hidden="true">⚠️</span>
    <p><strong>${esc(t.tarjaTitulo)}</strong> · ${esc(t.tarjaDetalhe)}<span class="hide-mobile">${esc(t.tarjaExtra)}</span></p>
    <a href="#configuracoes" data-pagar-agora>Pagar agora</a>`;
  const main = $(".main");
  if (!main) return;
  main.appendChild(tarja);
  tarja.querySelector("[data-pagar-agora]").onclick = (event) => { event.preventDefault(); irParaPagamento(); };

  if (!popupJaVisto(estado.accountId, assinatura, hoje)) abrirPopup(assinatura, t, hoje);
}

function abrirPopup(assinatura, t, hoje) {
  document.getElementById("popupAssinatura")?.remove();
  const raiz = document.createElement("div");
  raiz.id = "popupAssinatura";
  raiz.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-card assinatura-popup" role="dialog" aria-modal="true" aria-labelledby="popupAssinaturaTitulo">
        <div class="modal-body">
          <div class="assinatura-icone ${t.atrasada ? "danger" : "warn"}" aria-hidden="true">${t.atrasada ? "⚠️" : "📅"}</div>
          <h3 id="popupAssinaturaTitulo">${esc(t.popupTitulo)}</h3>
          <p class="muted">${esc(t.popupTexto)}</p>
          <p class="small muted">${esc(t.popupRodape)}</p>
          <div class="row gap end assinatura-acoes">
            <button class="btn ghost" data-entendi>Entendi</button>
            <button class="btn primary" data-pagar>Pagar agora</button>
          </div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(raiz);
  const fechar = () => { marcarPopupVisto(estado.accountId, assinatura, hoje); raiz.remove(); };
  raiz.querySelector("[data-entendi]").onclick = fechar;
  raiz.querySelector("[data-pagar]").onclick = () => { fechar(); irParaPagamento(); };
  raiz.querySelector(".modal-backdrop").onclick = (event) => { if (event.target.classList.contains("modal-backdrop")) fechar(); };
}

function irParaPagamento() {
  if (location.hash === "#configuracoes") document.getElementById("pagar-mensalidade")?.scrollIntoView({ behavior: "smooth" });
  else location.hash = "configuracoes";
}

// ---------------------------------------------------------------- SUSPENSO
/** Tela no lugar do sistema quando a conta está bloqueada por atraso. */
export function renderAcessoSuspenso({ podeGerenciarDebito, footer = "", onSair, onTrocarLoja }) {
  const assinatura = estado.assinatura;
  const atraso = -diasAte(assinatura.proximo_vencimento);
  $("#app").innerHTML = `
    <div class="auth assinatura-suspensa">
      <div class="assinatura-suspensa-corpo">
        <div class="card assinatura-suspensa-topo">
          <div class="assinatura-icone danger" aria-hidden="true">🔒</div>
          <h2>Acesso suspenso por falta de pagamento</h2>
          <p class="muted">A mensalidade do NexWash venceu em ${esc(formatarData(assinatura.proximo_vencimento))} (${atraso} dias de atraso).
            Seus dados estão guardados em segurança. Assim que o pagamento for confirmado, o acesso volta na hora — com Pix ou cartão, em poucos segundos.</p>
        </div>
        <div id="cobrancaSuspensa"></div>
        <div class="row gap end">
          ${onTrocarLoja ? `<button class="btn ghost" id="suspensoTrocar">Trocar loja</button>` : ""}
          <button class="btn ghost" id="suspensoSair">Sair</button>
        </div>
      </div>
      ${footer}
    </div>`;
  montarCartaoPagamento($("#cobrancaSuspensa"), { podeGerenciarDebito });
  $("#suspensoSair").onclick = onSair;
  if (onTrocarLoja) $("#suspensoTrocar").onclick = onTrocarLoja;
}

// ---------------------------------------------------------------- PAGAMENTO
async function chamarMercadoPago(acao) {
  const { data, error } = await db.supabase.functions.invoke("mercadopago-pagamento", {
    body: { acao, account_id: estado.accountId, versao: "legado" },
  });
  if (error) {
    // A função responde { error } em português para erros esperados.
    const detalhe = await error.context?.json?.().catch(() => null);
    throw new Error(detalhe?.error ?? "Não foi possível abrir o Mercado Pago agora. Tente novamente.");
  }
  return data;
}

function pararEspera() {
  if (estado.espera) {
    window.clearInterval(estado.espera.intervalo);
    window.clearTimeout(estado.espera.limite);
  }
  estado.espera = null;
  estado.aguardando = null;
}

/** Mercado Pago aberto em outra aba: consulta a cada 5 s até perceber a confirmação. */
function aguardarConfirmacao(rerender) {
  pararEspera();
  const assinatura = estado.assinatura;
  estado.aguardando = { vencimento: assinatura?.proximo_vencimento, debito: assinatura?.mp_preapproval_status ?? null };
  estado.espera = {
    intervalo: window.setInterval(async () => {
      const atual = await recarregarAssinatura();
      const aguardando = estado.aguardando;
      if (!aguardando) return;
      const pagou = atual?.proximo_vencimento !== aguardando.vencimento;
      const ativouDebito = atual?.mp_preapproval_status === "authorized" && aguardando.debito !== "authorized";
      if (pagou || ativouDebito) {
        pararEspera();
        toast(pagou ? "Pagamento confirmado! Pode fechar a aba do Mercado Pago." : "Débito automático ativado! Pode fechar a aba do Mercado Pago.");
        rerender();
      }
    }, 5_000),
    limite: window.setTimeout(() => { pararEspera(); rerender(); }, 15 * 60_000),
  };
  rerender();
}

/** Card "Mensalidade NexWash" — usado em Configurações e na tela de acesso suspenso. */
export function montarCartaoPagamento(container, { podeGerenciarDebito }) {
  if (!container) return;
  const desenhar = () => {
    if (!container.isConnected) return;
    const assinatura = estado.assinatura;
    const hoje = hojeLocal();
    const parcelas = parcelasEmAberto(assinatura, hoje);
    if (!parcelas.length) { container.innerHTML = ""; return; }

    const vencidas = parcelas.filter((parcela) => parcela.atrasada);
    const total = parcelas.length * assinatura.valor_mensal;
    const primeira = parcelas[0];
    const debito = assinatura.mp_preapproval_status;
    const debitoAtivo = debito === "authorized";
    // Com débito automático em dia, pagar manualmente cobraria duas vezes.
    const mostrarPagar = !debitoAtivo || vencidas.length > 0;
    const tom = vencidas.length ? "danger" : debitoAtivo ? "ok" : "warn";

    container.innerHTML = `
      <div class="card assinatura-card" id="pagar-mensalidade">
        <div class="card-head">
          <div><h3>Mensalidade NexWash</h3><p class="muted small">Pagamento seguro pelo Mercado Pago.</p></div>
          <span aria-hidden="true">🛡️</span>
        </div>
        <div class="assinatura-grid">
          <div class="assinatura-valor ${tom}">
            <small>${vencidas.length ? "Valor em aberto" : debitoAtivo ? "Próxima cobrança automática" : "Próxima fatura"}</small>
            <strong>${esc(formatarMoeda(vencidas.length ? total : assinatura.valor_mensal))}</strong>
            <span class="small">${parcelas.length > 1
              ? `${parcelas.length} mensalidades de ${esc(formatarMoeda(assinatura.valor_mensal))} · a mais antiga venceu em ${esc(formatarData(primeira.vencimento))}`
              : `Vencimento em ${esc(formatarData(primeira.vencimento))} · ${esc(descreverPrazo(diasAte(primeira.vencimento, hoje)))}`}</span>
          </div>
          <div class="assinatura-pagar">
            ${estado.aguardando ? `
              <div class="assinatura-aviso info">
                <strong>⏳ Aguardando a confirmação do Mercado Pago…</strong>
                <p class="small">Conclua na aba que abriu. Pagou com Pix? Assim que o banco confirmar, esta tela atualiza sozinha e você pode fechar a aba do QR Code.</p>
                <button class="btn small ghost" data-voltar>Voltar</button>
              </div>` : mostrarPagar ? `
              <button class="btn primary block assinatura-botao" data-acao="pagar">Pagar ${esc(formatarMoeda(total))} agora ↗</button>
              <p class="small muted center">Pix, cartão de crédito ou boleto. O Mercado Pago abre numa nova aba e a confirmação aparece aqui automaticamente.</p>` : `
              <div class="assinatura-aviso ok"><p>✅ Tudo certo. A mensalidade de ${esc(formatarData(primeira.vencimento))} será cobrada automaticamente no cartão.</p></div>`}
          </div>
        </div>
        <div class="assinatura-debito">
          <div>
            <strong>💳 ${debitoAtivo ? "Débito automático ativo" : debito === "pending" ? "Débito automático aguardando o cartão" : "Débito automático no cartão"}</strong>
            <p class="small muted">${debitoAtivo
              ? "As mensalidades são cobradas no cartão cadastrado no Mercado Pago, sem você precisar fazer nada."
              : debito === "pending"
                ? "O cadastro do cartão não foi concluído. Continue de onde parou para ativar."
                : "Cadastre o cartão uma vez e as próximas mensalidades são pagas sozinhas."}${podeGerenciarDebito ? "" : " Somente o proprietário ou administrador da conta pode alterar."}</p>
          </div>
          ${!podeGerenciarDebito ? "" : debitoAtivo
            ? `<button class="btn small ghost" data-cancelar>Cancelar débito automático</button>`
            : `<button class="btn small" data-acao="ativar_debito">${debito === "pending" ? "Continuar ativação" : "Ativar débito automático"}</button>`}
        </div>
        <p class="small muted">Dúvidas sobre a cobrança? Fale com a Lotus pelo e-mail <a class="assinatura-link" href="mailto:${LOTUS_EMAIL_SUPORTE}">${LOTUS_EMAIL_SUPORTE}</a>.</p>
      </div>`;

    container.querySelector("[data-voltar]")?.addEventListener("click", () => { pararEspera(); desenhar(); });
    container.querySelectorAll("[data-acao]").forEach((botao) => {
      botao.onclick = async () => {
        // A aba é aberta já no clique, antes da chamada à função, para o navegador não bloquear como pop-up.
        const aba = window.open("", "_blank");
        container.querySelectorAll("button").forEach((b) => (b.disabled = true));
        botao.textContent = "Abrindo o Mercado Pago…";
        try {
          const resposta = await chamarMercadoPago(botao.dataset.acao);
          if (!resposta?.url) throw new Error("O Mercado Pago não devolveu o link de pagamento.");
          if (aba) {
            aba.opener = null;
            aba.location.href = resposta.url;
            aguardarConfirmacao(desenhar);
          } else {
            window.location.assign(resposta.url);
          }
        } catch (error) {
          aba?.close();
          toast(error.message || "Não foi possível concluir agora.", "err");
          desenhar();
        }
      };
    });
    const cancelar = container.querySelector("[data-cancelar]");
    if (cancelar) {
      cancelar.onclick = () => {
        cancelar.outerHTML = `<div class="row gap"><button class="btn small danger" data-confirmar-cancelamento>Confirmar cancelamento</button><button class="btn small ghost" data-desistir>Voltar</button></div>`;
        container.querySelector("[data-desistir]").onclick = desenhar;
        container.querySelector("[data-confirmar-cancelamento]").onclick = async (event) => {
          event.target.disabled = true;
          try {
            await chamarMercadoPago("cancelar_debito");
            await recarregarAssinatura();
            toast("Débito automático cancelado.");
          } catch (error) {
            toast(error.message || "Não foi possível cancelar agora.", "err");
          }
          desenhar();
        };
      };
    }
  };
  const sair = aoMudarAssinatura(() => (container.isConnected ? desenhar() : sair()));
  desenhar();
}

// ---------------------------------------------------------------- CONFIGURAÇÕES
/** Bloco "Plano e cobrança" de Configurações: pagamento + histórico. */
export async function montarCobranca(container, { podeGerenciarDebito }) {
  if (!container) return;
  const assinatura = estado.assinatura;
  if (!assinatura) { container.innerHTML = ""; return; }
  if (!assinatura.ativa) {
    container.innerHTML = `<div class="card"><div class="card-head"><div><h3>Plano e cobrança</h3><p class="muted small">Assinatura sem custo.</p></div><span class="tag ok">Ativa</span></div></div>`;
    return;
  }
  container.innerHTML = `<div id="cobrancaPagamento"></div><div class="card" id="cobrancaHistorico"><div class="card-head"><div><h3>Pagamentos</h3><p class="muted small">Histórico das mensalidades do NexWash.</p></div></div><div class="loading">Carregando…</div></div>`;
  montarCartaoPagamento($("#cobrancaPagamento", container), { podeGerenciarDebito });

  const historico = $("#cobrancaHistorico", container);
  const desenhar = async () => {
    if (!historico.isConnected) return;
    const { data, error } = await db.supabase
      .from("faturas_assinatura")
      .select("id, competencia, valor, status, data_vencimento, data_pagamento, origem, forma_pagamento, nota_fiscal_numero, nota_fiscal_url")
      .eq("account_id", estado.accountId)
      .order("competencia", { ascending: false });
    const corpo = historico.querySelector(".loading, .table-wrap, .empty");
    if (error) { corpo.outerHTML = `<div class="empty small">Não foi possível carregar os pagamentos agora.</div>`; return; }
    const linhas = linhasHistorico(estado.assinatura ?? assinatura, (data ?? []).map((f) => ({ ...f, valor: Number(f.valor) })));
    corpo.outerHTML = !linhas.length ? `<div class="empty small">Nenhum pagamento registrado ainda.</div>` : `
      <div class="table-wrap"><table>
        <thead><tr><th>Competência</th><th>Vencimento</th><th>Valor</th><th>Situação</th><th>Pagamento</th></tr></thead>
        <tbody>${linhas.map((linha) => {
          const status = STATUS_FATURA[linha.status] ?? STATUS_FATURA.pendente;
          const tag = status.tom === "success" ? "ok" : status.tom === "danger" ? "danger" : status.tom === "warning" ? "warn" : "";
          const pagamento = linha.emAberto
            ? (linha.status === "pendente" && estado.assinatura?.mp_preapproval_status === "authorized" ? "Cobrança automática" : "—")
            : `${formatarData(linha.data_pagamento)} · ${descreverOrigem(linha)}${linha.nota_fiscal_url ? ` · <a class="assinatura-link" href="${esc(linha.nota_fiscal_url)}" target="_blank" rel="noreferrer">NF</a>` : ""}`;
          return `<tr><td class="assinatura-competencia">${esc(formatarCompetencia(linha.competencia))}</td><td>${esc(formatarData(linha.data_vencimento))}</td><td>${esc(formatarMoeda(linha.valor))}</td><td><span class="tag ${tag}">${esc(status.label)}</span></td><td class="small">${linha.emAberto ? esc(pagamento) : pagamento}</td></tr>`;
        }).join("")}</tbody>
      </table></div>`;
  };
  const sair = aoMudarAssinatura(() => (historico.isConnected ? void desenhar() : sair()));
  await desenhar();

  // Voltando do Mercado Pago (back_url): avisa e passa a acompanhar a confirmação.
  const params = new URLSearchParams(location.search);
  const retorno = params.get("pagamento") || params.get("debito");
  if (retorno) {
    history.replaceState(null, "", `${location.pathname}${location.hash}`);
    if (retorno === "falhou") toast("O pagamento não foi concluído. Tente novamente.", "err");
    else {
      toast(retorno === "pendente" ? "Pagamento em processamento. A confirmação aparece aqui sozinha." : "Recebemos o retorno do Mercado Pago. Confirmando…");
      void recarregarAssinatura();
    }
  }
}
