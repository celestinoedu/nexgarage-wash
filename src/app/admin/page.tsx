"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  LoaderCircle,
  LogOut,
  Pencil,
  Search,
  Settings2,
  ShieldAlert,
  Undo2,
  Wallet,
  X,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { NexWashLogo } from "@/components/NexWashLogo";
import {
  DIA_VENCIMENTO_PADRAO,
  SITUACAO_LABEL,
  calcularBloqueio,
  calcularSituacao,
  descreverOrigem,
  descreverPrazo,
  diasAte,
  formatarCompetencia,
  formatarData,
  formatarMoeda,
  hojeLocal,
  parcelasEmAberto,
  proximoVencimentoApos,
  proximoVencimentoNoDia,
  type SituacaoAssinatura,
  type Tom,
} from "@/lib/assinatura";
import { supabase } from "@/lib/supabase";

/** Valor padrão sugerido para uma conta nova (pode ser alterado no formulário). */
const VALOR_PADRAO = 100;

type ContaAdmin = {
  account_id: string;
  nome: string;
  email: string | null;
  telefone: string | null;
  criada_em: string;
  lojas: number;
  usuarios_ativos: number;
  valor_mensal: number | null;
  proximo_vencimento: string | null;
  dia_vencimento: number | null;
  dias_aviso: number | null;
  ativa: boolean | null;
  ultimo_pagamento: string | null;
  debito_automatico: string | null;
  dias_tolerancia: number | null;
  motivo_nao_pagante: string | null;
};

type PagamentoAdmin = {
  id: string;
  competencia: string;
  valor: number;
  data_vencimento: string;
  data_pagamento: string;
  origem: "manual" | "mercadopago";
  forma_pagamento: string | null;
};

type Categoria = "atrasada" | "vence_em_breve" | "em_dia" | "nao_pagante" | "sem_configuracao";
type Filtro = "todos" | Categoria;

const FILTROS: { valor: Filtro; label: string }[] = [
  { valor: "todos", label: "Todos" },
  { valor: "atrasada", label: "Em atraso" },
  { valor: "vence_em_breve", label: "Vencem em breve" },
  { valor: "em_dia", label: "Em dia" },
  { valor: "nao_pagante", label: "Não pagantes" },
  { valor: "sem_configuracao", label: "Sem configuração" },
];

const ORDEM: Record<Categoria, number> = { atrasada: 0, vence_em_breve: 1, em_dia: 2, sem_configuracao: 3, nao_pagante: 4 };

const TOM: Record<Tom | "info", string> = {
  success: "bg-emerald-50 text-emerald-700",
  warning: "bg-amber-50 text-amber-800",
  danger: "bg-rose-50 text-rose-700",
  neutral: "bg-slate-100 text-slate-600",
  info: "bg-wash-50 text-wash-800",
};

function categorizar(item: ContaAdmin, hoje: string): Categoria {
  if (!item.proximo_vencimento) return "sem_configuracao";
  if (!item.ativa) return "nao_pagante";
  return calcularSituacao(item, hoje) as Categoria;
}

function erroAmigavel(error: { message?: string; code?: string }): string {
  if (error.code === "42501") return "Sua conta não tem acesso à administração do NexWash.";
  if (error.code === "P0001" && error.message) return error.message;
  if (error.code === "PGRST202") return "O painel ainda não foi ativado no banco (supabase/nexwash_assinaturas.sql).";
  return "Não foi possível concluir agora. Tente novamente.";
}

/**
 * Painel central da Lotus: mensalidade de cada conta NexWash. Fica fora do
 * AppShell — a conta da Lotus não precisa ter loja. A proteção real está nas
 * funções `admin_*` do banco.
 */
