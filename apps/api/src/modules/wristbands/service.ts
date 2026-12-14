import { randomBytes } from 'node:crypto';
import { Prisma, type Wristband, type WristbandTx } from '@prisma/client';
import type { z } from 'zod';
import { audit } from '../../core/audit';
import { assertUnitAccess, type AuthContext } from '../../core/auth';
import { AppError } from '../../core/errors';
import { prisma } from '../../core/prisma';
import { addDays, todayLocal, zonedMidnight } from '../reports/common';
import { ingestAgentSales } from '../sales-import/agent';
import type {
  activateSchema,
  chargeSchema,
  refundSchema,
  topupSchema,
  transferSchema,
} from './schemas';

/**
 * Pulseiras: saldo pré-pago no servidor; a pulseira (QR) só tem o código.
 * Os consumos entram nas vendas como as do agente POS (sistema "Pulseiras"): receita,
 * saída de stock pelas fichas técnicas e estorno na anulação. Carregamentos e reembolsos
 * entram no fecho de caixa pelo meio de pagamento.
 */
export const WRISTBAND_POS = 'Pulseiras';

/** Crockford base32 (sem I, L, O, U): 32 símbolos, 1 byte → 1 símbolo sem enviesamento. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Código aleatório (50 bits): não se adivinha o de outra pulseira a partir do seu. */
export const newCode = () => [...randomBytes(10)].map((b) => ALPHABET[b & 31]).join('');

type Item = { saleItemId: string; code: string; name: string; qty: number; price: number };

async function find(auth: AuthContext, code: string) {
  const w = await auth.db.wristband.findFirst({ where: { code } });
  if (!w) throw new AppError('NOT_FOUND', 'Pulseira não registada');
  return w;
}

function assertActive(w: Wristband) {
  if (w.status === 'FREE') throw new AppError('VALIDATION_ERROR', 'Pulseira não activada');
  if (w.status === 'BLOCKED') throw new AppError('VALIDATION_ERROR', 'Pulseira bloqueada');
}

async function assertMethod(auth: AuthContext, id: string) {
  const m = await auth.db.paymentMethod.findFirst({ where: { id, active: true } });
  if (!m) throw new AppError('VALIDATION_ERROR', 'Meio de pagamento inválido');
}

const log = (auth: AuthContext, action: string, w: Wristband, after: object, ip?: string) =>
  audit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: `wristband.${action}`,
    entity: 'Wristband',
    entityId: w.id,
    after: { code: w.code, ...after },
    ip,
  });

