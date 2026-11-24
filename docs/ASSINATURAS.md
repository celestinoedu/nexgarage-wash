# Mensalidade do NexWash — avisos, bloqueio e Mercado Pago

Mesma mecânica do NexLab (`NexLab/docs/painel-admin.md` e `NexLab/docs/mercado-pago.md`), por **conta**, nas duas versões (legado e nova).

Condição atual: **R$ 100,00 por mês, vencimento todo dia 25**, primeiro vencimento em 25/11/2026.

## O que o cliente vê

| Situação | Quando | Nas duas versões |
|---|---|---|
| Em dia | faltam mais dias que o prazo de aviso | nada |
| Vence em breve | faltam de 0 até N dias (padrão 5) | pop-up 1× por dia + tarja amarela no rodapé |
| Em atraso | passou do vencimento, dentro da tolerância | pop-up 1× por dia + tarja vermelha com contagem para o bloqueio |
| Bloqueado | atraso maior que a tolerância (padrão 5 dias) | só a tela "Acesso suspenso" com o pagamento |
| Não pagante / sem configuração | parceria, cortesia ou ainda não configurado | nada |

Todos os usuários da conta veem os avisos, inclusive quem só tem acesso a uma loja. O pagamento fica em **Configurações** (legado: card "Mensalidade NexWash" no topo; versão nova: aba **Plano e cobrança**). O pop-up e a tarja levam até ele. Com débito automático ativo, só o atraso gera aviso. Os avisos somem sozinhos quando o pagamento é confirmado: o app consulta a assinatura a cada 15 minutos, ao voltar para a aba e a cada 5 segundos enquanto o Mercado Pago está aberto.

O bloqueio é aplicado **no banco**: as funções de permissão (`has_store_access`, `can_operate_store`, `can_manage_store`, `can_manage_finance`, `can_operate_account`, `is_account_admin`) passam a negar acesso. Por isso ele vale também para chamadas diretas à API. Continuam liberados a lista de lojas, os dados da conta, a assinatura e o histórico de pagamentos, que são o que a tela de pagamento usa. Os dados não são apagados.

## Painel da Lotus

Endereço: `https://nexwash.lotusnegocios.com/app/admin/` (também aparece no menu da conta da versão nova como **Painel administrativo** para quem tem acesso).

- **Configurar / Editar**: valor, próximo vencimento, aviso, tolerância antes do bloqueio e tipo (pagante ou não pagante). Conta nova já vem com R$ 100,00 e o próximo dia 25.
- **Registrar pagamento**: baixa manual (transferência, dinheiro). Avança o vencimento um mês, mantendo o dia contratado.
- **Desfazer último pagamento** (dentro de Editar): corrige baixa feita por engano.

A proteção está nas funções `admin_*` do banco, que recusam quem não está em `platform_admins`.

## Ativação (uma vez)

Ordem segura. O frontend já publicado funciona sem a migration: sem a tabela, nenhum aviso aparece.

1. **Backup** do banco do NexWash (`docs/MIGRACAO-SEGURA.md`).
2. SQL Editor do **projeto NexWash** (nunca o do NexLab): rode `supabase/diagnostico_assinaturas.sql` e guarde o resultado.
3. Rode `supabase/nexwash_assinaturas.sql`. Ela é reexecutável e tem uma trava: se alguma função de permissão em produção estiver diferente da esperada, aborta **sem alterar nada** e diz qual. Nesse caso, mande o resultado do passo 2 para revisão.
4. Libere o painel para a sua conta de login do NexWash:

   ```sql
   insert into public.platform_admins (user_id)
   select id from auth.users where email = 'SEU_EMAIL_DE_LOGIN'
   on conflict do nothing;
   ```

5. Programe a mensalidade: rode `supabase/nexwash_assinaturas_programar.sql` (R$ 100, dia 25, primeiro vencimento 25/11/2026). Ele mostra a conferência no final.
6. Rode de novo o diagnóstico: a primeira consulta deve dar `true` em tudo.

Para revogar o painel: `delete from public.platform_admins where user_id = '...';`.

