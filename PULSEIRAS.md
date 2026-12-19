# Plano — Pulseiras (saldo pré-pago, extra à parte)

Estado: **implementado** (API, ecrã `/pulseiras`, app `apps/pulseiras`).

Decisões por defeito, a confirmar: o saldo não expira; sem rede não se cobra (mostra erro, repetir não cobra duas vezes); pedidos com pulseira não vão para o ecrã de cozinha; a taxa de IVA incluída nos preços configura-se em Definições → Pulseiras.

Decisões tomadas:
- **Opção B**: o consumo é registado no RestoGest, não no Winrest.
- Pulseiras **QR reutilizáveis**.
- Vendido como **extra à parte**, fora dos planos STOCK e COMPLETO.
- **APK Android** para instalar nos telemóveis do staff.

## Como funciona

- A pulseira guarda só um **código QR aleatório**. O saldo e o nome do cliente ficam no servidor.
- **Entrada / caixa**: ler a pulseira, activá-la (nome e telefone opcionais) e carregar o saldo (numerário, TPA ou Multicaixa).
- **Bar / restaurante**: ler a pulseira, escolher os artigos (vêm das fichas técnicas, com preço) e confirmar. O saldo é descontado.
- **Saída**: libertar a pulseira, que fica livre para outro cliente. O saldo que sobra NÃO é devolvido (não há reembolsos, decisão do cliente a 2026-12-19). Em alternativa, o cliente fica com ela e usa o saldo noutro dia.
- **Pulseira perdida**: bloqueia-se e o saldo passa para uma nova.

## 1. Feature "extra"

- Nova feature `wristbands` em `packages/shared/src/features.ts`.
  - Fica fora do STOCK e do COMPLETO: `ADDON_FEATURES = ['wristbands']`, e o COMPLETO deixa de ser "todas as features".
  - A COMUNICA liga-a no Super Admin → Tenant → override da feature (já existe).
  - Em **Definições → Plano** aparece "Extra — contacte a COMUNICA".
- Novas permissões:
  - `wristbands.charge`: cobrar.
  - `wristbands.manage`: activar, carregar, libertar, transferir, anular e fechar o turno.
- Novo perfil base **Bar** (`wristbands.charge`). O perfil **Caixa** recebe as duas permissões.
- Uma migração SQL cria as permissões e os perfis nos tenants que já existem, como em `20261109213705_kitchen_permission`.

## 2. Base de dados

- **`Wristband`**: `code` (único por tenant), `status` (`FREE` / `ACTIVE` / `BLOCKED`), `holderName`, `phone`, `balance` (inteiro AOA), `activatedAt`.
- **`WristbandTx`**: registo imutável de movimentos.
  - Tipos: `TOPUP`, `CHARGE`, `VOID`, `TRANSFER`, `RELEASE` (libertada, saldo perdido) e `REFUND` (antigo, já não se cria).
  - Guarda `amount` com sinal (o efeito no saldo), `unitId`, `paymentMethodId?`, `clientRef?`, `items` (Json com os artigos do consumo), `voidedById?`, `userId`.
- Cobrança **sem saldo negativo**: um `updateMany where balance >= total` atómico. Assim, dois bares não gastam o mesmo saldo ao mesmo tempo.
- **Pedido repetido não cobra duas vezes**: `clientRef` é único por tenant. O telemóvel gera um id em cada cobrança e, se o pedido for repetido por causa da rede, devolve-se o movimento que já existe.

## 3. Vendas, stock e caixa (reutilizar o que já existe)

- **Cada consumo entra pelo mesmo circuito das vendas em tempo real do agente POS** (`ingestAgentSales` em `apps/api/src/modules/sales-import/agent.ts`).
  - `posName` "Pulseiras", um documento por consumo (`posDocId` = id do movimento), linhas com o código da ficha técnica.
  - O mapeamento em `PosItemMapping` é criado automaticamente.
  - Resultado: receita nos Resultados, `SALE_OUT` pelas fichas técnicas e a venda nos relatórios.
- A **anulação de um consumo** usa a lista `cancelled` do mesmo circuito, que gera linhas simétricas e o estorno de stock.
- Se o lançamento falhar depois da cobrança, repetir o pedido com o mesmo `clientRef` volta a correr o lançamento. Não há duplicados, porque o circuito ignora documentos com um `posDocId` já recebido.
- **Correcção necessária**: em `dayImport` (agent.ts) e na verificação de sobreposição do `parseJob` (service.ts), comparar só importações do **mesmo `posName`**. Sem isto, as vendas da pulseira seriam ignoradas num dia que já tenha vendas do Winrest, e vice-versa.
- **Fecho de caixa**: em `fillFromPos` (`apps/api/src/modules/cash/service.ts`), somar por meio de pagamento os carregamentos menos os reembolsos das pulseiras (por dia de negócio, ou dentro do intervalo do turno). Os consumos não são dinheiro novo e não entram na caixa.

## 4. API (`/wristbands`, `protect({ feature: 'wristbands', ... })`)

