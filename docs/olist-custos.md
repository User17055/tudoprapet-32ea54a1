# Custos e preços pela Olist

A Olist alimenta o site (mão única), com **uma exceção**: o preço de venda do
cliente comum, que o site envia para a Olist pela fila descrita em
"Preço de venda: site → Olist". Custo, listas 1871/1872, estoque, pedidos, notas
e cobranças continuam sem nenhuma gravação do site na Olist.

## Regra comercial

- custo: `preco_custo` da Olist, gravado em `product_costs` (com histórico);
- A franquia usa a lista Franqueados (1872). Sem referência, a aplicação propõe o custo.
- O Clube usa a lista Plano São Francisco (1871). Sem referência, a aplicação propõe o custo mais a margem de categoria (5% para ração).
- A venda efetiva usa o promocional ou o preço normal da Olist. Quando difere do valor do site, a confirmação grava o Valor do Cliente. A edição manual da coluna Shopify atualiza o preço-base na Shopify.
  Com o envio automático para a Olist **ligado**, a aplicação deixa de copiar a venda da Olist para o Valor do Cliente (o preço de venda passa a ser do site) e a prévia diz isso.
- O checkout e o recálculo de margens preservam os preços explícitos. Uma nova aplicação confirmada pode substituir um ajuste manual.

O SKU da variante na Shopify precisa ser igual ao código do produto na Olist
(sem espaços nas pontas, maiúsculas e minúsculas tanto faz, zero à esquerda conta).
Custo vazio ou zero na Olist não é gravado.

## Tela Admin > Valores

1. **Ler catálogo da Olist**: baixa o catálogo inteiro (`produtos.pesquisa`, 100
   por página, ~8 chamadas) e as listas de preço com as exceções (~15 chamadas)
   para tabelas de retrato só de admin. Não altera nada no site nem na Olist.
   Cada pedido à função faz uma chamada só; como a leitura inteira passa do
   limite por minuto das automações, a tela espera o tempo devolvido e continua
   sozinha (1 a 2 minutos no total).
2. Filtrar e selecionar (caixinha por linha, a página ou todos os filtrados): por
   categoria, marca, diferença com a Olist, sem SKU, não conferido há N dias,
   alterado desde uma data.
3. **Simular e atualizar pela Olist**: mostra quantos custos, franquias e
   assinantes mudam e quem passa a ficar bloqueado; só grava ao confirmar.
   SKU fora do catálogo lido pode ser consultado 1 a 1 pelo caminho antigo.

O botão com seta em cada linha continua consultando aquele SKU direto na Olist.

A prévia mostra cada SKU apto e a origem dos preços. O preço efetivo de uma lista é o promocional
da exceção do produto (ou o preço da exceção); sem exceção, o preço de venda com
o acréscimo/desconto da lista.

Datas: "alterado em" muda só quando o valor muda (gatilhos no banco, valem para
todo caminho que grava); "conferido" é a última leitura daquele custo na Olist.

## Configuração

O token fica só como secret das Edge Functions (`OLIST_API_TOKEN`), nunca no
`.env` do Vite. As funções `admin-olist-catalog` e `admin-olist-cost-sync` sobem
quando o Lovable publica; confira com `bash scripts/check-deploy.sh admin-olist-catalog`.

A API tem limite de chamadas por minuto compartilhado com o checkout
(`claim_olist_api_call`); a leitura do catálogo usa prioridade de segundo plano.

## Preço de venda: site → Olist

Entregue **desligado** (30/12/2026). Nada é enviado até alguém ligar uma chave
ou aprovar um item.

- Preço do site do cliente comum = `customer_prices.price` da variante; sem
  linha, o preço da variante na Shopify. Quem manda é o site.
- A Olist recebe só o campo "preço de venda" (`produto.atualizar.precos`, sem
  `preco_promocional`). Só `supabase/functions/olist-price-push` chama
  `updateOlistSalePrice`.

### Chaves (`olist_price_settings`, uma linha)

| Coluna | Padrão | Efeito |
| --- | --- | --- |
| `auto_enabled` | `false` | Ligada: mudança de Valor do Cliente (gatilho) e de preço-base sem Valor do Cliente (`admin-variant-price`) cria `pending`, e a rodada envia os `pending`. Desligada: o gatilho não cria nada (não acumula fila). |
| `max_auto_change_percent` | `10` | Mudança automática maior que isto vai para revisão. |
| `audit_enabled` | `false` | Ligada: sobrando espaço na rodada, confere até 5 variantes vendidas a cliente comum (as conferidas há mais tempo) e registra a diferença em `olist_price_audit`. Nunca grava preço. |

Só o service role grava nessas tabelas; admin só lê. Para ligar:
`update public.olist_price_settings set auto_enabled = true, updated_at = now() where id;`

### Fila (`olist_price_push`)

Estados: `check` → `checked` (só leitura); `pending`/`approved` → `processing`
→ `done`, `review` ou `error`; `undone` = recusado, substituído ou ignorado.
No máximo uma linha aberta por variante; a mudança nova substitui a aberta.

Antes de gravar, sempre na hora, a rodada relê o site e a Olist:

- já igual: `done` ("já estava igual"), sem gravar;
- `expected_site_price`/`expected_olist_price` diferente do lido: `review`;
- SKU vazio, não achado, repetido na Shopify ou na Olist, ou código da Olist
  diferente do SKU: `review`;
- produto que não é de cliente comum (`product_audience` fora de
  `ambos`/`cliente`, ou sem linha): `review` se aprovado; ignorado se `pending`;
- preço igual ou abaixo do maior custo conhecido (site ou Olist): `review`,
  inclusive aprovado;
- preço promocional ativo na Olist: `review`;
- `pending` com mudança acima do limite: `review`.

`olist_price_before` é salvo antes do envio; depois a Olist é relida e
`olist_price_after` salvo; se não bater, `error`. Erro de rede depois do envio:
relê antes de tentar de novo; no máximo 3 tentativas. Até 10 linhas por rodada;
limite de chamadas cheio: para e continua na próxima.

### Quando roda

No fim da rotina de 10 minutos, depois das tarefas de pedido
(`olist-sales-sync` dispara `olist-price-push` de forma isolada). Para uma
rodada na hora: `select public.invoke_olist_price_push();`.

### Admin > Valores, cartão "Preço para a Olist"

Mostra o estado das chaves, os itens em revisão e com erro, as diferenças da
conferência e os últimos enviados. Aprovar envia o que está na tela (se o site
ou a Olist mudar antes, volta para revisão). "Voltar ao preço anterior" envia o
`olist_price_before` de um envio feito: é a única exceção à regra de usar o
preço do site, e a conferência não reapresenta essa diferença até o preço do
site mudar de novo.
