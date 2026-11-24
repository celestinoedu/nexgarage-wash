import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { contarParcelasEmAberto, hojeLocal, mp, requiredEnv } from '../_shared/mercadopago.ts'

// Chamada pelo app (usuário logado, legado ou versão nova) para:
//  - pagar: gera o link do Checkout Pro com as mensalidades em aberto;
//  - ativar_debito: gera o link para cadastrar o cartão no débito automático;
//  - cancelar_debito: encerra o débito automático.
// Quem dá baixa é sempre o webhook, depois de o Mercado Pago confirmar.
// Mesma mecânica do NexLab, por conta (account) em vez de empresa.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

type Acao = 'pagar' | 'ativar_debito' | 'cancelar_debito'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class ErroCliente extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405)

  try {
    const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
    if (!token) throw new ErroCliente('Sessão inválida. Entre novamente.', 401)

    const supabase = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: authData, error: authError } = await supabase.auth.getUser(token)
    if (authError || !authData.user?.email) throw new ErroCliente('Sessão inválida. Entre novamente.', 401)
    const user = authData.user

    const { acao, account_id: accountId, versao } = await request.json() as { acao?: Acao; account_id?: string; versao?: 'legado' | 'nova' }
    if (!accountId || !UUID.test(accountId)) throw new ErroCliente('Conta inválida.')

    // Mesmo critério de public.is_account_user: vínculo com a conta ou com uma loja dela.
    const [{ data: vinculoConta }, { data: lojasConta }] = await Promise.all([
      supabase.from('account_memberships').select('role').eq('account_id', accountId).eq('user_id', user.id).eq('active', true).maybeSingle(),
      supabase.from('stores').select('id').eq('account_id', accountId).eq('active', true),
    ])
    let membro = Boolean(vinculoConta)
    if (!membro && lojasConta?.length) {
      const { data: vinculoLoja } = await supabase.from('store_memberships').select('store_id')
        .eq('user_id', user.id).eq('active', true).in('store_id', lojasConta.map((loja) => loja.id)).limit(1)
      membro = Boolean(vinculoLoja?.length)
    }
    if (!membro) throw new ErroCliente('Usuário sem acesso a esta conta do NexWash.', 403)
    const administrador = vinculoConta?.role === 'owner' || vinculoConta?.role === 'admin'

    const [{ data: conta }, { data: negocio }, { data: assinatura }] = await Promise.all([
      supabase.from('accounts').select('id, name').eq('id', accountId).single(),
      supabase.from('business_profiles').select('trade_name').eq('account_id', accountId).maybeSingle(),
      supabase.from('assinaturas')
        .select('valor_mensal, proximo_vencimento, dia_vencimento, ativa, mp_preapproval_id, mp_preapproval_status')
        .eq('account_id', accountId)
        .maybeSingle(),
    ])
    if (!conta) throw new ErroCliente('Conta não encontrada.', 404)
    if (!assinatura?.ativa) throw new ErroCliente('Não há mensalidade ativa para esta conta.')
    const nome = negocio?.trade_name?.trim() || conta.name

    // Volta para a tela de cobrança da versão que o cliente está usando.
    const appUrl = requiredEnv('NEXWASH_APP_URL').replace(/\/$/, '')
    const retorno = (parametro: string) => versao === 'nova'
      ? `${appUrl}/app/settings/?${parametro}#cobranca`
      : `${appUrl}/?${parametro}#configuracoes`
    const valor = Number(assinatura.valor_mensal)
    if (!(valor > 0)) throw new ErroCliente('A mensalidade ainda não tem valor definido. Fale com a Lotus.')

    if (acao === 'pagar') {
      const parcelas = contarParcelasEmAberto(assinatura.proximo_vencimento, assinatura.dia_vencimento)
      const competencia = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(`${assinatura.proximo_vencimento}T00:00:00Z`))
      const preferencia = await mp<{ init_point: string }>('/checkout/preferences', {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
        body: {
          items: [{
            id: 'nexwash-mensalidade',
            title: parcelas > 1 ? `NexWash — ${parcelas} mensalidades em aberto` : `NexWash — mensalidade de ${competencia}`,
            description: nome,
            quantity: parcelas,
            unit_price: valor,
            currency_id: 'BRL',
          }],
          payer: { email: user.email },
          // Formato lido pelo webhook: nexwash:<account_id>:<parcelas>
          external_reference: `nexwash:${accountId}:${parcelas}`,
          back_urls: {
            success: retorno('pagamento=aprovado'),
            pending: retorno('pagamento=pendente'),
            failure: retorno('pagamento=falhou'),
          },
          auto_return: 'approved',
          statement_descriptor: 'NEXWASH',
        },
      })
      return json({ url: preferencia.init_point })
    }

    if ((acao === 'ativar_debito' || acao === 'cancelar_debito') && !administrador) {
      throw new ErroCliente('Somente o proprietário ou administrador da conta pode alterar o débito automático.', 403)
    }

    if (acao === 'ativar_debito') {
      if (assinatura.mp_preapproval_status === 'authorized') throw new ErroCliente('O débito automático já está ativo.', 409)
      // Uma tentativa anterior não concluída é descartada antes de abrir outra.
      if (assinatura.mp_preapproval_id && assinatura.mp_preapproval_status === 'pending') {
        await mp(`/preapproval/${assinatura.mp_preapproval_id}`, { method: 'PUT', body: { status: 'cancelled' } }).catch(() => {})
      }
      // Em dia: a primeira cobrança cai no próximo vencimento. Em atraso: cobra já.
      const inicio = assinatura.proximo_vencimento > hojeLocal() ? `${assinatura.proximo_vencimento}T12:00:00.000-03:00` : undefined
      const preapproval = await mp<{ id: string; init_point: string; status: string }>('/preapproval', {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
        body: {
          reason: `NexWash — mensalidade ${nome}`.slice(0, 120),
          external_reference: `nexwash-assinatura:${accountId}`,
          payer_email: user.email,
          back_url: retorno('debito=retorno'),
          status: 'pending',
          auto_recurring: {
            frequency: 1,
            frequency_type: 'months',
            transaction_amount: valor,
            currency_id: 'BRL',
            ...(inicio ? { start_date: inicio } : {}),
          },
        },
      })
      const { error } = await supabase.from('assinaturas')
        .update({ mp_preapproval_id: preapproval.id, mp_preapproval_status: preapproval.status ?? 'pending' })
        .eq('account_id', accountId)
      if (error) throw error
      return json({ url: preapproval.init_point })
    }

    if (acao === 'cancelar_debito') {
      if (!assinatura.mp_preapproval_id) throw new ErroCliente('Não há débito automático para cancelar.')
      await mp(`/preapproval/${assinatura.mp_preapproval_id}`, { method: 'PUT', body: { status: 'cancelled' } })
      const { error } = await supabase.from('assinaturas').update({ mp_preapproval_status: 'cancelled' }).eq('account_id', accountId)
      if (error) throw error
      return json({ ok: true })
    }

    throw new ErroCliente('Ação inválida.')
  } catch (error) {
    if (error instanceof ErroCliente) return json({ error: error.message }, error.status)
    console.error('[mercadopago-pagamento]', error)
    return json({ error: 'Não foi possível falar com o Mercado Pago agora. Tente novamente em instantes.' }, 500)
  }
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}
