import { useCallback, useState, type ReactNode } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Minus,
  Plus,
  Printer,
  QrCode,
  ShoppingBag,
  Wallet,
} from 'lucide-react';
import { ConfirmButton } from '../../components/ConfirmButton';
import {
  Badge,
  buttonCls,
  cardCls,
  ErrorBox,
  inputBase,
  inputCls,
  PageHeader,
  secondaryCls,
  StatCard,
  tableCls,
  tdCls,
  thCls,
} from '../../components/ui';
import { useCan, useSession } from '../../features/session';
import { t, type TKey } from '../../i18n';
import { api, apiDownload, ApiError } from '../../lib/api';
import { formatDateTime, formatMoney } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import { today } from '../hr/types';
import { UnitSelect, useUnitChoice } from '../hr/UnitSelect';
import { Scanner } from './Scanner';
import {
  canAutoPrint,
  printCharge,
  printOrder,
  printShift,
  printStatement,
  printTopup,
} from './receipt';

type Status = 'FREE' | 'ACTIVE' | 'BLOCKED';
type TxType = 'TOPUP' | 'CHARGE' | 'VOID' | 'REFUND' | 'TRANSFER' | 'RELEASE';
type Tx = {
  id: string;
  type: TxType;
  amount: number;
  createdAt: string;
  voidedById: string | null;
  holderName: string | null;
  items: { name: string; qty: number; price: number }[] | null;
};
type Wristband = {
  id: string;
  code: string;
  status: Status;
  holderName: string | null;
  phone: string | null;
  balance: number;
  updatedAt: string;
  txs: Tx[];
};
/** artigo do menu da unidade (catálogo do POS ou ficha técnica); preço com IVA */
export type MenuItem = { id: string; code: string; name: string; price: number };
type PaymentMethod = { id: string; name: string; active: boolean };

const statusTone = { FREE: 'gray', ACTIVE: 'emerald', BLOCKED: 'red' } as const;
/** id da cobrança: o mesmo enquanto não for aceite, para repetir sem cobrar duas vezes */
const newRef = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

type Tab = 'charge' | 'desk' | 'bands' | 'txs';

