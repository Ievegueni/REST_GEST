-- Consumo impresso nas impressoras do POS pelo agente (pedido para o bar/cozinha).
ALTER TABLE "WristbandTx" ADD COLUMN "printedAt" TIMESTAMP(3);
