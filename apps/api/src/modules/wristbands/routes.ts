import type { FastifyInstance } from 'fastify';
import { audit } from '../../core/audit';
import { agentRoute, agentUnitId, assertUnitAccess, protect } from '../../core/auth';
import { sha256 } from '../../core/crypto';
import { idParam } from '../../core/schemas';
import { pdfHeader, renderPdf } from '../reports/export';
import { prisma } from '../../core/prisma';
import { logoDataUrl } from '../../core/logo';
import {
  activateSchema,
  batchSchema,
  chargeSchema,
  codeParam,
  listQuery,
  menuQuery,
  catalogSchema,
  printedSchema,
  qrQuery,
  releaseSchema,
  shiftSchema,
  topupSchema,
  transferSchema,
  txsQuery,
  voidSchema,
} from './schemas';
import {
  activate,
  charge,
  createBatch,
  register,
  getWristband,
  listTxs,
  listWristbands,
  newCode,
  release,
  currentShift,
  closeShift,
  listShifts,
  topup,
  transfer,
  voidCharge,
  wristbandSummary,
  unitMenu,
  syncCatalog,
  pendingOrders,
  markPrinted,
} from './service';

export async function wristbandRoutes(app: FastifyInstance) {
  const charging = protect({ feature: 'wristbands', permission: 'wristbands.charge' });
  const manage = protect({ feature: 'wristbands', permission: 'wristbands.manage' });
  const settings = protect({ feature: 'wristbands', permission: 'settings.manage' });
  const code = (p: unknown) => codeParam.parse(p).code;

  /** Artigos à venda: fichas activas com preço. */
  app.get('/wristbands/menu', charging, async (req) => {
    const { unitId } = menuQuery.parse(req.query);
    assertUnitAccess(req.auth, unitId);
    return { data: await unitMenu(req.auth, unitId) };
  });

  /** Agente POS: catálogo da unidade (artigos e preços com IVA da lista configurada no agente). */
  app.post(
    '/pos-agent/catalog',
    { ...agentRoute('wristbands'), bodyLimit: 10 * 1024 * 1024 },
    async (req) => ({
      data: await syncCatalog(req.auth, agentUnitId(req.auth), catalogSchema.parse(req.body)),
    }),
  );

  /** Agente POS: pedidos por imprimir nas impressoras do POS (zona de cada artigo) e marcação. */
  app.get('/pos-agent/orders', agentRoute('wristbands'), async (req) => ({
    data: await pendingOrders(req.auth, agentUnitId(req.auth)),
  }));
  app.post('/pos-agent/orders/printed', agentRoute('wristbands'), async (req) => ({
    data: await markPrinted(req.auth, agentUnitId(req.auth), printedSchema.parse(req.body).ids),
  }));

  app.get('/wristbands', manage, async (req) => ({
    data: await listWristbands(req.auth, listQuery.parse(req.query)),
  }));
  app.get('/wristbands/txs', manage, async (req) => ({
    data: await listTxs(req.auth, txsQuery.parse(req.query)),
  }));
  /** Quadro do painel principal (mesmos filtros: período e unidade). */
  app.get(
    '/wristbands/summary',
    protect({ feature: 'wristbands', permission: 'reports.view' }),
    async (req) => ({ data: await wristbandSummary(req.auth, txsQuery.parse(req.query)) }),
  );
  /**
   * Chave dos terminais das pulseiras de uma unidade (mostrada uma vez; gerar outra desliga os
   * terminais antigos). Os terminais listam os utilizadores com PIN e pedem o PIN.
   */
  app.post('/units/:id/wristband-key', settings, async (req) => {
    const { id } = idParam.parse(req.params);
    await req.auth.db.unit.findUniqueOrThrow({ where: { id } });
    const key = Array.from({ length: 3 }, () => newCode().slice(0, 4)).join('-');
    await req.auth.db.unit.update({ where: { id }, data: { wristbandKeyHash: sha256(key) } });
    await audit({
      tenantId: req.auth.tenantId,
      userId: req.auth.userId,
      action: 'wristband.terminal_key',
      entity: 'Unit',
      entityId: id,
      ip: req.ip,
    });
    return { data: { key } };
  });
  app.post('/wristbands/batch', manage, async (req, reply) =>
    reply
      .status(201)
      .send({ data: await createBatch(req.auth, batchSchema.parse(req.body).count, req.ip) }),
  );
  /** Folha A4 com os QR para imprimir (4 por linha, código por baixo). */
  app.get('/wristbands/qr.pdf', manage, async (req, reply) => {
    const { codes } = qrQuery.parse(req.query);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: req.auth.tenantId } });
    const cells = codes.map((c) => ({
      stack: [
        { qr: c, fit: 110, alignment: 'center' },
        { text: c, alignment: 'center', fontSize: 9, margin: [0, 4, 0, 12] },
      ],
    }));
    const rows = [];
    for (let i = 0; i < cells.length; i += 4) {
      const row: object[] = cells.slice(i, i + 4);
      while (row.length < 4) row.push({ text: '' });
      rows.push(row);
    }
    const pdf = await renderPdf({
      pageSize: 'A4',
      pageMargins: [30, 70, 30, 30],
      defaultStyle: { font: 'Helvetica' },
      header: pdfHeader(tenant.name, await logoDataUrl(req.auth.tenantId), 30, 16),
      content: [{ table: { widths: ['*', '*', '*', '*'], body: rows }, layout: 'noBorders' }],
    });
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', 'attachment; filename="pulseiras-qr.pdf"')
      .send(pdf);
  });

  /** Fecho do turno (Caixa): totais desde o fecho anterior da unidade. */
  app.get('/wristbands/shift', manage, async (req) => ({
    data: await currentShift(req.auth, shiftSchema.parse(req.query).unitId),
  }));
  app.post('/wristbands/shift/close', manage, async (req, reply) =>
    reply
      .code(201)
      .send({ data: await closeShift(req.auth, shiftSchema.parse(req.body).unitId, req.ip) }),
  );
  app.get('/wristbands/shifts', manage, async (req) => ({
    data: await listShifts(req.auth, shiftSchema.parse(req.query).unitId),
  }));

  app.get('/wristbands/:code', charging, async (req) => ({
    data: await getWristband(req.auth, code(req.params)),
  }));
  app.post('/wristbands/:code/charge', charging, async (req) => ({
    data: await charge(req.auth, code(req.params), chargeSchema.parse(req.body)),
  }));
  app.post('/wristbands/:code/register', manage, async (req, reply) =>
    reply.status(201).send({ data: await register(req.auth, code(req.params), req.ip) }),
  );
  app.post('/wristbands/:code/activate', manage, async (req) => ({
    data: await activate(req.auth, code(req.params), activateSchema.parse(req.body), req.ip),
  }));
  app.post('/wristbands/:code/topup', manage, async (req) => ({
    data: await topup(req.auth, code(req.params), topupSchema.parse(req.body), req.ip),
  }));
  /** Libertar: a pulseira fica livre; o saldo que sobrava não é devolvido. */
  app.post('/wristbands/:code/release', manage, async (req) => ({
    data: await release(req.auth, code(req.params), releaseSchema.parse(req.body), req.ip),
  }));
  app.post('/wristbands/:code/transfer', manage, async (req) => ({
    data: await transfer(req.auth, code(req.params), transferSchema.parse(req.body), req.ip),
  }));
  app.post('/wristbands/tx/:id/void', manage, async (req) => ({
    data: await voidCharge(
      req.auth,
      idParam.parse(req.params).id,
      voidSchema.parse(req.body).unitId,
      req.ip,
    ),
  }));
}