export default function AdminPage() {
  const router = useRouter();
  const { configured, loading, user, signOut } = useAuth();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [contas, setContas] = useState<ContaAdmin[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [busca, setBusca] = useState("");
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [pagandoId, setPagandoId] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const hoje = hojeLocal();

  useEffect(() => {
    if (configured && !loading && !user) router.replace("/login");
  }, [configured, loading, router, user]);

  const carregar = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.rpc("admin_listar_assinaturas");
    if (error) {
      setErro(erroAmigavel(error));
      setContas([]);
      return;
    }
    setErro(null);
    setContas(
      ((data ?? []) as ContaAdmin[]).map((item) => ({
        ...item,
        lojas: Number(item.lojas),
        usuarios_ativos: Number(item.usuarios_ativos),
        valor_mensal: item.valor_mensal === null ? null : Number(item.valor_mensal),
      })),
    );
  }, []);

  useEffect(() => {
    if (!supabase || !user) return;
    let ativo = true;
    void supabase.rpc("is_platform_admin").then(({ data }) => {
      if (!ativo) return;
      setIsAdmin(data === true);
      if (data === true) void carregar();
    });
    return () => { ativo = false; };
  }, [carregar, user]);

  const linhas = useMemo(
    () =>
      (contas ?? [])
        .map((item) => ({ item, situacao: calcularSituacao(item, hoje), categoria: categorizar(item, hoje), bloqueada: calcularBloqueio(item, hoje).bloqueada }))
        .sort((a, b) =>
          ORDEM[a.categoria] - ORDEM[b.categoria]
          || (a.item.proximo_vencimento ?? "").localeCompare(b.item.proximo_vencimento ?? "")
          || a.item.nome.localeCompare(b.item.nome, "pt-BR")),
    [contas, hoje],
  );

  async function sair() {
    await signOut();
    router.replace("/login");
  }

  if (!configured) {
    return <Centro><p className="text-sm text-slate-500">Painel indisponível no modo de prévia local.</p></Centro>;
  }
  if (loading || !user || isAdmin === null) {
    return <Centro><LoaderCircle className="animate-spin text-wash-700" size={28} /></Centro>;
  }
  if (!isAdmin) {
    // Mostra qual conta está logada: um redirecionamento silencioso parecia "link quebrado".
    return (
      <Centro>
        <section className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl border border-line bg-white p-6 text-center shadow-soft">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-amber-50 text-amber-700"><ShieldAlert size={22} /></span>
          <div>
            <h1 className="text-lg font-extrabold text-ink">Painel restrito à Lotus</h1>
            <p className="mt-1 text-sm text-slate-500">
              Você está conectado como <strong className="text-slate-700">{user.email}</strong>, que não tem acesso ao painel administrativo.
            </p>
          </div>
          <div className="flex w-full flex-col gap-2">
            <button onClick={() => void sair()} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-wash-700 text-sm font-extrabold text-white"><LogOut size={17} />Sair e entrar com outra conta</button>
            <Link href="/dashboard" className="flex min-h-11 items-center justify-center rounded-xl border border-line text-sm font-bold text-slate-700">Voltar ao app</Link>
          </div>
        </section>
      </Centro>
    );
  }

  const contagem = (categoria: Categoria) => linhas.filter((linha) => linha.categoria === categoria).length;
  const atrasadas = linhas.filter((linha) => linha.categoria === "atrasada");
  const bloqueadas = atrasadas.filter((linha) => linha.bloqueada).length;
  const cobradas = linhas.filter((linha) => ["atrasada", "vence_em_breve", "em_dia"].includes(linha.categoria));
  const receitaMensal = cobradas.reduce((total, linha) => total + (linha.item.valor_mensal ?? 0), 0);
  const valorEmAtraso = atrasadas.reduce(
    (total, linha) => total + (linha.item.valor_mensal ?? 0) * parcelasEmAberto(linha.item, hoje).filter((parcela) => parcela.atrasada).length,
    0,
  );
  const termo = busca.trim().toLocaleLowerCase("pt-BR");
  const visiveis = linhas.filter(({ item, categoria }) =>
    (filtro === "todos" || categoria === filtro)
    && (!termo || item.nome.toLocaleLowerCase("pt-BR").includes(termo) || (item.email ?? "").toLowerCase().includes(termo)));
  const editando = contas?.find((item) => item.account_id === editandoId) ?? null;
  const pagando = contas?.find((item) => item.account_id === pagandoId) ?? null;

  return (
    <div className="min-h-screen bg-wash-50/60">
      <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-line/80 bg-white/90 px-4 backdrop-blur-xl lg:px-8">
        <div className="flex items-center gap-3">
          <NexWashLogo />
          <span className="rounded-full bg-wash-100 px-2.5 py-1 text-xs font-extrabold text-wash-800">Administração</span>
        </div>
        <div className="flex items-center gap-1">
          <Link href="/dashboard" className="flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-bold text-slate-600 hover:bg-slate-50"><ArrowLeft size={17} /><span className="hidden sm:inline">Voltar ao app</span></Link>
          <button onClick={() => void sair()} className="flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-bold text-slate-600 hover:bg-slate-50"><LogOut size={17} /><span className="hidden sm:inline">Sair</span></button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 lg:p-8">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-wash-700">Painel da Lotus</p>
          <h1 className="mt-1 text-2xl font-extrabold tracking-[-0.035em] text-ink">Assinaturas</h1>
          <p className="mt-1 text-sm text-slate-500">Vencimentos e pagamentos das mensalidades dos clientes NexWash.</p>
        </div>

        {mensagem ? (
          <p className="flex items-center justify-between gap-3 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">
            {mensagem}<button onClick={() => setMensagem(null)} aria-label="Fechar"><X size={16} /></button>
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Indicador icon={AlertTriangle} tom="danger" titulo="Em atraso" valor={String(atrasadas.length)} detalhe={atrasadas.length ? `${formatarMoeda(valorEmAtraso)} em aberto${bloqueadas ? ` · ${bloqueadas} bloqueado${bloqueadas > 1 ? "s" : ""}` : ""}` : "Nenhum cliente"} />
          <Indicador icon={CalendarClock} tom="warning" titulo="Vencem em breve" valor={String(contagem("vence_em_breve"))} detalhe="Dentro do prazo de aviso" />
          <Indicador icon={CheckCircle2} tom="success" titulo="Em dia" valor={String(contagem("em_dia"))} detalhe={`${plural(cobradas.length, "pagante")} · ${plural(contagem("nao_pagante"), "não pagante")}`} />
          <Indicador icon={Wallet} tom="info" titulo="Receita mensal" valor={formatarMoeda(receitaMensal)} detalhe="Soma das mensalidades dos pagantes" />
        </div>

        <section className="rounded-2xl border border-line bg-white shadow-soft">
          <div className="flex flex-col gap-3 border-b border-line p-4 md:flex-row md:items-center md:justify-between">
            <div className="-mx-1 flex gap-1 overflow-x-auto px-1">
              {FILTROS.map(({ valor, label }) => {
                const total = valor === "todos" ? linhas.length : contagem(valor);
                return (
                  <button
                    key={valor}
                    type="button"
                    onClick={() => setFiltro(valor)}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-bold transition ${filtro === valor ? "bg-wash-700 text-white" : "text-slate-600 hover:bg-slate-100"}`}
                  >
                    {label} <span className={filtro === valor ? "text-wash-100" : "text-slate-400"}>{total}</span>
                  </button>
                );
              })}
            </div>
            <label className="relative md:w-64">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input value={busca} onChange={(event) => setBusca(event.target.value)} placeholder="Buscar cliente" aria-label="Buscar cliente" className="min-h-10 w-full rounded-xl border border-line pl-9 pr-3 text-sm outline-none focus:border-wash-500" />
            </label>
          </div>

          {contas === null ? (
            <div className="flex justify-center py-16"><LoaderCircle className="animate-spin text-wash-700" size={24} /></div>
          ) : erro ? (
            <p className="px-6 py-12 text-center text-sm text-slate-500">{erro}</p>
          ) : !visiveis.length ? (
            <p className="px-6 py-12 text-center text-sm text-slate-400">Nenhum cliente nesta lista.</p>
          ) : (
            <ul className="divide-y divide-line">
              {visiveis.map(({ item, situacao, categoria, bloqueada }) => (
                <li key={item.account_id} className="grid gap-3 p-4 md:grid-cols-[minmax(0,1.6fr)_0.8fr_1fr_0.9fr_auto] md:items-center md:px-5">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-bold text-slate-800">
                      <span className="truncate">{item.nome}</span>
                      {item.debito_automatico === "authorized" ? <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${TOM.info}`} title="Paga por débito automático no cartão (Mercado Pago)"><CreditCard size={12} />Débito automático</span> : null}
                    </p>
                    <p className="text-xs text-slate-400">{[item.email, plural(item.lojas, "loja"), plural(item.usuarios_ativos, "usuário")].filter(Boolean).join(" · ")}</p>
                    {categoria === "nao_pagante" && item.motivo_nao_pagante ? <p className="text-xs text-wash-700">{item.motivo_nao_pagante}</p> : null}
                  </div>
                  <p className="text-sm font-bold text-slate-700">
                    {categoria === "nao_pagante" ? "Isento" : item.valor_mensal != null && categoria !== "sem_configuracao" ? `${formatarMoeda(item.valor_mensal)}/mês` : "—"}
                  </p>
                  <div className="text-sm">
                    {categoria === "nao_pagante" || !item.proximo_vencimento ? <span className="text-slate-400">—</span> : <Vencimento item={item} situacao={situacao} hoje={hoje} />}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SituacaoBadge categoria={categoria} bloqueada={bloqueada} />
                    {item.ultimo_pagamento ? <span className="text-xs text-slate-400">pago {formatarData(item.ultimo_pagamento)}</span> : null}
                  </div>
                  <Acoes item={item} situacao={situacao} onEditar={() => setEditandoId(item.account_id)} onPagar={() => setPagandoId(item.account_id)} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {editando ? (
        <AssinaturaDialog
          key={editando.account_id}
          item={editando}
          onClose={() => setEditandoId(null)}
          onSaved={(texto) => { setMensagem(texto); void carregar(); }}
        />
      ) : null}
      {pagando ? (
        <RegistrarPagamentoDialog
          key={pagando.account_id}
          item={pagando}
          onClose={() => setPagandoId(null)}
          onSaved={(texto) => { setMensagem(texto); void carregar(); }}
        />
      ) : null}
    </div>
  );
}

function Centro({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-screen place-items-center bg-wash-50 p-4">{children}</div>;
}

function Indicador({ icon: Icon, tom, titulo, valor, detalhe }: { icon: React.ElementType; tom: keyof typeof TOM; titulo: string; valor: string; detalhe: string }) {
  return (
    <article className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4 shadow-soft">
      <div className="flex items-center gap-2.5">
        <span className={`grid h-8 w-8 place-items-center rounded-lg ${TOM[tom]}`}><Icon size={16} /></span>
        <span className="text-sm font-bold text-slate-500">{titulo}</span>
      </div>
      <div>
        <p className="text-2xl font-extrabold tracking-[-0.03em] text-ink">{valor}</p>
        <p className="mt-0.5 text-xs text-slate-400">{detalhe}</p>
      </div>
    </article>
  );
}

function SituacaoBadge({ categoria, bloqueada }: { categoria: Categoria; bloqueada: boolean }) {
  const { label, tom } =
    categoria === "atrasada" && bloqueada ? { label: "Bloqueado", tom: "danger" as const }
    : categoria === "nao_pagante" ? { label: "Não pagante", tom: "info" as const }
    : categoria === "sem_configuracao" ? { label: "Sem configuração", tom: "neutral" as const }
    : SITUACAO_LABEL[categoria];
  return <span className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${TOM[tom]}`}>{label}</span>;
}

function Vencimento({ item, situacao, hoje }: { item: ContaAdmin; situacao: SituacaoAssinatura; hoje: string }) {
  if (!item.proximo_vencimento) return null;
  const vencidas = parcelasEmAberto(item, hoje).filter((parcela) => parcela.atrasada).length;
  const prazo = vencidas > 1 ? `${vencidas} mensalidades em aberto` : descreverPrazo(diasAte(item.proximo_vencimento, hoje));
  return (
    <span className="flex items-baseline gap-2 md:flex-col md:gap-0">
      <span className="font-bold text-slate-700">{formatarData(item.proximo_vencimento)}</span>
      {situacao !== "sem_cobranca" ? (
        <span className={`text-xs ${situacao === "atrasada" ? "font-bold text-rose-600" : situacao === "vence_em_breve" ? "text-amber-700" : "text-slate-400"}`}>{prazo}</span>
      ) : null}
    </span>
  );
}

function Acoes({ item, situacao, onEditar, onPagar }: { item: ContaAdmin; situacao: SituacaoAssinatura; onEditar: () => void; onPagar: () => void }) {
  if (!item.proximo_vencimento) {
    return (
      <div className="flex md:justify-end">
        <button onClick={onEditar} className="flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-bold text-wash-800 hover:bg-wash-50"><Settings2 size={16} />Configurar assinatura</button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 md:justify-end">
      {situacao !== "sem_cobranca" ? (
        <button
          onClick={onPagar}
          className={`flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl px-3 text-sm font-bold md:flex-none ${situacao === "atrasada" ? "bg-wash-700 text-white hover:bg-wash-800" : "border border-line text-wash-800 hover:bg-wash-50"}`}
        >
          <CheckCircle2 size={16} />Registrar pagamento
        </button>
      ) : null}
      <button onClick={onEditar} title="Editar assinatura" aria-label={`Editar assinatura de ${item.nome}`} className="flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-bold text-slate-600 hover:bg-slate-50">
        <Pencil size={16} /><span className="md:sr-only">Editar</span>
      </button>
    </div>
  );
}

function Dialogo({ titulo, descricao, onClose, children }: { titulo: string; descricao?: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const aoTeclar = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <button className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm" onClick={onClose} aria-label="Fechar" />
      <div role="dialog" aria-modal="true" className="relative max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-white shadow-float">
        <div className="flex items-start justify-between gap-3 border-b border-line p-5">
          <div>
            <h2 className="text-lg font-extrabold text-ink">{titulo}</h2>
            {descricao ? <p className="text-sm text-slate-500">{descricao}</p> : null}
          </div>
          <button onClick={onClose} className="grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-50" aria-label="Fechar"><X size={18} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

const inputClass = "min-h-11 w-full rounded-xl border border-line px-3 text-sm outline-none focus:border-wash-500";
const labelClass = "grid gap-1.5 text-sm font-bold text-slate-700";

/** Configura a mensalidade de uma conta e mostra os pagamentos já registrados. */
function AssinaturaDialog({ item, onClose, onSaved }: { item: ContaAdmin; onClose: () => void; onSaved: (mensagem: string) => void }) {
  const configurada = item.proximo_vencimento != null;
  const naoPaganteAtual = item.ativa === false;
  const [valor, setValor] = useState(item.valor_mensal != null && !naoPaganteAtual && configurada ? item.valor_mensal.toFixed(2) : VALOR_PADRAO.toFixed(2));
  const [vencimento, setVencimento] = useState(item.proximo_vencimento && !naoPaganteAtual ? item.proximo_vencimento : proximoVencimentoNoDia(DIA_VENCIMENTO_PADRAO));
  const [diasAviso, setDiasAviso] = useState(String(item.dias_aviso ?? 5));
  // `ativa` no banco: true = pagante, false = não pagante (parceria/cortesia).
  const [pagante, setPagante] = useState(!naoPaganteAtual);
  const [diasTolerancia, setDiasTolerancia] = useState(String(item.dias_tolerancia ?? 5));
  const [motivo, setMotivo] = useState(item.motivo_nao_pagante ?? "");
  const [pagamentos, setPagamentos] = useState<PagamentoAdmin[] | null>(configurada ? null : []);
  const [confirmandoDesfazer, setConfirmandoDesfazer] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregarPagamentos = useCallback(async () => {
    if (!supabase || !configurada) return;
    const { data, error } = await supabase.rpc("admin_listar_pagamentos", { p_account_id: item.account_id });
    setPagamentos(error ? [] : ((data ?? []) as PagamentoAdmin[]).map((pagamento) => ({ ...pagamento, valor: Number(pagamento.valor) })));
  }, [configurada, item.account_id]);

  useEffect(() => {
    const timer = window.setTimeout(() => void carregarPagamentos(), 0);
    return () => window.clearTimeout(timer);
  }, [carregarPagamentos]);

  async function onSalvar(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setErro(null);
    const valorNumero = Number(valor.replace(",", "."));
    const diasNumero = Number(diasAviso);
    const toleranciaNumero = Number(diasTolerancia);
    if (pagante) {
      if (valor === "" || !Number.isFinite(valorNumero) || valorNumero < 0) return setErro("Informe o valor da mensalidade.");
      if (!vencimento) return setErro("Informe o próximo vencimento.");
      if (!Number.isInteger(diasNumero) || diasNumero < 0 || diasNumero > 30) return setErro("A antecedência do aviso deve ficar entre 0 e 30 dias.");
      if (!Number.isInteger(toleranciaNumero) || toleranciaNumero < 0 || toleranciaNumero > 60) return setErro("A tolerância antes do bloqueio deve ficar entre 0 e 60 dias.");
    }
    setSalvando(true);
    const { error } = await supabase.rpc(
      "admin_salvar_assinatura",
      pagante
        ? { p_account_id: item.account_id, p_valor_mensal: valorNumero, p_proximo_vencimento: vencimento, p_dias_aviso: diasNumero, p_ativa: true, p_dias_tolerancia: toleranciaNumero, p_motivo_nao_pagante: null }
        // Não pagante não usa valor nem vencimento; o banco exige uma data, então mantém a anterior (ou hoje).
        : { p_account_id: item.account_id, p_valor_mensal: 0, p_proximo_vencimento: item.proximo_vencimento ?? hojeLocal(), p_dias_aviso: item.dias_aviso ?? 5, p_ativa: false, p_dias_tolerancia: item.dias_tolerancia ?? 5, p_motivo_nao_pagante: motivo.trim() || null },
    );
    setSalvando(false);
    if (error) return setErro(erroAmigavel(error));
    onSaved(`Assinatura de ${item.nome} salva.`);
    onClose();
  }

  async function onDesfazer() {
    if (!supabase) return;
    setSalvando(true);
    const { data, error } = await supabase.rpc("admin_desfazer_ultimo_pagamento", { p_account_id: item.account_id });
    setSalvando(false);
    if (error) return setErro(erroAmigavel(error));
    setVencimento(String(data));
    setConfirmandoDesfazer(false);
    onSaved(`Pagamento desfeito. Vencimento de ${item.nome} voltou para ${formatarData(String(data))}.`);
    void carregarPagamentos();
  }

  const ultimoPagamento = pagamentos?.[0];
  const valorMudou = item.valor_mensal != null && Number(valor.replace(",", ".")) !== item.valor_mensal;

  return (
    <Dialogo titulo={configurada ? "Editar assinatura" : "Configurar assinatura"} descricao={item.nome} onClose={onClose}>
      <form onSubmit={onSalvar} className="grid gap-4 sm:grid-cols-2" noValidate>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2 text-sm font-bold text-slate-700">Tipo de assinatura</legend>
          <div className="grid grid-cols-2 gap-2">
            {[
              { valor: true, titulo: "Pagante", detalhe: "Mensalidade, avisos e bloqueio por atraso" },
              { valor: false, titulo: "Não pagante", detalhe: "Parceria ou cortesia: sem cobrança" },
            ].map((opcao) => (
              <label key={opcao.titulo} className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${pagante === opcao.valor ? "border-wash-500 bg-wash-50" : "border-line hover:bg-slate-50"}`}>
                <input type="radio" name="tipo_assinatura" className="mt-0.5 h-4 w-4 accent-sky-700" checked={pagante === opcao.valor} onChange={() => setPagante(opcao.valor)} />
                <span>
                  <span className="block text-sm font-bold text-slate-800">{opcao.titulo}</span>
                  <span className="block text-xs text-slate-500">{opcao.detalhe}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {!pagante ? (
          <label className={`${labelClass} sm:col-span-2`}>
            Motivo (opcional)
            <input className={inputClass} maxLength={120} value={motivo} onChange={(event) => setMotivo(event.target.value)} placeholder="Ex.: Parceria 100% OFF" />
            <span className="text-xs font-normal text-slate-400">Anotação interna, visível só no painel da Lotus. O cliente vê apenas “Assinatura sem custo”.</span>
          </label>
        ) : (
          <>
            <label className={labelClass}>
              Valor da mensalidade (R$)
              <input className={inputClass} type="number" step="0.01" min="0" inputMode="decimal" value={valor} onChange={(event) => setValor(event.target.value)} />
            </label>
            <label className={labelClass}>
              Próximo vencimento
              <input className={inputClass} type="date" value={vencimento} onChange={(event) => setVencimento(event.target.value)} />
            </label>
            <p className="-mt-2 text-xs text-slate-400 sm:col-span-2">Os vencimentos seguintes caem sempre no mesmo dia desta data (padrão NexWash: dia {DIA_VENCIMENTO_PADRAO}).</p>
            <label className={`${labelClass} sm:col-span-2`}>
              Avisar o cliente com quantos dias de antecedência
              <input className={`${inputClass} sm:w-32`} type="number" min="0" max="30" step="1" inputMode="numeric" value={diasAviso} onChange={(event) => setDiasAviso(event.target.value)} />
              <span className="text-xs font-normal text-slate-400">O pop-up e a tarja aparecem a partir desse prazo e continuam enquanto houver atraso.</span>
            </label>
            {item.debito_automatico === "authorized" && valorMudou ? (
              <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800 sm:col-span-2">
                Este cliente paga por débito automático. O novo valor não muda a cobrança já cadastrada no cartão: peça para ele cancelar e ativar de novo o débito automático em Configurações → Plano e cobrança.
              </p>
            ) : null}
            <label className={`${labelClass} sm:col-span-2`}>
              Bloquear o acesso após quantos dias de atraso
              <input className={`${inputClass} sm:w-32`} type="number" min="0" max="60" step="1" inputMode="numeric" value={diasTolerancia} onChange={(event) => setDiasTolerancia(event.target.value)} />
              <span className="text-xs font-normal text-slate-400">Padrão 5. Passado esse prazo sem pagamento, o cliente só consegue acessar a tela de pagamento, nas duas versões. O acesso volta assim que o pagamento é confirmado.</span>
            </label>
          </>
        )}

        {configurada ? (
          <div className="sm:col-span-2">
            <p className="text-sm font-bold text-slate-700">Pagamentos registrados</p>
            {pagamentos === null ? (
              <div className="flex justify-center py-4"><LoaderCircle className="animate-spin text-wash-700" size={18} /></div>
            ) : !pagamentos.length ? (
              <p className="mt-1 text-sm text-slate-400">Nenhum pagamento registrado ainda.</p>
            ) : (
              <ul className="mt-2 flex max-h-48 flex-col divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {pagamentos.map((pagamento) => (
                  <li key={pagamento.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block font-bold text-slate-700 first-letter:uppercase">{formatarCompetencia(pagamento.competencia)}</span>
                      <span className="block text-xs text-slate-400">Pago em {formatarData(pagamento.data_pagamento)} · {descreverOrigem(pagamento)}</span>
                    </span>
                    <span className="shrink-0 font-bold text-slate-700">{formatarMoeda(pagamento.valor)}</span>
                  </li>
                ))}
              </ul>
            )}
            {ultimoPagamento ? (
              confirmandoDesfazer ? (
                <div className="mt-2 flex flex-col gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">
                  <p>Remover o pagamento de <strong>{formatarCompetencia(ultimoPagamento.competencia)}</strong>? O vencimento volta para {formatarData(ultimoPagamento.data_vencimento)}.</p>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => void onDesfazer()} disabled={salvando} className="min-h-9 rounded-lg bg-rose-600 px-3 text-sm font-bold text-white disabled:opacity-60">Desfazer pagamento</button>
                    <button type="button" onClick={() => setConfirmandoDesfazer(false)} className="min-h-9 rounded-lg border border-line bg-white px-3 text-sm font-bold text-slate-700">Cancelar</button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmandoDesfazer(true)} className="mt-1 flex min-h-9 items-center gap-2 rounded-lg px-2 text-sm font-bold text-slate-500 hover:bg-slate-50">
                  <Undo2 size={15} />Desfazer último pagamento
                </button>
              )
            ) : null}
          </div>
        ) : null}

        {erro ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800 sm:col-span-2">{erro}</p> : null}

        <div className="mt-1 flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className="min-h-11 rounded-xl border border-line px-4 text-sm font-bold text-slate-700">Cancelar</button>
          <button type="submit" disabled={salvando} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-wash-700 px-4 text-sm font-extrabold text-white disabled:opacity-60">
            {salvando ? <LoaderCircle size={16} className="animate-spin" /> : null}Salvar
          </button>
        </div>
      </form>
    </Dialogo>
  );
}