/** Pulseira com os últimos movimentos (ecrãs de cobrança e caixa). */
export async function getWristband(auth: AuthContext, code: string) {
  const w = await find(auth, code);
  const txs = await auth.db.wristbandTx.findMany({
    where: { wristbandId: w.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return { ...w, txs };
}

export async function activate(
  auth: AuthContext,
  code: string,
  input: z.infer<typeof activateSchema>,
  ip?: string,
) {
  assertUnitAccess(auth, input.unitId);
  if (input.amount && !input.paymentMethodId)
    throw new AppError('VALIDATION_ERROR', 'Indique o meio de pagamento do carregamento');
  if (input.paymentMethodId) await assertMethod(auth, input.paymentMethodId);
  const w = await find(auth, code);
  await auth.db.$transaction(async (tx) => {
    const r = await tx.wristband.updateMany({
      where: { id: w.id, status: 'FREE' },
      data: {
        status: 'ACTIVE',
        holderName: input.holderName,
        phone: input.phone,
        activatedAt: new Date(),
        balance: input.amount ?? 0,
      },
    });
    if (!r.count) throw new AppError('CONFLICT', 'Pulseira já está em uso ou bloqueada');
    if (input.amount)
      await tx.wristbandTx.create({
        data: {
          wristbandId: w.id,
          unitId: input.unitId,
          type: 'TOPUP',
          amount: input.amount,
          paymentMethodId: input.paymentMethodId,
          holderName: input.holderName,
          userId: auth.userId,
        },
      });
  });
  await log(auth, 'activate', w, { holderName: input.holderName, amount: input.amount }, ip);
  return getWristband(auth, code);
}

export async function topup(
  auth: AuthContext,
  code: string,
  input: z.infer<typeof topupSchema>,
  ip?: string,
) {
  assertUnitAccess(auth, input.unitId);
  await assertMethod(auth, input.paymentMethodId);
  const w = await find(auth, code);
  assertActive(w);
  await auth.db.$transaction(async (tx) => {
    const r = await tx.wristband.updateMany({
      where: { id: w.id, status: 'ACTIVE' },
      data: { balance: { increment: input.amount } },
    });
    if (!r.count) throw new AppError('CONFLICT', 'Pulseira já não está activa');
    await tx.wristbandTx.create({
      data: {
        wristbandId: w.id,
        unitId: input.unitId,
        type: 'TOPUP',
        amount: input.amount,
        paymentMethodId: input.paymentMethodId,
        holderName: w.holderName,
        userId: auth.userId,
      },
    });
  });
  await log(auth, 'topup', w, { amount: input.amount }, ip);
  return getWristband(auth, code);
}

/** Receita sem IVA a partir do preço de venda (com IVA à taxa das definições, se houver). */
async function netOf(auth: AuthContext) {
  const t = await prisma.tenant.findUniqueOrThrow({
    where: { id: auth.tenantId },
    select: { wristbandVatPct: true },
  });
  const pct = t.wristbandVatPct?.toNumber() ?? 0;
  return (gross: number) => Math.round(gross / (1 + pct / 100));
}

/** Lança o consumo nas vendas do dia (idempotente: o documento tem o id do movimento). */
async function postSale(auth: AuthContext, tx: WristbandTx) {
  const items = tx.items as Item[];
  const net = await netOf(auth);
  try {
    for (const i of items)
      await auth.db.posItemMapping.upsert({
        where: {
          tenantId_posName_posCode: {
            tenantId: auth.tenantId,
            posName: WRISTBAND_POS,
            posCode: i.code,
          },
        },
        create: {
          posName: WRISTBAND_POS,
          posCode: i.code,
          posLabel: i.name,
          saleItemId: i.saleItemId,
        },
        update: {},
      });
    await ingestAgentSales(auth, tx.unitId, {
      posName: WRISTBAND_POS,
      cursor: null,
      cancelled: [],
      docs: [
        {
          id: tx.id,
          number: null,
          table: null,
          businessDate: todayLocal(tx.createdAt),
          closedAt: tx.createdAt,
          total: -tx.amount,
          internal: false,
          lines: items.map((i) => ({
            code: i.code,
            label: i.name,
            qty: i.qty,
            gross: i.price * i.qty,
            amount: net(i.price * i.qty),
          })),
          payments: [],
        },
      ],
    });
  } catch (e) {
    // o mesmo consumo a ser lançado em paralelo (pedido repetido): o outro pedido trata dele
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
  }
}

/** Consumo: desconta o saldo (nunca fica negativo) e lança a venda. */
export async function charge(auth: AuthContext, code: string, input: z.infer<typeof chargeSchema>) {
  assertUnitAccess(auth, input.unitId);
  const repeated = await auth.db.wristbandTx.findFirst({ where: { clientRef: input.clientRef } });
  if (repeated) {
    // pedido repetido (rede): não cobra outra vez; volta a tentar lançar a venda se tiver falhado
    await postSale(auth, repeated);
    return { tx: repeated, wristband: await getWristband(auth, code) };
  }
  const w = await find(auth, code);
  assertActive(w);

  const ids = [...new Set(input.items.map((i) => i.saleItemId))];
  const saleItems = await auth.db.saleItem.findMany({
    where: { id: { in: ids }, active: true, isSubRecipe: false },
  });
  const byId = new Map(saleItems.map((s) => [s.id, s]));
  const items: Item[] = input.items.map((i) => {
    const s = byId.get(i.saleItemId);
    if (!s) throw new AppError('VALIDATION_ERROR', 'Artigo inválido ou inactivo');
    if (!s.salePrice) throw new AppError('VALIDATION_ERROR', `Artigo sem preço: ${s.name}`);
    return { saleItemId: s.id, code: s.code, name: s.name, qty: i.qty, price: s.salePrice };
  });
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);

  let tx: WristbandTx;
  try {
    tx = await auth.db.$transaction(async (t) => {
      // desconto atómico: dois bares ao mesmo tempo não gastam o mesmo saldo
      const r = await t.wristband.updateMany({
        where: { id: w.id, status: 'ACTIVE', balance: { gte: total } },
        data: { balance: { decrement: total } },
      });
      if (!r.count) {
        const now = await t.wristband.findUniqueOrThrow({ where: { id: w.id } });
        throw new AppError(
          'VALIDATION_ERROR',
          `Saldo insuficiente: ${now.balance} Kz para ${total} Kz`,
          { balance: now.balance, total },
        );
      }
      return t.wristbandTx.create({
        data: {
          wristbandId: w.id,
          unitId: input.unitId,
          type: 'CHARGE',
          amount: -total,
          clientRef: input.clientRef,
          items,
          holderName: w.holderName,
          userId: auth.userId,
        },
      });
    });
  } catch (e) {
    // o mesmo pedido chegou duas vezes em paralelo: o segundo é desfeito e devolve o primeiro
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
      return charge(auth, code, input);
    throw e;
  }
  await postSale(auth, tx);
  return { tx, wristband: await getWristband(auth, code) };
}

/** Anula um consumo: devolve o saldo e estorna a venda (receita e stock). */
export async function voidCharge(auth: AuthContext, txId: string, unitId: string, ip?: string) {
  assertUnitAccess(auth, unitId);
  const orig = await auth.db.wristbandTx.findFirst({ where: { id: txId, type: 'CHARGE' } });
  if (!orig) throw new AppError('NOT_FOUND', 'Consumo não encontrado');
  if (orig.voidedById) throw new AppError('CONFLICT', 'Consumo já anulado');
  const w = await auth.db.wristband.findUniqueOrThrow({ where: { id: orig.wristbandId } });
  assertActive(w);
  await auth.db.$transaction(async (t) => {
    const r = await t.wristband.updateMany({
      where: { id: w.id, status: 'ACTIVE' },
      data: { balance: { increment: -orig.amount } },
    });
    if (!r.count) throw new AppError('CONFLICT', 'Pulseira já não está activa');
    const v = await t.wristbandTx.create({
      data: {
        wristbandId: w.id,
        unitId,
        type: 'VOID',
        amount: -orig.amount,
        holderName: w.holderName,
        userId: auth.userId,
      },
    });
    // voidedById é único: duas anulações em paralelo, a segunda falha e é desfeita
    const u = await t.wristbandTx.updateMany({
      where: { id: orig.id, voidedById: null },
      data: { voidedById: v.id },
    });
    if (!u.count) throw new AppError('CONFLICT', 'Consumo já anulado');
  });
  await ingestAgentSales(auth, orig.unitId, {
    posName: WRISTBAND_POS,
    cursor: null,
    docs: [],
    cancelled: [orig.id],
  });
  await log(auth, 'void', w, { txId, amount: -orig.amount }, ip);
  return getWristband(auth, w.code);
}

/** Saída: devolve o saldo (se houver) e liberta a pulseira para outro cliente. */
export async function refund(
  auth: AuthContext,
  code: string,
  input: z.infer<typeof refundSchema>,
  ip?: string,
) {
  assertUnitAccess(auth, input.unitId);
  const w = await find(auth, code);
  assertActive(w);
  if (w.balance > 0) {
    if (!input.paymentMethodId)
      throw new AppError('VALIDATION_ERROR', 'Indique o meio de pagamento do reembolso');
    await assertMethod(auth, input.paymentMethodId);
  }
  await auth.db.$transaction(async (t) => {
    // só se o saldo não mudou entretanto (um consumo em paralelo)
    const r = await t.wristband.updateMany({
      where: { id: w.id, status: 'ACTIVE', balance: w.balance },
      data: { status: 'FREE', balance: 0, holderName: null, phone: null, activatedAt: null },
    });
    if (!r.count)
      throw new AppError('CONFLICT', 'O saldo mudou entretanto. Leia a pulseira de novo.');
    if (w.balance > 0)
      await t.wristbandTx.create({
        data: {
          wristbandId: w.id,
          unitId: input.unitId,
          type: 'REFUND',
          amount: -w.balance,
          paymentMethodId: input.paymentMethodId,
          holderName: w.holderName,
          userId: auth.userId,
        },
      });
  });
  await log(auth, 'refund', w, { amount: w.balance, holderName: w.holderName }, ip);
  return getWristband(auth, code);
}

/** Pulseira perdida/estragada: o cliente e o saldo passam para uma livre; a antiga fica bloqueada. */
export async function transfer(
  auth: AuthContext,
  code: string,
  input: z.infer<typeof transferSchema>,
  ip?: string,
) {
  assertUnitAccess(auth, input.unitId);
  const from = await find(auth, code);
  assertActive(from);
  const to = await find(auth, input.toCode);
  if (to.id === from.id) throw new AppError('VALIDATION_ERROR', 'Leia uma pulseira diferente');
  await auth.db.$transaction(async (t) => {
    const a = await t.wristband.updateMany({
      where: { id: from.id, status: 'ACTIVE', balance: from.balance },
      data: { status: 'BLOCKED', balance: 0 },
    });
    if (!a.count)
      throw new AppError('CONFLICT', 'O saldo mudou entretanto. Leia a pulseira de novo.');
    const b = await t.wristband.updateMany({
      where: { id: to.id, status: 'FREE' },
      data: {
        status: 'ACTIVE',
        balance: from.balance,
        holderName: from.holderName,
        phone: from.phone,
        activatedAt: new Date(),
      },
    });
    if (!b.count) throw new AppError('CONFLICT', 'A pulseira nova tem de estar livre');
    const base = { unitId: input.unitId, type: 'TRANSFER' as const, holderName: from.holderName };
    await t.wristbandTx.createMany({
      data: [
        { ...base, wristbandId: from.id, amount: -from.balance, userId: auth.userId },
        { ...base, wristbandId: to.id, amount: from.balance, userId: auth.userId },
      ],
    });
  });
  await log(auth, 'transfer', from, { to: to.code, amount: from.balance }, ip);
  return getWristband(auth, to.code);
}

/** Pulseira NFC: o código é o número do chip (vem de fábrica), regista-se na primeira leitura. */
export async function register(auth: AuthContext, code: string, ip?: string) {
  if (await auth.db.wristband.findFirst({ where: { code } }))
    throw new AppError('CONFLICT', 'Pulseira já registada');
  const w = await auth.db.wristband.create({ data: { code } });
  await log(auth, 'register', w, {}, ip);
  return getWristband(auth, code);
}

/** Lote de pulseiras novas (livres) com códigos aleatórios, para imprimir os QR. */
export async function createBatch(auth: AuthContext, count: number, ip?: string) {
  const codes = Array.from({ length: count }, newCode);
  await auth.db.wristband.createMany({ data: codes.map((code) => ({ code })) });
  await audit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'wristband.batch',
    entity: 'Wristband',
    after: { count },
    ip,
  });
  return { codes };
}

