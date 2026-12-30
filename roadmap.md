# Roadmap — correção webhook retirada (03/09/2026)

## Entrar com São Francisco (10/11/2026)
- [x] Adicionar botão OIDC e retorno público com sessão validada, sem alterar preços; apresentação desktop/mobile e cancelamento conferidos
- [ ] Ativar OIDC nas configurações de autenticação — depende do usuário salvar o novo segredo; consulta em 10/11 retornou provedor não encontrado
- [ ] Testar consentimento e retorno com cliente São Francisco — depende da ativação e de sessão de cliente no provedor

- [ ] 1. "Reenviar último" só aceita pedido comprovadamente de retirada (mesma regra do webhook)
- [ ] 2. Não apagar webhooks antigos (manter até o fim)
- [ ] 3. Criar 1 webhook manual de teste (orders/create) — usuário, no painel Shopify
- [ ] 4. Atualizar SHOPIFY_WEBHOOK_SECRET (formulário seguro)
- [ ] 5. Pedido controlado: HMAC valid, 200, Meta ok, código gravado
- [ ] 6. Criar demais tópicos (fulfillments/create, line_items_prepared_for_pickup)
- [ ] 7. Remover assinaturas antigas via API + fulfillments/update
- [ ] 8. Sem monitor permanente; sem segredo em log
- [ ] 9. Registrar resultado/IDs/rollback (docs/)
- [ ] #1123: confirmar entrega, remover "Codigo de retirada" preservando demais, avisar operação

## Checkout — escopos de estoque Shopify (11/09/2026)

- [x] Registrar falha técnica de permissão no administrativo sem expor detalhes ao cliente
- [x] Manter bloqueio de venda quando o estoque não puder ser confirmado
- [x] Publicar `checkout-prepare` e confirmar versão `2026-09-11.1`
- [x] Incluir `read_products` e `read_inventory` no app Shopify e reinstalar
- [x] Confirmar que o token gerenciado de produção foi renovado e pertence ao app TudoPraPet Clube
- [ ] Confirmar em produção a criação do Draft Order (leitura de produto e estoque já validada)

## Assinante custo + 6% (28/09/2026)
- [x] subscriberPriceFromCost: 1,125 → 1,06 (+ teste)
- [x] Recalcular subscriber_prices no banco
- [x] Publicar admin-olist-cost-sync

## Conta de teste (09/10/2026)
- [x] Excluir pedido de teste #1236 (Olist pedido 209 cancelado + conta estornada; NF-e 000139 fica como "Rejeitada" na Olist — descarte manual; Shopify voided; sessão/cobrança canceladas no banco)
- [x] Criar conta de teste separada: teste@tudoprapet.com.br (franqueada, CNPJ fictício 99.999.999/0001-91, IE isenta, prazo 7 dias, limite R$ 5.000, login confirmado)

## Em andamento (30/12/2026)
- [x] Correção urgente sameTwinItems: SKU ausente, quantidades inválidas e listas vazias rejeitados; 59 testes de estoque e 6 de cópias passaram, tipos OK; somente olist-reconcile-franchise publicada e versão 2026-12-30.3 confirmada sem executar cancelamentos nem alterar chaves.
- [x] Preço de venda site → Olist: testes e tsc fechados; envio ligado em produção pelo usuário.
- [x] Estoque Olist = Shopify: migration, getOlistStock, stock-audit, regras da cópia de franquia, correção na Shopify, Admin > Estoque, testes, AGENTS.md e docs. Site não publicado.
- [ ] Estoque — pendências de backend para a tela (não criadas a pedido): total de produtos da leitura completa ("X de N"); motivo da última rodada (olist_sync_state não é legível pelo admin).

## Preço de plano automático (30/12/2026) — tudo desligado, site não publicado
- [ ] Parte 1 (servidor): migração (olist_plan_settings, olist_oauth_*, olist_plan_push, olist_plan_list_backup, olist_cost_diffs, cron do custo), olist-oauth, olist-cost-watch, olist-plan-push, ordem venda → plano → estoque, testes
- [ ] Parte 2 (próxima mensagem do usuário): tela, envio na hora, documentação; subir FUNCTIONS_VERSION quando a varredura de estoque terminar
- [ ] Dono digita OLIST_V3_CLIENT_ID e OLIST_V3_CLIENT_SECRET e conecta a conta; rodar list_probe antes de escolher list_write_mode
- [ ] Regra nova do plano por grupo (30/12, dono): ração custo+10%, medicamento custo+40%, resto nunca recalculado. Tabela subscriber_plan_groups (nasce vazia), racao_percent/medicamento_percent em olist_plan_settings, uma função só de margem usada em applyProductCost, derivedPricesFromCost, simulação do admin-olist-catalog, reprice de admin-subscriber-margins, olist-plan.ts, gatilho e preparePlanItem; cost-watch em `show` registra o plano que sairia; testes; docs/olist-custos.md e AGENTS.md; FUNCTIONS_VERSION