/** Dá baixa no vencimento atual e avança a assinatura para o mês seguinte. */
function RegistrarPagamentoDialog({ item, onClose, onSaved }: { item: ContaAdmin; onClose: () => void; onSaved: (mensagem: string) => void }) {
  const [valor, setValor] = useState(item.valor_mensal != null ? item.valor_mensal.toFixed(2) : "");
  const [dataPagamento, setDataPagamento] = useState(hojeLocal());
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const vencimento = item.proximo_vencimento;
  const proximo = vencimento && item.dia_vencimento ? proximoVencimentoApos(vencimento, item.dia_vencimento) : null;

  async function onConfirmar(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    const valorNumero = Number(valor.replace(",", "."));
    if (valor === "" || !Number.isFinite(valorNumero) || valorNumero < 0) return setErro("Informe o valor pago.");
    if (!dataPagamento) return setErro("Informe a data do pagamento.");
    setSalvando(true);
    const { data, error } = await supabase.rpc("admin_registrar_pagamento", { p_account_id: item.account_id, p_valor: valorNumero, p_data_pagamento: dataPagamento });
    setSalvando(false);
    if (error) return setErro(erroAmigavel(error));
    onSaved(`Pagamento de ${item.nome} registrado. Próximo vencimento: ${formatarData(String(data))}.`);
    onClose();
  }

  return (
    <Dialogo
      titulo="Registrar pagamento"
      descricao={<>{item.nome}{vencimento ? <> · mensalidade de {formatarCompetencia(vencimento)} (vencimento {formatarData(vencimento)})</> : null}</>}
      onClose={onClose}
    >
      <form onSubmit={onConfirmar} className="flex flex-col gap-4" noValidate>
        <div className="grid grid-cols-2 gap-4">
          <label className={labelClass}>
            Valor pago (R$)
            <input className={inputClass} type="number" step="0.01" min="0" inputMode="decimal" value={valor} onChange={(event) => setValor(event.target.value)} />
          </label>
          <label className={labelClass}>
            Pago em
            <input className={inputClass} type="date" value={dataPagamento} onChange={(event) => setDataPagamento(event.target.value)} />
          </label>
        </div>
        {vencimento && proximo ? (
          <div className="flex items-center justify-center gap-3 rounded-xl bg-wash-50 p-3 text-sm text-wash-900">
            <span>Vencimento {formatarData(vencimento)}</span>
            <ArrowRight size={16} className="shrink-0" />
            <strong>{formatarData(proximo)}</strong>
          </div>
        ) : null}
        <p className="text-xs text-slate-400">O pagamento aparece no histórico do cliente em Plano e cobrança e os avisos passam a considerar o novo vencimento.</p>
        {erro ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{erro}</p> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className="min-h-11 rounded-xl border border-line px-4 text-sm font-bold text-slate-700">Cancelar</button>
          <button type="submit" disabled={salvando} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-wash-700 px-4 text-sm font-extrabold text-white disabled:opacity-60">
            {salvando ? <LoaderCircle size={16} className="animate-spin" /> : null}Confirmar pagamento
          </button>
        </div>
      </form>
    </Dialogo>
  );
}

const plural = (n: number, palavra: string) => `${n} ${palavra}${n === 1 ? "" : "s"}`;
