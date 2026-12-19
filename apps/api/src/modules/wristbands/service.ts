import { randomBytes } from 'node:crypto';
import { Prisma, type Wristband, type WristbandTx } from '@prisma/client';
import type { z } from 'zod';
import { audit } from '../../core/audit';
import { assertUnitAccess, type AuthContext } from '../../core/auth';
import { env } from '../../core/env';
import { AppError } from '../../core/errors';
import { prisma } from '../../core/prisma';
import { addDays, todayLocal, zonedMidnight } from '../reports/common';
import { ingestAgentSales } from '../sales-import/agent';
import type {
  activateSchema,
  chargeSchema,
  releaseSchema,
  topupSchema,
  transferSchema,
} from './schemas';

/**
 * Pulseiras: saldo pré-pago no servidor; a pulseira (QR) só tem o código.
 * Os consumos entram nas vendas como as do agente POS (sistema "Pulseiras"): receita,
 * saída de stock pelas fichas técnicas e estorno na anulação. Os carregamentos entram no fecho
 * de caixa pelo meio de pagamento; libertar a pulseira não devolve o saldo.
 */
export const WRISTBAND_POS = 'Pulseiras';

/** Crockford base32 (sem I, L, O, U): 32 símbolos, 1 byte → 1 símbolo sem enviesamento. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Código aleatório (50 bits): não se adivinha o de outra pulseira a partir do seu. */
export const newCode = () => [...randomBytes(10)].map((b) => ALPHABET[b & 31]).join('');

/** Linha cobrada: `code` é o código da linha de venda (sistema "Pulseiras"). */
type Item = {
  saleItemId: string | null;
  code: string;
  name: string;
  qty: number;
  price: number;
  /** código do artigo no POS (catálogo do agente): zona de impressão do pedido */
  posCode?: string | null;
};

/** Artigo do terminal: ficha técnica (id = ficha) ou artigo do POS ainda sem ficha (id = pos:…). */
export type MenuItem = {
  id: string;
  saleItemId: string | null;
  code: string;
  name: string;
  price: number;
  posCode: string | null;
};

/**
 * Artigos e preços (com IVA) do terminal numa unidade:
 * 1. catálogo do POS da unidade (agente): preço da lista configurada no agente; se o artigo
 *    está mapeado a uma ficha técnica, vende-se essa ficha (stock pela ficha), senão vende-se
 *    o artigo do POS e a linha fica pendente de mapeamento (como nas vendas do POS);
 * 2. fichas técnicas com preço de venda que não estão no catálogo.
 * Artigos mapeados como "ignorar" (ex.: taxa de serviço) não aparecem.
 */