| Rota | Permissão | O que faz |
|---|---|---|
| `GET /wristbands/:code` | charge | saldo, cliente e últimos movimentos |
| `POST /wristbands/:code/activate` | manage | associa o cliente, com carregamento inicial opcional |
| `POST /wristbands/:code/topup` | manage | carrega o saldo (valor + meio de pagamento) |
| `POST /wristbands/:code/charge` | charge | cobra artigos `{ unitId, clientRef, items: [{ saleItemId, qty }] }` |
| `POST /wristbands/tx/:id/void` | manage | anula um consumo (devolve o saldo e estorna a venda) |
| `POST /wristbands/:code/release` | manage | liberta a pulseira; o saldo que sobra fica perdido (RELEASE) |
| `GET /wristbands/shift?unitId` | manage | turno em curso: totais desde o fecho anterior da unidade |
| `POST /wristbands/shift/close` | manage | fecha o turno (grava `WristbandShift` com os totais) e o seguinte começa do zero |
| `GET /wristbands/shifts?unitId` | manage | últimos 30 fechos da unidade |
| `POST /wristbands/:code/transfer` | manage | passa o saldo para outra pulseira e bloqueia a antiga |
| `GET /wristbands/menu` | charge | artigos à venda (fichas activas com preço) |
| `GET /wristbands/txs` | manage | movimentos com filtros e resumo do dia (carregado, consumido, reembolsado, saldo por usar) |
| `POST /wristbands/batch` | manage | gera N códigos aleatórios (até 200) |
| `GET /wristbands/qr.pdf?codes=` | manage | folha A4 com os QR para imprimir |
| `GET /wristbands?q=&status=` | manage | lista de pulseiras (procura por código, nome ou telefone) |

- **Os códigos são aleatórios** (10 caracteres Crockford base32, 50 bits), nunca sequenciais. Um código como "0001" é fácil de copiar para outro QR e gastar o saldo de outra pessoa.
- Todas as escritas ficam registadas na auditoria (`audit`).

## 5. Web (`/pulseiras`)

Ecrã pensado para telemóvel:
- Leitura do QR pela câmara (biblioteca `jsQR`) ou por um leitor USB/Bluetooth, que funciona como teclado.
- **Cobrar**: grelha de artigos, quantidades, total, saldo e confirmação.
- **Caixa**: activar, carregar, libertar, transferir (a antiga fica bloqueada) e anular consumos. Botão **Fecho do turno**: recebido por meio de pagamento, consumos e libertações desde o fecho anterior; imprime o talão.
- **Movimentos**: lista com filtros, resumo do dia e anulação.
- O perfil **Bar** entra directo no ecrã de cobrança, como a Recepção e a Cozinha (`DashboardPage`).
- Menu lateral com `feature: 'wristbands'`. Os textos ficam em `i18n/pt-AO.ts`.

## 6. APK Android (`apps/pulseiras`)

- Copia de `apps/tv`, adaptada a telemóvel:
  - WebView ao alto;
  - autorização `CAMERA` (pedido em runtime + `onPermissionRequest` no WebChromeClient);
  - ecrã sempre ligado;
  - endereço configurável;
  - sem as teclas do comando de TV.
- Compila com `./gradlew assembleDebug`. README com a instalação, como o da TV.

## 7. Testes (Vitest)

- Cobrança com e sem saldo; duas cobranças em simultâneo não deixam o saldo negativo.
- O mesmo `clientRef` não cobra duas vezes.
- O consumo gera receita e `SALE_OUT`; a anulação estorna os dois.
- O reembolso liberta a pulseira; a transferência move o saldo e bloqueia a antiga.
- Sem o extra activo, a API responde `403 FEATURE_NOT_IN_PLAN`; isolamento entre tenants.
- O fecho de caixa soma os carregamentos menos os reembolsos por meio de pagamento.
- As vendas da pulseira e do Winrest no mesmo dia não se bloqueiam umas às outras.

## Ordem dos commits

1. Feature, permissões, schema e migração.
2. API com testes.
3. Integração com vendas, stock e caixa (incluindo a correcção do `posName`).
4. Ecrã web e leitura do QR.
5. Geração de lotes e PDF dos QR.
6. APK Android.
7. Actualizar `SPRINTS.md` e o `CLAUDE.md` (§5 tabela de features, §7 novo módulo).

## Por decidir antes de começar

1. **IVA**: os preços das fichas técnicas (`salePrice`) já incluem IVA? Qual é a taxa? Hoje não há nenhuma taxa configurada, e as vendas do Winrest entram na receita sem IVA.
2. **Cozinha**: os pedidos de comida feitos com a pulseira devem aparecer no ecrã de cozinha? Hoje o ecrã só recebe pedidos do Winrest.
3. **Validade do saldo**: o saldo nunca expira, ou expira ao fim de N dias?
4. **Sem internet**: se o wifi falhar, basta mostrar um erro e não cobrar? Cobrar sem rede (fila no telemóvel) seria bastante mais complexo.
5. **Fiscal**: vendas feitas fora do Winrest não emitem factura certificada. Confirmar com o contabilista como facturar o carregamento ou o consumo.
