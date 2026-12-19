/**
 * Relatórios das pulseiras (extra `wristbands`): resumo por dia, artigos consumidos, movimentos
 * e fechos de turno. Valores em Kz inteiros, com IVA (o que o cliente pagou/carregou).
 */
import type { WristbandTxType } from '@prisma/client';
import type { AuthContext } from '../../core/auth';
import { env } from '../../core/env';
import {
  period,
  scopeUnits,
  todayLocal,
  type Column,
  type Filters,
  type Report,
  type Row,
} from './common';

const col = (key: string, label: string, type: Column['type'] = 'text'): Column => ({
  key,
  label,
  type,
});
const sum = (rows: Row[], key: string) => rows.reduce((s, r) => s + Number(r[key] ?? 0), 0);

const TYPE_LABEL: Record<WristbandTxType, string> = {
  TOPUP: 'Carregamento',
  CHARGE: 'Consumo',
  VOID: 'Anulação de consumo',
  REFUND: 'Reembolso (antigo)',
  TRANSFER: 'Transferência de saldo',
  RELEASE: 'Libertada (saldo perdido)',
};

type Item = { code: string; name: string; qty: number; price: number };

const dateTime = (d: Date) =>
  d.toLocaleString('pt-AO', {
    timeZone: env.TZ_DISPLAY,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

async function loadTxs(auth: AuthContext, f: Filters) {
  const p = period(f);
  const units = scopeUnits(auth, f);
  return auth.db.wristbandTx.findMany({
    where: { ...(units && { unitId: { in: units } }), createdAt: { gte: p.gte, lt: p.lt } },
    include: {
      wristband: { select: { code: true } },
      paymentMethod: { select: { name: true } },
      unit: { select: { name: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
}

async function userNames(auth: AuthContext, ids: string[]) {
  const us = await auth.db.user.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, name: true },
  });
  return new Map(us.map((u) => [u.id, u.name]));
}

/** Por dia e unidade: carregado por meio de pagamento, consumido (líquido de anulações), perdido. */
export async function wristbandsDaily(auth: AuthContext, f: Filters): Promise<Report> {
  const txs = await loadTxs(auth, f);
  const methods = [
    ...new Set(txs.filter((t) => t.type === 'TOPUP').map((t) => t.paymentMethod?.name ?? '—')),
  ].sort();
  const acc = new Map<string, Row>();
  for (const t of txs) {
    const day = todayLocal(t.createdAt);
    const k = `${day}|${t.unit.name}`;
    if (!acc.has(k)) {
      acc.set(k, {
        day,
        unit: t.unit.name,
        topupCount: 0,
        ...Object.fromEntries(methods.map((m) => [`m:${m}`, 0])),
        topups: 0,
        chargeCount: 0,
        charges: 0,
        released: 0,
      });
    }
    const r = acc.get(k)!;
    const add = (key: string, n: number) => (r[key] = Number(r[key] ?? 0) + n);
    if (t.type === 'TOPUP') {
      add('topupCount', 1);
      add(`m:${t.paymentMethod?.name ?? '—'}`, t.amount);
      add('topups', t.amount);
    } else if (t.type === 'REFUND') {
      add('topups', t.amount);
    } else if (t.type === 'CHARGE') {
      add('chargeCount', 1);
      add('charges', -t.amount);
    } else if (t.type === 'VOID') {
      add('chargeCount', -1);
      add('charges', -t.amount);
    } else if (t.type === 'RELEASE') {
      add('released', -t.amount);
    }
  }
  const rows = [...acc.values()].sort(
    (a, b) =>
      String(b.day).localeCompare(String(a.day)) || String(a.unit).localeCompare(String(b.unit)),
  );
  const keys = [
    'topupCount',
    ...methods.map((m) => `m:${m}`),
    'topups',
    'chargeCount',
    'charges',
    'released',
  ];
  return {
    title: 'Pulseiras: resumo por dia',
    columns: [
      col('day', 'Dia', 'date'),
      col('unit', 'Unidade'),
      col('topupCount', 'Carregamentos', 'int'),
      ...methods.map((m) => col(`m:${m}`, m, 'money')),
      col('topups', 'Total carregado', 'money'),
      col('chargeCount', 'Consumos', 'int'),
      col('charges', 'Total consumido', 'money'),
      col('released', 'Saldo perdido', 'money'),
    ],
    rows,
    totals: { day: null, unit: 'Total', ...Object.fromEntries(keys.map((k) => [k, sum(rows, k)])) },
    notes:
      'Dia = data local do movimento. Consumido já desconta as anulações. Saldo perdido = saldo que ficava nas pulseiras libertadas (não é devolvido).',
  };
}

/** Artigos consumidos com pulseira (consumos não anulados), pelo preço cobrado. */
export async function wristbandsItems(auth: AuthContext, f: Filters): Promise<Report> {
  const txs = (await loadTxs(auth, f)).filter((t) => t.type === 'CHARGE' && !t.voidedById);
  const acc = new Map<string, Row>();
  for (const t of txs) {
    for (const i of (t.items ?? []) as Item[]) {
      const k = i.code || i.name;
      if (!acc.has(k)) acc.set(k, { code: i.code, name: i.name, qty: 0, amount: 0 });
      const r = acc.get(k)!;
      r.qty = Number(r.qty) + i.qty;
      r.amount = Number(r.amount) + i.qty * i.price;
    }
  }
  const rows = [...acc.values()].sort((a, b) => Number(b.amount) - Number(a.amount));
  const total = sum(rows, 'amount');
  for (const r of rows) r.pct = total ? (Number(r.amount) / total) * 100 : 0;
  return {
    title: 'Pulseiras: artigos consumidos',
    columns: [
      col('code', 'Código'),
      col('name', 'Artigo'),
      col('qty', 'Quantidade', 'qty'),
      col('amount', 'Valor', 'money'),
      col('pct', '% do total', 'pct'),
    ],
    rows,
    totals: {
      code: null,
      name: 'Total',
      qty: sum(rows, 'qty'),
      amount: total,
      pct: total ? 100 : 0,
    },
    notes: 'Valor com IVA, ao preço cobrado na pulseira. Consumos anulados não entram.',
  };
}

/** Todos os movimentos do período, do mais recente para o mais antigo. */
export async function wristbandsTxs(auth: AuthContext, f: Filters): Promise<Report> {
  const txs = (await loadTxs(auth, f)).reverse();
  const names = await userNames(
    auth,
    txs.map((t) => t.userId),
  );
  const rows: Row[] = txs.map((t) => ({
    at: dateTime(t.createdAt),
    unit: t.unit.name,
    code: t.wristband.code,
    holder: t.holderName ?? '',
    type: TYPE_LABEL[t.type] + (t.voidedById ? ' (anulado)' : ''),
    items: ((t.items ?? []) as Item[]).map((i) => `${i.qty}× ${i.name}`).join(', '),
    method: t.paymentMethod?.name ?? '',
    amount: t.amount,
    user: names.get(t.userId) ?? '',
  }));
  return {
    title: 'Pulseiras: movimentos',
    columns: [
      col('at', 'Data e hora'),
      col('unit', 'Unidade'),
      col('code', 'Pulseira'),
      col('holder', 'Cliente'),
      col('type', 'Tipo'),
      col('items', 'Artigos'),
      col('method', 'Meio de pagamento'),
      col('amount', 'Valor no saldo', 'money'),
      col('user', 'Utilizador'),
    ],
    rows,
    notes: `${rows.length} movimentos. Valor no saldo: positivo entra na pulseira, negativo sai.`,
  };
}

type ShiftTotals = {
  received: { name: string; amount: number }[];
  receivedTotal: number;
  charges: number;
  chargeCount: number;
  released: number;
  forfeited: number;
};

/** Fechos de turno da Caixa das pulseiras, fechados dentro do período. */
export async function wristbandsShifts(auth: AuthContext, f: Filters): Promise<Report> {
  const p = period(f);
  const units = scopeUnits(auth, f);
  const shifts = await auth.db.wristbandShift.findMany({
    where: { ...(units && { unitId: { in: units } }), to: { gte: p.gte, lt: p.lt } },
    include: { unit: { select: { name: true } } },
    orderBy: { to: 'desc' },
  });
  const names = await userNames(
    auth,
    shifts.map((s) => s.userId),
  );
  const totals = shifts.map((s) => s.totals as ShiftTotals);
  const methods = [...new Set(totals.flatMap((t) => t.received.map((m) => m.name)))].sort();
  const rows: Row[] = shifts.map((s, i) => {
    const t = totals[i]!;
    return {
      from: dateTime(s.from),
      to: dateTime(s.to),
      unit: s.unit.name,
      user: names.get(s.userId) ?? '',
      ...Object.fromEntries(
        methods.map((m) => [`m:${m}`, t.received.find((x) => x.name === m)?.amount ?? 0]),
      ),
      received: t.receivedTotal,
      chargeCount: t.chargeCount,
      charges: t.charges,
      forfeited: t.forfeited,
    };
  });
  const keys = [...methods.map((m) => `m:${m}`), 'received', 'chargeCount', 'charges', 'forfeited'];
  return {
    title: 'Pulseiras: fechos de turno',
    columns: [
      col('from', 'Início'),
      col('to', 'Fecho'),
      col('unit', 'Unidade'),
      col('user', 'Fechado por'),
      ...methods.map((m) => col(`m:${m}`, m, 'money')),
      col('received', 'Total recebido', 'money'),
      col('chargeCount', 'Consumos', 'int'),
      col('charges', 'Total consumido', 'money'),
      col('forfeited', 'Saldo perdido', 'money'),
    ],
    rows,
    totals: { from: 'Total', ...Object.fromEntries(keys.map((k) => [k, sum(rows, k)])) },
  };
}
