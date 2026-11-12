// Confere que as listas do legado trazem o histórico inteiro, em páginas,
// mesmo quando o servidor corta cada resposta (max_rows do PostgREST).
import assert from "node:assert/strict";
import { register } from "node:module";

const MAX_ROWS = 1000;
const TOTAL = 2345;
const calls = [];

// Cliente Supabase falso: cada consulta registra os métodos encadeados e
// responde como o PostgREST, nunca devolvendo mais que MAX_ROWS linhas.
globalThis.__fakeCreateClient = () => {
  const builder = (source) => {
    const chain = [];
    const q = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve, reject) => {
            calls.push({ source, chain });
            const range = chain.find((c) => c.method === "range");
            if (chain.some((c) => c.method === "limit")) return reject(new Error(`${source}: limit fixo`));
            if (!chain.some((c) => c.method === "order")) return reject(new Error(`${source}: sem ordenação`));
            const from = range ? range.args[0] : 0;
            const to = Math.min(range ? range.args[1] : Infinity, from + MAX_ROWS - 1, TOTAL - 1);
            const data = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({ id: `${source}-${from + i}`, store_id: "loja-a" }));
            resolve({ data, error: null });
          };
        }
        return (...args) => { chain.push({ method: prop, args }); return q; };
      },
    });
    return q;
  };
  return { from: (table) => builder(table), rpc: (fn) => builder(fn), auth: {} };
};

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier.startsWith("https://esm.sh/@supabase/")) return { url: "fake:supabase", shortCircuit: true };
    return next(specifier, context);
  }
  export async function load(url, context, next) {
    if (url === "fake:supabase") return { format: "module", source: "export const createClient = (...a) => globalThis.__fakeCreateClient(...a);", shortCircuit: true };
    return next(url, context);
  }
`));

const storage = new Map();
globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) };
globalThis.window = { LAVA_CONFIG: { SUPABASE_URL: "http://fake", SUPABASE_ANON_KEY: "fake" } };

const db = await import("../js/db.js");
db.access.setActiveStore({ id: "loja-a", account_id: "conta-a" });

const listas = {
  atendimentos: () => db.atendimentos.list(),
  "atendimentos por parceiro": () => db.atendimentos.byParceiro("p1"),
  financeiro: () => db.financeiro.list(),
  agenda: () => db.agenda.list(),
  presenca: () => db.presenca.list(),
  vales: () => db.vales.list(),
  "vales por funcionário": () => db.vales.byFuncionario("f1"),
  clientes: () => db.clientes.list(),
  carros: () => db.carros.list(),
  parceiros: () => db.parceiros.list(),
  funcionarios: () => db.funcionarios.list(),
  servicos: () => db.servicos.list(),
};

for (const [nome, carregar] of Object.entries(listas)) {
  const rows = await carregar();
  assert.equal(rows.length, TOTAL, `${nome}: ${rows.length} de ${TOTAL} linhas`);
  assert.equal(new Set(rows.map((r) => r.id)).size, TOTAL, `${nome}: linhas repetidas`);
}
// Toda página desempata pelo id, para nada pular ou repetir entre páginas.
for (const { source, chain } of calls) {
  const orders = chain.filter((c) => c.method === "order").map((c) => c.args[0]);
  assert.equal(orders.at(-1), "id", `${source}: última ordenação deveria ser id (${orders.join(", ")})`);
}

console.log(`OK: ${Object.keys(listas).length} listas do legado carregam ${TOTAL} linhas com o servidor limitado a ${MAX_ROWS}.`);
