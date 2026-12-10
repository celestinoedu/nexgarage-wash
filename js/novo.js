// Fluxo "Novo Registro" — particular (busca por placa) ou parceiro.
import * as db from "./db.js?v=2.2.10";
import { $, $$, money, esc, toast, openModal } from "./ui.js?v=2.2.0";
import { businessDate } from "./partner-reminders.mjs";
import { usesLegacyServiceSplit } from "./rateio.mjs?v=2.3.2";

function proximoOS(ats) {
  let max = 0;
  ats.forEach((a) => {
    const m = /OS0*(\d+)/i.exec(a.os_numero || "");
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return "OS" + String(max + 1).padStart(3, "0");
}

// Na visão consolidada o usuário escolhe a loja do registro; na visão por loja
// o destino é implícito e o campo não aparece.
function lojaCampoHTML() {
  if (!db.access.isConsolidated()) return "";
  const atual = db.access.writeStoreId();
  return `<label>Loja do registro
    <select id="lojaRegistro">
      ${db.access.knownStores().map((loja) => `<option value="${esc(loja.id)}" ${loja.id === atual ? "selected" : ""}>${esc(loja.name)}</option>`).join("")}
    </select></label>`;
}

export async function renderNovoRegistro({ onSaved } = {}) {
  let [cli, parc, servCat, ats] = await Promise.all([
    db.clientes.list(),
    db.parceiros.list(),
    db.servicos.list(),
    db.atendimentos.list(),
  ]);
  // A numeração de OS é por loja: na visão consolidada a lista traz todas as
  // lojas, então o próximo número sai só dos atendimentos da loja escolhida.
  const osDaLoja = (lojaId) =>
    proximoOS(lojaId ? ats.filter((a) => a.store_id === lojaId) : ats);
  const lojaAtual = () => (db.access.isConsolidated() ? db.access.writeStoreId() : null);
  const osNum = osDaLoja(lojaAtual());

  // Estado do registro em construção
  const st = {
    tipo: "PARTICULAR",
    cliente_id: null,
    carro_id: null,
    parceiro_id: null,
    novoCliente: null, // {nome, telefone, base_antiga}
    veiculo: "",
    placa: "",
    base_antiga: false,
    itens: [], // {nome, valor, desconto}
  };

  const { card, close } = openModal(`Novo Registro · ${osNum}`, body(), { wide: true });
  let searchRevision = 0;

  // Trocar a loja no formulário troca a numeração exibida no título.
  const lojaSelect = $("#lojaRegistro", card);
  if (lojaSelect) {
    lojaSelect.onchange = async () => {
      const titulo = document.querySelector("#modal-root .modal-head h3");
      if (titulo) titulo.textContent = `Novo Registro · ${osDaLoja(lojaSelect.value)}`;
      $("#salvar", card).disabled = true;
      try {
        [cli, parc] = await Promise.all([db.clientes.list(lojaSelect.value), db.parceiros.list(lojaSelect.value)]);
        st.cliente_id = null; st.carro_id = null; st.parceiro_id = null; st.itens = []; st.placa = ""; st.veiculo = "";
        renderQuem(); renderServicos(); updateTotal();
      } catch (err) { toast(err.message, "err"); }
      finally { $("#salvar", card).disabled = false; }
    };
  }

  function body() {
    return `
      <div class="seg">
        <button class="seg-btn" data-tipo="PARTICULAR">🚗 Particular</button>
        <button class="seg-btn" data-tipo="PARCEIRO">🤝 Parceiro</button>
      </div>
      <div id="quem"></div>
      <hr/>
      <div id="servicos"></div>
      <hr/>
      <div class="form grid-form">
        ${lojaCampoHTML()}
        <label>Data<input id="data" type="date" value="${businessDate()}"/></label>
        <label>Forma de pagamento
          <select id="forma"><option>PIX</option><option>DINHEIRO</option><option>CARTAO</option></select></label>
        <label>Status
          <select id="status"><option value="PAGO">Pago</option><option value="PENDENTE" selected>Pendente</option></select></label>
        <label>Observações<input id="obs"/></label>
      </div>
      <div class="row between total-bar">
        <div>Total: <strong id="total">R$ 0,00</strong></div>
        <button class="btn primary" id="salvar">Salvar registro</button>
      </div>`;
  }

  function renderQuem() {
    $$("[data-tipo]", card).forEach((b) => b.classList.toggle("active", b.dataset.tipo === st.tipo));
    const host = $("#quem", card);
    if (st.tipo === "PARTICULAR") {
      host.innerHTML = `
        <div class="form">
          <label>Placa
            <div class="row gap">
              <input id="placa" placeholder="ABC1D23 — busca automática" style="text-transform:uppercase" autocomplete="off"/>
              <button class="btn" id="buscar" type="button">Buscar</button>
            </div>
          </label>
          <div id="placaResult"></div>
        </div>`;
      const inp = $("#placa", card);
      $("#buscar", card).onclick = buscarPlaca;
      inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); buscarPlaca(); } };
      // busca automática ao digitar (a partir de 4 caracteres)
      let deb;
      inp.oninput = () => {
        clearTimeout(deb);
        searchRevision++;
        st.cliente_id = null; st.carro_id = null; st.veiculo = "";
        const v = inp.value.trim();
        if (v.length < 4) { $("#placaResult", card).innerHTML = ""; return; }
        deb = setTimeout(buscarPlaca, 450);
      };
    } else {
      const targetId = lojaSelect?.value || db.access.writeStoreId();
      const targetAccount = db.access.knownStores().find((s) => s.id === targetId)?.account_id;
      const opts = parc.filter((p) => p.store_id === targetId || (p.show_all_stores && p.account_id === targetAccount)).map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join("");
      host.innerHTML = `
        <div class="grid-form form">
          <label>Parceiro
            <select id="parceiro"><option value="">Selecione…</option>${opts}<option value="__novo">+ Novo parceiro…</option></select></label>
          <label>Veículo<input id="pveiculo" placeholder="Onix, Palio…"/></label>
          <label>Placa (opcional)<input id="pplaca" style="text-transform:uppercase"/></label>
          <label class="check"><input type="checkbox" id="sharePartner" checked/> Mostrar novo parceiro em todas as lojas</label>
        </div>
        <div id="parcInfo" class="muted small"></div>`;
      const atualizaParc = (id) => {
        const p = parc.find((x) => x.id === id);
        st.parceiro_id = id || null;
        st.base_antiga = !!p?.base_antiga;
        updatePartnerSplit();
      };
      $("#parceiro", card).onchange = async (e) => {
        if (e.target.value === "__novo") {
          const nome = prompt("Nome do novo parceiro:");
          if (nome) {
            const base = usesLegacyServiceSplit(true, $("#data", card).value || businessDate())
              && confirm("Esse parceiro era da base antiga (40/60 até novembro de 2026)?");
            const p = await db.access.runInStore(lojaSelect?.value || null, () => db.parceiros.create({ nome, base_antiga: base, show_all_stores: $("#sharePartner", card).checked }));
            parc.push(p);
            renderQuem();
            $("#parceiro", card).value = p.id;
            atualizaParc(p.id);
          } else { e.target.value = ""; }
        } else { atualizaParc(e.target.value); }
      };
    }
  }

  function updatePartnerSplit() {
    const info = $("#parcInfo", card);
    if (!info) return;
    const historical = usesLegacyServiceSplit(st.base_antiga, $("#data", card).value || businessDate());
    info.textContent = st.parceiro_id ? `Divisão: ${historical ? "40/60" : "50/50"}` : "";
  }

  async function buscarPlaca() {
    const revision = ++searchRevision;
    const placa = $("#placa", card).value.trim();
    if (!placa) return;
    st.placa = placa.toUpperCase();
    const target = lojaSelect?.value || db.access.writeStoreId();
    st.cliente_id = null; st.carro_id = null;
    const found = await db.carros.byPlaca(placa, target);
    const outdated = () => revision !== searchRevision || !$("#placa", card) || $("#placa", card).value.trim() !== placa || (lojaSelect?.value || db.access.writeStoreId()) !== target;
    if (outdated()) return;
    const res = $("#placaResult", card);
    if (found && found.length) {
      const c = found[0];
      const cliente = c.clientes || {};
      st.cliente_id = c.cliente_id;
      st.base_antiga = !!cliente.base_antiga;
      const selecionarCarro = (carro) => {
        st.carro_id = carro.id;
        st.veiculo = carro.veiculo || "";
        st.placa = (carro.placa || "").toUpperCase();
      };
      selecionarCarro(c);
      // busca todos os carros do cliente para permitir escolher o certo
      const carros = await db.carros.byCliente(c.cliente_id, target);
      if (outdated()) return;
      const desenhaCarros = () =>
        carros
          .map((x) => `<button type="button" class="chip ${x.id === st.carro_id ? "active" : ""}" data-carro="${x.id}">
            ${esc(x.placa)}${x.veiculo ? " · " + esc(x.veiculo) : ""}</button>`)
          .join("");
      res.innerHTML = `<div class="found">
        ✓ <strong>${esc(cliente.nome || "Cliente")}</strong>
        ${cliente.base_antiga ? '<span class="tag yuri">base antiga</span>' : ""}
        <br><small class="muted">${esc(cliente.telefone || "sem telefone")}</small>
        ${carros.length > 1 ? `<div class="muted small" style="margin-top:8px">Carro do atendimento:</div>` : ""}
        <div class="chips" id="carrosCli" style="margin-top:6px">${desenhaCarros()}</div>
      </div>`;
      const wireCarros = () =>
        $$("[data-carro]", res).forEach((b) => (b.onclick = () => {
          selecionarCarro(carros.find((x) => x.id === b.dataset.carro));
          $("#carrosCli", res).innerHTML = desenhaCarros();
          wireCarros();
        }));
      wireCarros();
    } else {
      st.carro_id = null;
      st.cliente_id = null;
      const targetClients = await db.clientes.list(target);
      if (outdated()) return;
      const opts = targetClients.map((x) => `<option value="${x.id}">${esc(x.nome)}</option>`).join("");
      res.innerHTML = `
        <div class="notfound">Placa não cadastrada. Escolha:</div>
        <div class="seg small">
          <button class="seg-btn active" data-novo="existente">Cliente existente</button>
          <button class="seg-btn" data-novo="novo">Novo cliente</button>
        </div>
        <label class="check"><input type="checkbox" id="shareVehicle" checked/> Mostrar em todas as lojas</label>
        <div id="novoCadastro" class="form">
          <label>Cliente<select id="selCliente"><option value="">Selecione…</option>${opts}</select></label>
          <label>Veículo desta placa<input id="nveiculo" placeholder="HRV, Civic…"/></label>
        </div>`;
      let modo = "existente";
      const drawCadastro = () => {
        const h = $("#novoCadastro", card);
        if (modo === "existente") {
          h.innerHTML = `
            <label>Cliente<select id="selCliente"><option value="">Selecione…</option>${opts}</select></label>
            <label>Veículo desta placa<input id="nveiculo" placeholder="HRV, Civic…"/></label>`;
          $("#selCliente", card).onchange = (e) => {
            st.cliente_id = e.target.value || null;
            const c = cli.find((x) => x.id === st.cliente_id);
            st.base_antiga = !!c?.base_antiga;
            st.novoCliente = null;
          };
        } else {
          h.innerHTML = `
            <div class="grid-form">
              <label>Nome<input id="nnome" placeholder="Nome do cliente"/></label>
              <label>Telefone<input id="ntel" placeholder="11999998888"/></label>
            </div>
            <label class="check"><input type="checkbox" id="nbase"/> Base antiga (tag Yuri → Rennan 40% / Yuri 60%)</label>
            <label>Veículo desta placa<input id="nveiculo" placeholder="HRV, Civic…"/></label>`;
          st.cliente_id = null;
        }
      };
      drawCadastro();
      $$("[data-novo]", res).forEach((b) => (b.onclick = () => {
        modo = b.dataset.novo;
        $$("[data-novo]", res).forEach((x) => x.classList.toggle("active", x === b));
        drawCadastro();
      }));
    }
  }

  function renderServicos() {
    const host = $("#servicos", card);
    const chips = servCat
      .filter((s) => s.ativo !== false && s.store_id === (lojaSelect?.value || db.access.writeStoreId()))
      .map((s) => `<button class="chip" type="button" data-serv="${esc(s.nome)}" data-preco="${s.preco_base || 0}">${esc(s.nome)} · ${money(s.preco_base)}</button>`)
      .join("");
    host.innerHTML = `
      <h4 class="sec-title">Serviços</h4>
      <div class="chips">${chips}</div>
      <div class="row gap" style="margin:8px 0">
        <input id="servLivre" placeholder="Outro serviço (texto livre)"/>
        <input id="servLivreV" type="number" step="0.01" placeholder="Valor" style="max-width:110px"/>
        <button class="btn small" id="addLivre" type="button">Add</button>
      </div>
      <div id="itens" class="list"></div>`;
    $$("[data-serv]", host).forEach((b) => (b.onclick = () => {
      st.itens.push({ nome: b.dataset.serv, valor: Number(b.dataset.preco || 0), desconto: 0 });
      drawItens();
    }));
    $("#addLivre", host).onclick = () => {
      const nome = $("#servLivre", host).value.trim();
      if (!nome) return;
      st.itens.push({ nome, valor: Number($("#servLivreV", host).value || 0), desconto: 0 });
      $("#servLivre", host).value = ""; $("#servLivreV", host).value = "";
      drawItens();
    };
    drawItens();
  }

  function drawItens() {
    const host = $("#itens", card);
    host.innerHTML = st.itens.length
      ? st.itens
          .map(
            (it, i) => `<div class="list-row">
        <span><strong>${esc(it.nome)}</strong><br><small class="muted">Líquido: ${money(Math.max(0, Number(it.valor || 0) - Number(it.desconto || 0)))}</small></span>
        <div class="row gap service-values">
          <label>Valor<input type="number" min="0" step="0.01" value="${it.valor}" data-val="${i}"/></label>
          <label>Desconto<input type="number" min="0" step="0.01" value="${it.desconto || 0}" data-desc="${i}"/></label>
          <button class="btn small ghost" data-rm="${i}">✕</button>
        </div></div>`
          )
          .join("")
      : `<div class="empty small">Nenhum serviço adicionado.</div>`;
    $$("[data-val]", host).forEach((inp) => (inp.oninput = () => { st.itens[inp.dataset.val].valor = Number(inp.value || 0); updateTotal(); }));
    $$("[data-desc]", host).forEach((inp) => (inp.oninput = () => {
      const it = st.itens[inp.dataset.desc];
      it.desconto = Math.min(Number(it.valor || 0), Math.max(0, Number(inp.value || 0)));
      updateTotal();
    }));
    $$("[data-rm]", host).forEach((b) => (b.onclick = () => { st.itens.splice(Number(b.dataset.rm), 1); drawItens(); }));
    updateTotal();
  }

  function total() { return st.itens.reduce((s, it) => s + Math.max(0, Number(it.valor || 0) - Number(it.desconto || 0)), 0); }
  function updateTotal() {
    const desc = st.itens.reduce((s, it) => s + Math.min(Number(it.valor || 0), Number(it.desconto || 0)), 0);
    $("#total", card).innerHTML = `${money(total())}${desc ? `<small class="discount-total">desconto ${money(desc)}</small>` : ""}`;
  }

  async function salvar() {
    // O seletor de loja define onde cliente, carro, atendimento e lançamento
    // financeiro deste registro serão gravados, sem alterar o filtro das telas.
    const button = $("#salvar", card);
    if (button.disabled) return;
    button.disabled = true;
    try {
      const savedOrder = await db.access.runInStore(lojaSelect?.value || null, gravar);
      if (savedOrder) {
        onSaved?.();
      }
    }
    finally { button.disabled = false; }
  }

  async function gravar() {
    try {
      if (!st.itens.length) return toast("Adicione ao menos um serviço.", "err");
      // Resolve cliente / carro / parceiro
      if (st.tipo === "PARTICULAR") {
        const veicInput = $("#nveiculo", card);
        const veic = veicInput ? veicInput.value.trim() : st.veiculo;
        if (!st.cliente_id && $("#nnome", card)) {
          // novo cliente
          const nome = $("#nnome", card).value.trim();
          if (!nome) return toast("Informe o nome do cliente.", "err");
          const novo = await db.clientes.create({
            nome,
            telefone: $("#ntel", card)?.value.trim() || null,
            base_antiga: !!$("#nbase", card)?.checked,
          });
          st.cliente_id = novo.id;
          st.base_antiga = !!novo.base_antiga;
        }
        if (!st.cliente_id) return toast("Busque a placa ou selecione/cadastre o cliente.", "err");
        // cria carro se a placa não existia ainda
        if (!st.carro_id && st.placa) {
          const carro = await db.carros.create({ cliente_id: st.cliente_id, placa: st.placa, veiculo: veic, show_all_stores: $("#shareVehicle", card)?.checked !== false });
          st.carro_id = carro.id;
          st.veiculo = veic;
        } else if (veic) {
          st.veiculo = veic;
        }
      } else {
        if (!st.parceiro_id) return toast("Selecione o parceiro.", "err");
        st.veiculo = $("#pveiculo", card)?.value.trim() || "";
        st.placa = $("#pplaca", card)?.value.trim().toUpperCase() || "";
        // st.base_antiga já vem do parceiro selecionado (atualizaParc)
      }

      if (!st.itens.length) return toast("Adicione ao menos um serviço.", "err");

      const status = $("#status", card).value;
      const data = $("#data", card).value || businessDate();
      const forma = $("#forma", card).value;
      const obs = $("#obs", card).value.trim();
      const itensServicos = st.itens.map((i) => ({
        nome: i.nome,
        valor: Math.max(0, Number(i.valor || 0)),
        desconto: Math.min(Math.max(0, Number(i.valor || 0)), Math.max(0, Number(i.desconto || 0))),
      }));
      const servicosTxt = itensServicos.map((i) => i.desconto ? `${i.nome} (desc. ${money(i.desconto)})` : i.nome).join(" + ");
      const valor = itensServicos.reduce((s, i) => s + i.valor - i.desconto, 0);
      const desconto = itensServicos.reduce((s, i) => s + i.desconto, 0);

      const savedOrder = await db.atendimentos.create({
        // Recalculado agora, já dentro da loja de destino.
        os_numero: osDaLoja(lojaAtual()),
        data,
        tipo: st.tipo,
        cliente_id: st.tipo === "PARTICULAR" ? st.cliente_id : null,
        parceiro_id: st.tipo === "PARCEIRO" ? st.parceiro_id : null,
        carro_id: st.tipo === "PARTICULAR" ? st.carro_id : null,
        veiculo: st.veiculo,
        placa: st.placa,
        servicos: servicosTxt,
        itens_servicos: itensServicos,
        desconto,
        valor,
        forma_pgto: forma,
        status_pg: status,
        data_pg: status === "PAGO" ? data : null,
        base_antiga: st.base_antiga,
        observacoes: obs,
      });

      // A entrada financeira dos atendimentos pagos é criada atomicamente
      // pela função create_legacy_atendimento no Supabase.
      toast("Registro salvo!");
      close();
      return savedOrder;
    } catch (err) {
      console.error(err);
      toast(err.message || "Erro ao salvar.", "err");
    }
  }

  // wire-up
  $$("[data-tipo]", card).forEach((b) => (b.onclick = () => {
    searchRevision++; st.cliente_id = null; st.carro_id = null; st.parceiro_id = null; st.placa = ""; st.veiculo = "";
    st.tipo = b.dataset.tipo; renderQuem();
  }));
  $("#salvar", card).onclick = salvar;
  $("#data", card).onchange = updatePartnerSplit;
  renderQuem();
  renderServicos();
}