export function listWristbands(
  auth: AuthContext,
  f: { q?: string; status?: 'FREE' | 'ACTIVE' | 'BLOCKED' },
) {
  const q = f.q;
  return auth.db.wristband.findMany({
    where: {
      ...(f.status && { status: f.status }),
      ...(q && {
        OR: [
          { code: { contains: q.toUpperCase() } },
          { holderName: { contains: q, mode: 'insensitive' as const } },
          { phone: { contains: q } },
        ],
      }),
    },
    orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
    take: 200,
  });
}

/** Movimentos do período (dias locais) e resumo: carregado, consumido, reembolsado, saldo por usar. */
export async function listTxs(auth: AuthContext, f: { unitId?: string; from: string; to: string }) {
  if (f.unitId) assertUnitAccess(auth, f.unitId);
  const units = f.unitId ? [f.unitId] : auth.unitIds === 'all' ? undefined : auth.unitIds;
  const where = {
    ...(units && { unitId: { in: units } }),
    createdAt: { gte: zonedMidnight(f.from), lt: zonedMidnight(addDays(f.to, 1)) },
  };
  const txs = await auth.db.wristbandTx.findMany({
    where,
    include: {
      wristband: { select: { code: true } },
      paymentMethod: { select: { name: true } },
      unit: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 1000,
  });
  const sums = await auth.db.wristbandTx.groupBy({ by: ['type'], where, _sum: { amount: true } });
  const sum = (t: string) => sums.find((s) => s.type === t)?._sum.amount ?? 0;
  const users = await auth.db.user.findMany({
    where: { id: { in: [...new Set(txs.map((t) => t.userId))] } },
    select: { id: true, name: true },
  });
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const outstanding = await auth.db.wristband.aggregate({
    where: { status: 'ACTIVE' },
    _sum: { balance: true },
    _count: { _all: true },
  });
  return {
    txs: txs.map((t) => ({ ...t, userName: userName.get(t.userId) ?? null })),
    summary: {
      topups: sum('TOPUP'),
      // consumos líquidos de anulações
      charges: -sum('CHARGE') - sum('VOID'),
      refunds: -sum('REFUND'),
      outstanding: outstanding._sum.balance ?? 0,
      activeWristbands: outstanding._count._all,
    },
  };
}

/**
 * Carregamentos − reembolsos por meio de pagamento, numa unidade e intervalo (fecho de caixa).
 * Os consumos não entram: o dinheiro entrou no carregamento.
 */
export async function cashByMethod(auth: AuthContext, unitId: string, from: Date, to: Date) {
  if (!auth.features.has('wristbands')) return new Map<string, number>();
  const rows = await auth.db.wristbandTx.groupBy({
    by: ['paymentMethodId'],
    where: {
      unitId,
      type: { in: ['TOPUP', 'REFUND'] },
      paymentMethodId: { not: null },
      createdAt: { gte: from, lt: to },
    },
    _sum: { amount: true },
  });
  return new Map(rows.map((r) => [r.paymentMethodId!, r._sum.amount ?? 0]));
}

/**
 * Quadro do painel: carregado (por meio de pagamento), consumido, reembolsado, saldo por usar
 * e artigos vendidos com pulseira. Os artigos vêm das linhas de venda (as mesmas que baixam o
 * stock e dão a receita), já líquidas das anulações; `gross` = com IVA (o que o cliente pagou).
 */
export async function wristbandSummary(
  auth: AuthContext,
  f: { unitId?: string; from: string; to: string },
) {
  if (f.unitId) assertUnitAccess(auth, f.unitId);
  const units = f.unitId ? [f.unitId] : auth.unitIds === 'all' ? undefined : auth.unitIds;
  const unitWhere = units && { unitId: { in: units } };
  const where = {
    ...unitWhere,
    createdAt: { gte: zonedMidnight(f.from), lt: zonedMidnight(addDays(f.to, 1)) },
  };

  const sums = await auth.db.wristbandTx.groupBy({ by: ['type'], where, _sum: { amount: true } });
  const sum = (t: string) => sums.find((s) => s.type === t)?._sum.amount ?? 0;
  const byMethod = await auth.db.wristbandTx.groupBy({
    by: ['paymentMethodId'],
    where: { ...where, type: 'TOPUP' },
    _sum: { amount: true },
  });
  const methods = await auth.db.paymentMethod.findMany({
    where: { id: { in: byMethod.map((m) => m.paymentMethodId!).filter(Boolean) } },
    select: { id: true, name: true },
  });
  const methodName = new Map(methods.map((m) => [m.id, m.name]));
  // ponytail: saldo por usar é de todas as pulseiras activas (a pulseira não pertence a uma unidade)
  const outstanding = await auth.db.wristband.aggregate({
    where: { status: 'ACTIVE' },
    _sum: { balance: true },
    _count: { _all: true },
  });

  const lineWhere = {
    saleDate: { gte: new Date(f.from), lte: new Date(f.to) },
    import: { status: 'CONFIRMED' as const, profile: { posName: WRISTBAND_POS }, ...unitWhere },
  };
  const lines = await auth.db.salesImportLine.groupBy({
    by: ['posCode'],
    where: lineWhere,
    _sum: { qty: true, amount: true, grossAmount: true },
  });
  const labels = await auth.db.salesImportLine.findMany({
    where: { ...lineWhere, posCode: { in: lines.map((l) => l.posCode) } },
    distinct: ['posCode'],
    select: { posCode: true, posLabel: true },
  });
  const label = new Map(labels.map((l) => [l.posCode, l.posLabel]));
  const items = lines
    .map((l) => ({
      code: l.posCode,
      name: label.get(l.posCode) ?? l.posCode,
      qty: l._sum.qty?.toNumber() ?? 0,
      gross: l._sum.grossAmount ?? 0,
      net: l._sum.amount ?? 0,
    }))
    .filter((i) => i.qty !== 0 || i.gross !== 0)
    .sort((a, b) => b.gross - a.gross);

  return {
    topups: sum('TOPUP'),
    topupsByMethod: byMethod
      .map((m) => ({
        name: methodName.get(m.paymentMethodId!) ?? '—',
        amount: m._sum.amount ?? 0,
      }))
      .sort((a, b) => b.amount - a.amount),
    charges: -sum('CHARGE') - sum('VOID'),
    chargesNet: items.reduce((s, i) => s + i.net, 0),
    refunds: -sum('REFUND'),
    outstanding: outstanding._sum.balance ?? 0,
    activeWristbands: outstanding._count._all,
    items,
  };
}