## Mercado Pago

O cliente paga na conta PJ da **Lotus Negócios LTDA**, por Pix, cartão ou boleto (Checkout Pro), ou ativa o débito automático no cartão. A baixa é automática pelo webhook.

O NexWash usa uma **aplicação própria** no Mercado Pago, separada da do NexLab, porque cada aplicação tem um único endereço de webhook. Os pagamentos levam a referência `nexwash:<conta>`, e cada webhook ignora os pagamentos do outro produto.

### 1. Aplicação

1. Com a conta **PJ da Lotus**, em <https://www.mercadopago.com.br/developers/panel/app>, clique em **Criar aplicação**. Nome "NexWash", tipo **Pagamentos online**, produto **Checkout Pro**.
2. Em **Credenciais de produção**, copie o **Access Token** (`APP_USR-...`). Não cole em conversas, e-mails ou no código.

### 2. Webhook

1. Abra **Webhooks → Configurar notificações → Modo produção**.
2. Em URL, informe `https://ftttoojxlvrimlzgrmrl.supabase.co/functions/v1/mercadopago-webhook`.
3. Nos eventos, marque **Pagamentos** e **Planos e assinaturas**. Salve e copie a **Assinatura secreta**.

### 3. Secrets (Supabase do NexWash → Edge Functions → Secrets)

| Nome | Valor |
|---|---|
| `MP_ACCESS_TOKEN` | Access Token de produção da aplicação NexWash |
| `MP_WEBHOOK_SECRET` | Assinatura secreta do webhook |
| `NEXWASH_APP_URL` | `https://nexwash.lotusnegocios.com` |

### 4. Publicar as funções (na pasta do NexWash)

```bash
npx supabase functions deploy mercadopago-pagamento --project-ref ftttoojxlvrimlzgrmrl
npx supabase functions deploy mercadopago-webhook --no-verify-jwt --project-ref ftttoojxlvrimlzgrmrl
```

O `--no-verify-jwt` é obrigatório no webhook: quem chama é o Mercado Pago. A segurança vem da assinatura secreta e de sempre reconsultar o pagamento na API.

### 5. Testar

1. No painel de Webhooks, use **Simular notificação**. Em Edge Functions → `mercadopago-webhook` → Logs, a resposta deve ser 200.
2. Pague a mensalidade com Pix pela tela do cliente. Em segundos, o histórico mostra "Mercado Pago (Pix)" e o vencimento avança para 25/12.
3. Se for só um teste, use **Desfazer último pagamento** no painel. O estorno do valor é feito no próprio Mercado Pago.

## Situações especiais

- **Mudança de preço com débito automático ativo**: o valor no cartão não muda sozinho. O painel avisa. Peça ao cliente para cancelar e ativar de novo.
- **Cartão recusado**: a mensalidade fica em atraso, o cliente vê o aviso e pode pagar por "Pagar agora".
- **Mais prazo para alguém**: aumente a tolerância daquele cliente no painel.
- **Notificação perdida**: o Mercado Pago reenvia quando o webhook responde erro. Se um pagamento aprovado não aparecer, registre-o manualmente.

## Peças

| Arquivo | Papel |
|---|---|
| `supabase/nexwash_assinaturas.sql` | tabelas, bloqueio nas permissões, baixa e funções do painel |
| `supabase/nexwash_assinaturas_programar.sql` | programa R$ 100 / dia 25 nas contas existentes |
| `supabase/diagnostico_assinaturas.sql` | conferência somente leitura |
| `supabase/functions/mercadopago-*` | link de pagamento, débito automático e webhook |
| `js/assinatura.mjs` | regras (situação, bloqueio, parcelas, textos), usadas pelas duas versões |
| `js/assinatura-ui.js` | aviso, tela suspensa e pagamento no legado |
| `src/components/assinatura/*`, `src/app/admin/` | aviso, pagamento, Plano e cobrança e painel na versão nova |
| `scripts/check-assinaturas.mjs` | `npm run test:assinaturas` (PostgreSQL descartável, sem produção) |