export async function unitMenu(auth: AuthContext, unitId: string): Promise<MenuItem[]> {
  const catalog = await auth.db.posCatalogItem.findMany({ where: { unitId, active: true } });
  const mappings = catalog.length
    ? await auth.db.posItemMapping.findMany({
        where: {
          OR: [...new Set(catalog.map((c) => c.posName))].map((posName) => ({
            posName,
            posCode: { in: catalog.filter((c) => c.posName === posName).map((c) => c.code) },
          })),
        },
      })
    : [];
  const mapping = new Map(mappings.map((m) => [`${m.posName}|${m.posCode}`, m]));
  const saleItems = await auth.db.saleItem.findMany({
    where: { active: true, isSubRecipe: false },
  });
  const ficha = new Map(saleItems.map((x) => [x.id, x]));

  const menu = new Map<string, MenuItem>();
  for (const c of catalog) {
    const m = mapping.get(`${c.posName}|${c.code}`);
    if (m?.ignore || c.price <= 0) continue;
    const f = m?.saleItemId ? ficha.get(m.saleItemId) : undefined;
    if (m?.saleItemId && !f) continue; // ficha inactiva
    const id = f ? f.id : `pos:${c.id}`;
    if (!menu.has(id))
      menu.set(id, {
        id,
        saleItemId: f?.id ?? null,
        code: f ? f.code : `${c.posName}:${c.code}`,
        name: c.name,
        price: c.price,
        posCode: c.code,
      });
  }
  for (const f of saleItems)
    if (f.salePrice && !menu.has(f.id))
      menu.set(f.id, {
        id: f.id,
        saleItemId: f.id,
        code: f.code,
        name: f.name,
        price: f.salePrice,
        posCode: null,
      });
  return [...menu.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
}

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

/**
 * Pulseira com os movimentos (ecrãs de cobrança e caixa): activa, todos os do cliente actual
 * (desde a activação, para a consulta do que já consumiu); senão, os últimos 20.
 */
export async function getWristband(auth: AuthContext, code: string) {
  const w = await find(auth, code);
  const current = w.status === 'ACTIVE' && w.activatedAt;
  const txs = await auth.db.wristbandTx.findMany({
    where: { wristbandId: w.id, ...(current && { createdAt: { gte: w.activatedAt! } }) },
    orderBy: { createdAt: 'desc' },
    take: current ? 500 : 20,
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
    for (const i of items.filter((x) => x.saleItemId))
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

/** Nº do pedido no talão do bar: consumos do dia na unidade até este (inclusive). */
const orderNo = (auth: AuthContext, tx: WristbandTx) =>
  auth.db.wristbandTx.count({
    where: {
      unitId: tx.unitId,
      type: 'CHARGE',
      createdAt: { gte: zonedMidnight(todayLocal(tx.createdAt)), lte: tx.createdAt },
    },
  });

/** Consumo: desconta o saldo (nunca fica negativo) e lança a venda. */
export async function charge(auth: AuthContext, code: string, input: z.infer<typeof chargeSchema>) {
  assertUnitAccess(auth, input.unitId);
  const repeated = await auth.db.wristbandTx.findFirst({ where: { clientRef: input.clientRef } });
  if (repeated) {
    // pedido repetido (rede): não cobra outra vez; volta a tentar lançar a venda se tiver falhado
    await postSale(auth, repeated);
    return {
      tx: repeated,
      orderNo: await orderNo(auth, repeated),
      wristband: await getWristband(auth, code),
    };
  }
  const w = await find(auth, code);
  assertActive(w);

  // preços sempre do servidor (menu da unidade), nunca do telemóvel
  const menu = new Map((await unitMenu(auth, input.unitId)).map((m) => [m.id, m]));
  const items: Item[] = input.items.map((i) => {
    const m = menu.get(i.id);
    if (!m) throw new AppError('VALIDATION_ERROR', 'Artigo inválido, inactivo ou sem preço');
    return {
      saleItemId: m.saleItemId,
      code: m.code,
      name: m.name,
      qty: i.qty,
      price: m.price,
      posCode: m.posCode,
    };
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
  return { tx, orderNo: await orderNo(auth, tx), wristband: await getWristband(auth, code) };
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

/**
 * Libertar a pulseira: fica livre para outro cliente. O saldo que sobrava NÃO é devolvido
 * (não há reembolsos): fica registado como movimento RELEASE, sem meio de pagamento, e não
 * entra na caixa.
 */
export async function release(
  auth: AuthContext,
  code: string,
  input: z.infer<typeof releaseSchema>,
  ip?: string,
) {
  assertUnitAccess(auth, input.unitId);
  const w = await find(auth, code);
  assertActive(w);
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
          type: 'RELEASE',
          amount: -w.balance,
          holderName: w.holderName,
          userId: auth.userId,
        },
      });
  });
  await log(auth, 'release', w, { forfeited: w.balance, holderName: w.holderName }, ip);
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
      released: -sum('RELEASE'),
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

// ---------- Fecho do turno (terminal, Caixa): totais desde o fecho anterior da unidade

/** Totais de [from, to[ numa unidade: o que entrou por meio de pagamento, consumos e libertações. */
async function shiftTotals(auth: AuthContext, unitId: string, from: Date, to: Date) {
  const where = { unitId, createdAt: { gte: from, lt: to } };
  const byType = await auth.db.wristbandTx.groupBy({
    by: ['type'],
    where,
    _sum: { amount: true },
    _count: { _all: true },
  });
  const type = (t: string) => byType.find((x) => x.type === t);
  const byMethod = await auth.db.wristbandTx.groupBy({
    by: ['paymentMethodId'],
    // REFUND: reembolsos antigos (já não se fazem), descontam no meio de pagamento
    where: { ...where, type: { in: ['TOPUP', 'REFUND'] }, paymentMethodId: { not: null } },
    _sum: { amount: true },
    _count: { _all: true },
  });
  const methods = await auth.db.paymentMethod.findMany({
    where: { id: { in: byMethod.map((m) => m.paymentMethodId!) } },
    select: { id: true, name: true },
  });
  const name = new Map(methods.map((m) => [m.id, m.name]));
  const received = byMethod
    .map((m) => ({
      name: name.get(m.paymentMethodId!) ?? '—',
      amount: m._sum.amount ?? 0,
      count: m._count._all,
    }))
    .sort((a, b) => b.amount - a.amount);
  return {
    received,
    receivedTotal: received.reduce((s, m) => s + m.amount, 0),
    topups: type('TOPUP')?._count._all ?? 0,
    // consumos líquidos de anulações
    charges: -(type('CHARGE')?._sum.amount ?? 0) - (type('VOID')?._sum.amount ?? 0),
    chargeCount: (type('CHARGE')?._count._all ?? 0) - (type('VOID')?._count._all ?? 0),
    released: type('RELEASE')?._count._all ?? 0,
    forfeited: -(type('RELEASE')?._sum.amount ?? 0),
  };
}

export type ShiftTotals = Awaited<ReturnType<typeof shiftTotals>>;

async function lastShift(auth: AuthContext, unitId: string) {
  return auth.db.wristbandShift.findFirst({ where: { unitId }, orderBy: { to: 'desc' } });
}

/** Início do turno: fim do fecho anterior ou, no primeiro, o primeiro movimento da unidade. */
async function shiftStart(auth: AuthContext, unitId: string, now: Date) {
  const last = await lastShift(auth, unitId);
  if (last) return { from: last.to, last };
  const first = await auth.db.wristbandTx.findFirst({
    where: { unitId },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  return { from: first?.createdAt ?? now, last: null };
}

const userNames = async (auth: AuthContext, ids: string[]) =>
  new Map(
    (
      await auth.db.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );

/** Turno em curso (ainda por fechar): totais até agora e o último fecho. */
export async function currentShift(auth: AuthContext, unitId: string) {
  assertUnitAccess(auth, unitId);
  const now = new Date();
  const { from, last } = await shiftStart(auth, unitId, now);
  const names = await userNames(auth, last ? [last.userId] : []);
  return {
    from,
    to: now,
    totals: await shiftTotals(auth, unitId, from, now),
    last: last && { id: last.id, to: last.to, userName: names.get(last.userId) ?? null },
  };
}

/** Fecha o turno: grava os totais até agora; o turno seguinte começa aqui. */
export async function closeShift(auth: AuthContext, unitId: string, ip?: string) {
  assertUnitAccess(auth, unitId);
  const now = new Date();
  const { from, last } = await shiftStart(auth, unitId, now);
  const totals = await shiftTotals(auth, unitId, from, now);
  const shift = await auth.db.$transaction(async (t) => {
    // dois fechos ao mesmo tempo: só o primeiro conta
    const again = await t.wristbandShift.findFirst({
      where: { unitId },
      orderBy: { to: 'desc' },
      select: { id: true },
    });
    if ((again?.id ?? null) !== (last?.id ?? null))
      throw new AppError('CONFLICT', 'O turno acabou de ser fechado noutro terminal.');
    return t.wristbandShift.create({
      data: { unitId, from, to: now, totals, userId: auth.userId },
    });
  });
  await audit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'wristband.shift_close',
    entity: 'WristbandShift',
    entityId: shift.id,
    after: { unitId, from, to: now, receivedTotal: totals.receivedTotal },
    ip,
  });
  const names = await userNames(auth, [auth.userId]);
  return { ...shift, totals, userName: names.get(auth.userId) ?? null };
}

/** Fechos anteriores da unidade (reimprimir). */
export async function listShifts(auth: AuthContext, unitId: string) {
  assertUnitAccess(auth, unitId);
  const shifts = await auth.db.wristbandShift.findMany({
    where: { unitId },
    orderBy: { to: 'desc' },
    take: 30,
  });
  const names = await userNames(auth, [...new Set(shifts.map((s) => s.userId))]);
  return shifts.map((s) => ({
    ...s,
    totals: s.totals as ShiftTotals,
    userName: names.get(s.userId) ?? null,
  }));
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
    released: -sum('RELEASE'),
    outstanding: outstanding._sum.balance ?? 0,
    activeWristbands: outstanding._count._all,
    items,
  };
}

/**
 * Agente POS: consumos da unidade ainda por imprimir nas impressoras do POS (o agente escolhe a
 * impressora pela zona de cada artigo). Só os da última meia hora: depois de uma falha longa
 * não sai uma pilha de pedidos antigos. Anulados não saem. WRISTBAND_POS_PRINT=off: nenhum.
 */
export async function pendingOrders(auth: AuthContext, unitId: string) {
  if (env.WRISTBAND_POS_PRINT === 'off') return []; // impressão no POS desligada no servidor
  const txs = await auth.db.wristbandTx.findMany({
    where: {
      unitId,
      type: 'CHARGE',
      printedAt: null,
      voidedById: null,
      createdAt: { gte: new Date(Date.now() - 30 * 60_000) },
    },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });
  const users = await auth.db.user.findMany({
    where: { id: { in: [...new Set(txs.map((t) => t.userId))] } },
    select: { id: true, name: true },
  });
  const userName = new Map(users.map((u) => [u.id, u.name]));
  return txs.map((t) => ({
    id: t.id,
    at: t.createdAt,
    waiter: userName.get(t.userId) ?? null,
    items: ((t.items ?? []) as Item[])
      .filter((i) => i.posCode)
      .map((i) => ({ posCode: i.posCode!, name: i.name, qty: i.qty })),
  }));
}

/** Agente POS: consumos já impressos (ou sem nada para imprimir). */
export async function markPrinted(auth: AuthContext, unitId: string, ids: string[]) {
  const r = await auth.db.wristbandTx.updateMany({
    where: { id: { in: ids }, unitId, type: 'CHARGE', printedAt: null },
    data: { printedAt: new Date() },
  });
  return { printed: r.count };
}

/**
 * Catálogo do POS de uma unidade (agente): grava nomes e preços; o que não vier fica inactivo.
 * ponytail: um upsert por artigo (~1500 no Palace, a cada 15 min só quando muda); em lote se pesar.
 */
export async function syncCatalog(
  auth: AuthContext,
  unitId: string,
  input: { posName: string; items: { code: string; name: string; price: number }[] },
) {
  const now = await auth.db.posCatalogItem.findMany({ where: { unitId, posName: input.posName } });
  const before = new Map(now.map((c) => [c.code, c]));
  const seen = new Set<string>();
  let changed = 0;
  for (const i of input.items) {
    if (seen.has(i.code)) continue;
    seen.add(i.code);
    const price = Math.round(i.price);
    const b = before.get(i.code);
    if (b && b.active && b.name === i.name && b.price === price) continue;
    await auth.db.posCatalogItem.upsert({
      where: {
        tenantId_unitId_posName_code: {
          tenantId: auth.tenantId,
          unitId,
          posName: input.posName,
          code: i.code,
        },
      },
      create: { unitId, posName: input.posName, code: i.code, name: i.name, price },
      update: { name: i.name, price, active: true },
    });
    changed++;
  }
  const gone = now.filter((c) => c.active && !seen.has(c.code)).map((c) => c.id);
  if (gone.length)
    await auth.db.posCatalogItem.updateMany({
      where: { id: { in: gone } },
      data: { active: false },
    });
  return { items: seen.size, changed, deactivated: gone.length };
}