/** Pulseiras (telemóvel/tablet): cobrar no bar, caixa (activar/carregar/reembolsar), lista e movimentos. */
export function WristbandsPage() {
  const canCharge = useCan('wristbands.charge');
  const canManage = useCan('wristbands.manage');
  const tabs = [
    ...(canCharge ? (['charge'] as const) : []),
    ...(canManage ? (['desk', 'bands', 'txs'] as const) : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0] ?? 'charge');
  const [unitId, setUnitId] = useState('');
  const { units, unit } = useUnitChoice(unitId);

  return (
    <div className="max-w-4xl">
      <PageHeader title={t('nav.wristbands')} subtitle={t('wb.subtitle')}>
        {units.length > 1 && <UnitSelect value={unit} units={units} onChange={setUnitId} />}
      </PageHeader>
      {tabs.length > 1 && (
        <div className="mb-5 flex flex-wrap gap-1 rounded-lg border border-gray-200 bg-white p-0.5 shadow-xs">
          {tabs.map((x) => (
            <button
              key={x}
              onClick={() => setTab(x)}
              className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition ${
                tab === x ? 'bg-brand-600 text-white' : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              {t(`wb.tab.${x}` as TKey)}
            </button>
          ))}
        </div>
      )}
      {unit && tab === 'charge' && <ChargeTab unitId={unit} />}
      {unit && tab === 'desk' && <DeskTab unitId={unit} />}
      {tab === 'bands' && <BandsTab />}
      {tab === 'txs' && <TxsTab unitId={unit} />}
    </div>
  );
}

/** Dados comuns dos talões (empresa, logotipo, unidade, quem atende). */
function useReceiptInfo(unitId: string) {
  const { session } = useSession();
  return {
    tenant: session?.tenant.name ?? '',
    logoUrl: session?.tenant.logoUrl ?? null,
    unit: session?.units.find((u) => u.id === unitId)?.name ?? '',
    operator: session?.user.name ?? '',
  };
}

type Sale = {
  orderNo: number;
  at: string;
  band: { code: string; holderName: string | null };
  items: { name: string; qty: number; price: number }[];
  total: number;
  balance: number;
};

/** Lê uma pulseira e guarda-a; `reset` volta ao leitor. */
function useBand() {
  const [band, setBand] = useState<Wristband | null>(null);
  const [error, setError] = useState('');
  /** código lido que não está registado (pulseira NFC nova) */
  const [unknown, setUnknown] = useState('');
  const onCode = useCallback(async (code: string) => {
    setError('');
    setUnknown('');
    try {
      setBand(await api<Wristband>(`/wristbands/${code}`));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnknown(code);
      setError((e as Error).message);
    }
  }, []);
  const reset = () => {
    setBand(null);
    setError('');
    setUnknown('');
  };
  return { band, setBand, error, setError, unknown, onCode, reset };
}

function BandCard({ band, onReset }: { band: Wristband; onReset: () => void }) {
  return (
    <div className={`${cardCls} flex flex-wrap items-center gap-4 p-4`}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm text-gray-500">{band.code}</span>
          <Badge tone={statusTone[band.status]}>{t(`wb.status.${band.status}` as TKey)}</Badge>
        </div>
        <div className="truncate text-lg font-semibold">{band.holderName ?? t('wb.noHolder')}</div>
        {band.phone && <div className="text-sm text-gray-500">{band.phone}</div>}
      </div>
      <div className="text-right">
        <div className="text-sm text-gray-500">{t('wb.balance')}</div>
        <div className="text-2xl font-semibold tabular-nums">{formatMoney(band.balance)}</div>
      </div>
      <button className={secondaryCls} onClick={onReset}>
        {t('wb.another')}
      </button>
    </div>
  );
}

// ---------- Cobrar (bar / restaurante)

export function ChargeTab({ unitId }: { unitId: string }) {
  const { band, setBand, error, setError, onCode, reset } = useBand();
  const { data: menu } = useApi<MenuItem[]>(`/wristbands/menu?unitId=${unitId}`);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [ref, setRef] = useState(newRef);
  const [search, setSearch] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const info = useReceiptInfo(unitId);
  const [sale, setSale] = useState<Sale | null>(null);
  const [printError, setPrintError] = useState('');
  const printSale = async (s: Sale, what: 'order' | 'receipt') => {
    setPrintError('');
    try {
      if (what === 'order') await printOrder({ ...info, ...s, holderName: s.band.holderName });
      else await printCharge({ ...info, ...s });
    } catch (e) {
      setPrintError(t('wb.print.error', { msg: (e as Error).message }));
    }
  };

  const add = (id: string, n: number) =>
    setCart((c) => {
      const q = (c[id] ?? 0) + n;
      const { [id]: _, ...rest } = c;
      return q > 0 ? { ...rest, [id]: q } : rest;
    });
  const byId = new Map((menu ?? []).map((m) => [m.id, m]));
  const lines = Object.entries(cart).flatMap(([id, qty]) => {
    const item = byId.get(id);
    return item ? [{ item, qty }] : [];
  });
  const total = lines.reduce((s, l) => s + l.item.price * l.qty, 0);
  const next = () => {
    reset();
    setCart({});
    setDone('');
    setRef(newRef());
  };

  if (!band)
    return (
      <>
        <ErrorBox>{error}</ErrorBox>
        <Scanner onCode={onCode} />
      </>
    );

  const q = search.trim().toLowerCase();
  const shown = (menu ?? []).filter(
    (m) => !q || m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q),
  );

  return (
    <div className="space-y-4">
      <BandCard band={band} onReset={next} />
      {band.status === 'ACTIVE' && !done && (
        <button
          className={`${secondaryCls} w-full py-3`}
          onClick={async () => {
            setPrintError('');
            try {
              await printStatement({ ...info, at: new Date().toISOString(), band });
            } catch (e) {
              setPrintError(t('wb.print.error', { msg: (e as Error).message }));
            }
          }}
        >
          <Printer className="size-5" />
          {t('wb.print.statement')}
        </button>
      )}
      {!done && printError && <p className="text-sm text-red-600">{printError}</p>}
      {band.status === 'FREE' && <ErrorBox>{t('wb.notActive')}</ErrorBox>}
      {band.status === 'BLOCKED' && <ErrorBox>{t('wb.blocked')}</ErrorBox>}
      {done && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-emerald-50 p-4 text-emerald-800">
          <span className="font-medium">{done}</span>
          <button className={buttonCls} onClick={next}>
            {t('wb.next')}
          </button>
          {sale && (
            <div className="flex w-full gap-2">
              <button
                className={`${secondaryCls} flex-1 py-3`}
                onClick={() => printSale(sale, 'order')}
              >
                <Printer className="size-5" />
                {t('wb.print.order')}
              </button>
              <button
                className={`${secondaryCls} flex-1 py-3`}
                onClick={() => printSale(sale, 'receipt')}
              >
                <Printer className="size-5" />
                {t('wb.print.receipt')}
              </button>
            </div>
          )}
          {printError && <p className="w-full text-sm text-red-600">{printError}</p>}
        </div>
      )}
      {band.status === 'ACTIVE' && !done && (
        <>
          {/* artigos primeiro e cesto fixo em baixo: o cesto a crescer não desloca os artigos (toques errados) */}
          <input
            className={inputCls}
            placeholder={t('common.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {shown.map((m) => (
              <button
                key={m.id}
                onClick={() => add(m.id, 1)}
                className={`${cardCls} relative min-h-24 p-4 text-left transition hover:border-brand-400 active:bg-brand-50`}
              >
                <div className="line-clamp-2 pr-6 text-base font-medium">{m.name}</div>
                <div className="mt-1 text-base text-gray-500 tabular-nums">
                  {formatMoney(m.price)}
                </div>
                {cart[m.id] && (
                  <span className="absolute top-2 right-2 rounded-full bg-brand-600 px-2 text-xs font-semibold text-white">
                    {cart[m.id]}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className={`${cardCls} sticky bottom-0 z-10 space-y-2 p-4 shadow-lg`}>
            {lines.length === 0 && <p className="text-sm text-gray-500">{t('wb.cartEmpty')}</p>}
            <div className="max-h-40 space-y-2 overflow-y-auto">
              {lines.map(({ item, qty }) => (
                <div key={item.id} className="flex items-center gap-2 text-base">
                  <span className="flex-1 truncate">{item.name}</span>
                  <button
                    className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-gray-300 bg-white active:bg-brand-50"
                    aria-label="-1"
                    onClick={() => add(item.id, -1)}
                  >
                    <Minus className="size-6" />
                  </button>
                  <span className="w-8 text-center text-lg font-semibold tabular-nums">{qty}</span>
                  <button
                    className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-gray-300 bg-white active:bg-brand-50"
                    aria-label="+1"
                    onClick={() => add(item.id, 1)}
                  >
                    <Plus className="size-6" />
                  </button>
                  <span className="w-24 text-right tabular-nums">
                    {formatMoney(item.price * qty)}
                  </span>
                </div>
              ))}
            </div>
            <ErrorBox>{error}</ErrorBox>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <span
                className={`text-sm ${total > band.balance ? 'font-medium text-red-600' : 'text-gray-500'}`}
              >
                {total > band.balance
                  ? t('wb.insufficient')
                  : t('wb.after', { balance: formatMoney(band.balance - total) })}
              </span>
              <button
                className={`${buttonCls} px-6 py-3 text-base`}
                disabled={!total || total > band.balance || busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    const r = await api<{
                      wristband: Wristband;
                      orderNo: number;
                      tx: { createdAt: string; items: Sale['items'] };
                    }>(`/wristbands/${band.code}/charge`, {
                      body: {
                        unitId,
                        clientRef: ref,
                        items: lines.map((l) => ({ id: l.item.id, qty: l.qty })),
                      },
                    });
                    setBand(r.wristband);
                    setDone(
                      t('wb.charged', {
                        amount: formatMoney(total),
                        balance: formatMoney(r.wristband.balance),
                      }),
                    );
                    setCart({});
                    setRef(newRef());
                    const s: Sale = {
                      orderNo: r.orderNo,
                      at: r.tx.createdAt,
                      band: { code: r.wristband.code, holderName: r.wristband.holderName },
                      items: r.tx.items,
                      total,
                      balance: r.wristband.balance,
                    };
                    setSale(s);
                    // no terminal sai logo só o pedido; o talão do cliente fica no botão
                    if (canAutoPrint()) void printSale(s, 'order');
                  } catch (e) {
                    setError((e as Error).message); // mesma ref: repetir não cobra duas vezes
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t('wb.charge', { amount: formatMoney(total) })}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---------- Caixa (activar, carregar, reembolsar, transferir, anular)

export function DeskTab({ unitId }: { unitId: string }) {
  const { band, setBand, error, setError, unknown, onCode, reset } = useBand();
  const { data: allMethods } = useApi<PaymentMethod[]>('/payment-methods');
  const methods = (allMethods ?? []).filter((m) => m.active);
  const [form, setForm] = useState({ holderName: '', phone: '', amount: '', methodId: '' });
  const [transferring, setTransferring] = useState(false);
  const [busy, setBusy] = useState(false);
  const methodId = form.methodId || methods[0]?.id || '';

  const info = useReceiptInfo(unitId);
  const [topupSlip, setTopupSlip] = useState<Parameters<typeof printTopup>[0] | null>(null);
  const [printError, setPrintError] = useState('');
  const printSlip = async (slip: Parameters<typeof printTopup>[0]) => {
    setPrintError('');
    try {
      await printTopup(slip);
    } catch (e) {
      setPrintError(t('wb.print.error', { msg: (e as Error).message }));
    }
  };
  /** carregamento feito: guarda o talão e, no terminal, imprime-o logo */
  const afterTopup = (amount: number) => (b: Wristband) => {
    const slip = {
      ...info,
      at: new Date().toISOString(),
      band: { code: b.code, holderName: b.holderName },
      amount,
      method: methods.find((m) => m.id === methodId)?.name ?? '',
      balance: b.balance,
    };
    setTopupSlip(slip);
    if (canAutoPrint()) void printSlip(slip);
  };

  const run = async (path: string, body: object, after?: (b: Wristband) => void) => {
    setBusy(true);
    setError('');
    try {
      const b = await api<Wristband>(`/wristbands${path}`, { body: { unitId, ...body } });
      setBand(b);
      after?.(b);
      setForm({ holderName: '', phone: '', amount: '', methodId: form.methodId });
      setTransferring(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const onNewBand = useCallback(
    (toCode: string) => band && run(`/${band.code}/transfer`, { toCode }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run lê o resto do estado; o leitor só reinicia ao mudar de pulseira
    [band?.code, unitId],
  );

  if (!band)
    return (
      <div className="space-y-3">
        <ErrorBox>{error}</ErrorBox>
        {unknown && (
          <button
            className={`${buttonCls} w-full py-3`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                setBand(await api<Wristband>(`/wristbands/${unknown}/register`, { body: {} }));
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('wb.register', { code: unknown })}
          </button>
        )}
        <Scanner onCode={onCode} />
        <ShiftClose unitId={unitId} />
      </div>
    );

  const methodSelect = (
    <label className="space-y-1 text-sm">
      <span>{t('wb.method')}</span>
      <select
        className={inputCls}
        value={methodId}
        onChange={(e) => setForm({ ...form, methodId: e.target.value })}
      >
        {methods.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
  const amountInput = (label: TKey) => (
    <label className="space-y-1 text-sm">
      <span>{t(label)}</span>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        className={inputCls}
        value={form.amount}
        onChange={(e) => setForm({ ...form, amount: e.target.value })}
      />
    </label>
  );
  const amount = Number(form.amount) || 0;

  return (
    <div className="space-y-4">
      <BandCard band={band} onReset={reset} />
      <ErrorBox>{error}</ErrorBox>
      {topupSlip && topupSlip.band.code === band.code && (
        <button className={`${secondaryCls} w-full py-3`} onClick={() => printSlip(topupSlip)}>
          <Printer className="size-5" />
          {t('wb.print.topup', { amount: formatMoney(topupSlip.amount) })}
        </button>
      )}
      {printError && <p className="text-sm text-red-600">{printError}</p>}
      {band.status === 'BLOCKED' && <ErrorBox>{t('wb.blocked')}</ErrorBox>}

      {band.status === 'FREE' && (
        <Section title={t('wb.activate')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span>{t('wb.holder')}</span>
              <input
                className={inputCls}
                value={form.holderName}
                onChange={(e) => setForm({ ...form, holderName: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span>{t('wb.phone')}</span>
              <input
                type="tel"
                className={inputCls}
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </label>
            {amountInput('wb.initialAmount')}
            {methodSelect}
          </div>
          <button
            className={buttonCls}
            disabled={busy}
            onClick={() =>
              run(
                `/${band.code}/activate`,
                {
                  holderName: form.holderName,
                  phone: form.phone,
                  ...(amount > 0 && { amount, paymentMethodId: methodId }),
                },
                amount > 0 ? afterTopup(amount) : undefined,
              )
            }
          >
            {t('wb.activate')}
          </button>
        </Section>
      )}

      {band.status === 'ACTIVE' && (
        <>
          <Section title={t('wb.topup')}>
            <div className="grid gap-3 sm:grid-cols-2">
              {amountInput('wb.amount')}
              {methodSelect}
            </div>
            <button
              className={buttonCls}
              disabled={busy || amount <= 0}
              onClick={() =>
                run(
                  `/${band.code}/topup`,
                  { amount, paymentMethodId: methodId },
                  afterTopup(amount),
                )
              }
            >
              <ArrowDownToLine className="size-4" />
              {t('wb.topup')}
            </button>
          </Section>

          <Section title={t('wb.release')}>
            <p className="text-sm text-gray-500">
              {band.balance > 0
                ? t('wb.releaseHint', { amount: formatMoney(band.balance) })
                : t('wb.releaseHintEmpty')}
            </p>
            <ConfirmButton onConfirm={() => run(`/${band.code}/release`, {})}>
              <span className="inline-flex items-center gap-2">
                <ArrowUpFromLine className="size-4" />
                {t('wb.release')}
              </span>
            </ConfirmButton>
          </Section>

          <Section title={t('wb.transfer')}>
            <p className="text-sm text-gray-500">{t('wb.transferHint')}</p>
            {transferring ? (
              <Scanner onCode={onNewBand} />
            ) : (
              <button className={secondaryCls} onClick={() => setTransferring(true)}>
                {t('wb.scan')}
              </button>
            )}
          </Section>
        </>
      )}

      <History
        txs={band.txs}
        onVoid={band.status === 'ACTIVE' ? (id) => run(`/tx/${id}/void`, {}) : undefined}
      />
    </div>
  );
}

type ShiftTotals = {
  received: { name: string; amount: number; count: number }[];
  receivedTotal: number;
  topups: number;
  charges: number;
  chargeCount: number;
  released: number;
  forfeited: number;
};
type CurrentShift = {
  from: string;
  to: string;
  totals: ShiftTotals;
  last: { id: string; to: string; userName: string | null } | null;
};
type ClosedShift = { from: string; to: string; totals: ShiftTotals; userName: string | null };

/**
 * Fecho do turno (Caixa): totais do que entrou com as pulseiras desde o fecho anterior desta
 * unidade. Fechar grava os totais, imprime o talão e o turno seguinte começa do zero.
 */
function ShiftClose({ unitId }: { unitId: string }) {
  const info = useReceiptInfo(unitId);
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState<CurrentShift | null>(null);
  const [closed, setClosed] = useState<ClosedShift | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      setShift(await api<CurrentShift>(`/wristbands/shift?unitId=${unitId}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doPrint = async (s: ClosedShift) => {
    setError('');
    try {
      await printShift({ ...info, operator: s.userName ?? info.operator, at: s.to, ...s });
    } catch (e) {
      setError(t('wb.print.error', { msg: (e as Error).message }));
    }
  };
  const close = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await api<ClosedShift>('/wristbands/shift/close', { body: { unitId } });
      setClosed(s);
      setShift(null);
      await doPrint(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <button
        className={`${secondaryCls} w-full py-3`}
        onClick={() => {
          setOpen(true);
          setClosed(null);
          void load();
        }}
      >
        <Wallet className="size-5" />
        {t('wb.shift.button')}
      </button>
    );

  const totals = closed?.totals ?? shift?.totals;
  return (
    <Section title={closed ? t('wb.shift.closed') : t('wb.shift.title')}>
      <ErrorBox>{error}</ErrorBox>
      {(closed ?? shift) && (
        <p className="text-sm text-gray-500">
          {t('wb.shift.period', {
            from: formatDateTime((closed ?? shift)!.from),
            to: formatDateTime((closed ?? shift)!.to),
          })}
        </p>
      )}
      {totals && (
        <div className="space-y-1 text-sm">
          {totals.received.length === 0 && <p className="text-gray-500">{t('wb.shift.empty')}</p>}
          {totals.received.map((m) => (
            <div key={m.name} className="flex justify-between gap-2">
              <span>
                {m.name} <span className="text-gray-500">({m.count})</span>
              </span>
              <span className="tabular-nums">{formatMoney(m.amount)}</span>
            </div>
          ))}
          <div className="flex justify-between gap-2 border-t pt-1 text-base font-semibold">
            <span>{t('wb.shift.total')}</span>
            <span className="tabular-nums">{formatMoney(totals.receivedTotal)}</span>
          </div>
          <div className="flex justify-between gap-2 pt-2 text-gray-600">
            <span>{t('wb.shift.charges', { n: totals.chargeCount })}</span>
            <span className="tabular-nums">{formatMoney(totals.charges)}</span>
          </div>
          {totals.released > 0 && (
            <div className="flex justify-between gap-2 text-gray-600">
              <span>{t('wb.shift.released', { n: totals.released })}</span>
              <span className="tabular-nums">{formatMoney(totals.forfeited)}</span>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {closed ? (
          <button className={secondaryCls} onClick={() => doPrint(closed)}>
            <Printer className="size-4" />
            {t('wb.shift.reprint')}
          </button>
        ) : (
          shift && (
            <ConfirmButton onConfirm={close}>
              <span className="inline-flex items-center gap-2">
                <Printer className="size-4" />
                {t('wb.shift.close')}
              </span>
            </ConfirmButton>
          )
        )}
        <button className={secondaryCls} disabled={busy} onClick={() => setOpen(false)}>
          {t('wb.term.back')}
        </button>
      </div>
      {shift?.last && !closed && (
        <p className="text-xs text-gray-500">
          {t('wb.shift.last', {
            at: formatDateTime(shift.last.to),
            user: shift.last.userName ?? '—',
          })}
        </p>
      )}
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={`${cardCls} space-y-3 p-4`}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function History({ txs, onVoid }: { txs: Tx[]; onVoid?: (id: string) => void }) {
  if (!txs.length) return null;
  return (
    <Section title={t('wb.history')}>
      <ul className="divide-y text-sm">
        {txs.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {t(`wb.tx.${x.type}` as TKey)}
                {x.voidedById && <span className="ml-2 text-red-600">({t('wb.voided')})</span>}
              </div>
              <div className="truncate text-xs text-gray-500">
                {formatDateTime(x.createdAt)}
                {x.items && ` · ${x.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}`}
              </div>
            </div>
            <span
              className={`tabular-nums ${x.amount < 0 ? 'text-red-600' : 'text-emerald-700'} ${x.voidedById ? 'line-through' : ''}`}
            >
              {formatMoney(x.amount)}
            </span>
            {onVoid && x.type === 'CHARGE' && !x.voidedById && (
              <ConfirmButton onConfirm={() => onVoid(x.id)}>{t('wb.void')}</ConfirmButton>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ---------- Lista de pulseiras e lotes

function BandsTab() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const qs = new URLSearchParams({ ...(q && { q }), ...(status && { status }) }).toString();
  const { data, error, reload } = useApi<Wristband[]>(`/wristbands?${qs}`);
  const [count, setCount] = useState('50');
  const [err, setErr] = useState('');
  const pdf = (codes: string[]) =>
    apiDownload(`/wristbands/qr.pdf?codes=${codes.join(',')}`, 'pulseiras-qr.pdf').catch(
      (e: Error) => setErr(e.message),
    );

  return (
    <div className="space-y-4">
      <Section title={t('wb.batch')}>
        <p className="text-sm text-gray-500">{t('wb.batchHint')}</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-sm">
            <span className="block">{t('wb.batchCount')}</span>
            <input
              type="number"
              min={1}
              max={200}
              className={`${inputBase} w-28`}
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          </label>
          <button
            className={buttonCls}
            onClick={async () => {
              setErr('');
              try {
                const r = await api<{ codes: string[] }>('/wristbands/batch', {
                  body: { count: Number(count) },
                });
                reload();
                await pdf(r.codes);
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          >
            <QrCode className="size-4" />
            {t('wb.batch')}
          </button>
        </div>
        <ErrorBox>{err}</ErrorBox>
      </Section>

      <div className="flex flex-wrap gap-2">
        <input
          className={`${inputBase} min-w-0 flex-1`}
          placeholder={t('common.search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className={inputBase}
          aria-label="status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t('common.all')}</option>
          {(['ACTIVE', 'FREE', 'BLOCKED'] as const).map((s) => (
            <option key={s} value={s}>
              {t(`wb.status.${s}`)}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox>{error}</ErrorBox>
      <div className="overflow-x-auto rounded-xl border bg-white shadow-xs">
        <table className={tableCls}>
          <thead>
            <tr>
              <th className={thCls}>{t('wb.code')}</th>
              <th className={thCls}>{t('wb.holder')}</th>
              <th className={`${thCls} text-right`}>{t('wb.balance')}</th>
              <th className={thCls} />
            </tr>
          </thead>
          <tbody className="divide-y">
            {(data ?? []).map((w) => (
              <tr key={w.id}>
                <td className={tdCls}>
                  <div className="font-mono">{w.code}</div>
                  <Badge tone={statusTone[w.status]}>{t(`wb.status.${w.status}` as TKey)}</Badge>
                </td>
                <td className={tdCls}>
                  {w.holderName ?? '—'}
                  {w.phone && <div className="text-xs text-gray-500">{w.phone}</div>}
                </td>
                <td className={`${tdCls} text-right tabular-nums`}>{formatMoney(w.balance)}</td>
                <td className={`${tdCls} text-right`}>
                  <button className={secondaryCls} onClick={() => pdf([w.code])}>
                    {t('wb.printQr')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- Movimentos e resumo

type TxRow = Tx & {
  wristband: { code: string };
  paymentMethod: { name: string } | null;
  unit: { name: string };
  userName: string | null;
};
type TxList = {
  txs: TxRow[];
  summary: {
    topups: number;
    charges: number;
    released: number;
    outstanding: number;
    activeWristbands: number;
  };
};

function TxsTab({ unitId }: { unitId: string }) {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const qs = new URLSearchParams({ from, to, ...(unitId && { unitId }) }).toString();
  const { data, error } = useApi<TxList>(`/wristbands/txs?${qs}`);
  const s = data?.summary;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input
          type="date"
          aria-label={t('reports.from')}
          className={inputBase}
          value={from}
          max={to}
          onChange={(e) => e.target.value && setFrom(e.target.value)}
        />
        <span>–</span>
        <input
          type="date"
          aria-label={t('reports.to')}
          className={inputBase}
          value={to}
          min={from}
          onChange={(e) => e.target.value && setTo(e.target.value)}
        />
      </div>
      <ErrorBox>{error}</ErrorBox>
      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            icon={ArrowDownToLine}
            label={t('wb.summary.topups')}
            value={formatMoney(s.topups)}
            tone="emerald"
          />
          <StatCard
            icon={ShoppingBag}
            label={t('wb.summary.charges')}
            value={formatMoney(s.charges)}
          />
          <StatCard
            icon={ArrowUpFromLine}
            label={t('wb.summary.released')}
            value={formatMoney(s.released)}
            tone="amber"
          />
          <StatCard
            icon={Wallet}
            label={t('wb.summary.outstanding')}
            value={formatMoney(s.outstanding)}
            hint={t('wb.summary.active', { n: s.activeWristbands })}
          />
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border bg-white shadow-xs">
        <table className={tableCls}>
          <thead>
            <tr>
              <th className={thCls}>{t('common.date')}</th>
              <th className={thCls}>{t('wb.code')}</th>
              <th className={thCls}>{t('wb.holder')}</th>
              <th className={thCls}>{t('wb.method')}</th>
              <th className={thCls}>{t('wb.user')}</th>
              <th className={`${thCls} text-right`}>{t('common.total')}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(data?.txs ?? []).map((x) => (
              <tr key={x.id}>
                <td className={tdCls}>
                  {formatDateTime(x.createdAt)}
                  <div className="text-xs text-gray-500">
                    {t(`wb.tx.${x.type}` as TKey)}
                    {x.voidedById && ` (${t('wb.voided')})`}
                    {x.items && ` · ${x.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}`}
                  </div>
                </td>
                <td className={`${tdCls} font-mono`}>{x.wristband.code}</td>
                <td className={tdCls}>{x.holderName ?? '—'}</td>
                <td className={tdCls}>{x.paymentMethod?.name ?? '—'}</td>
                <td className={tdCls}>{x.userName ?? '—'}</td>
                <td
                  className={`${tdCls} text-right tabular-nums ${x.amount < 0 ? 'text-red-600' : 'text-emerald-700'}`}
                >
                  {formatMoney(x.amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
