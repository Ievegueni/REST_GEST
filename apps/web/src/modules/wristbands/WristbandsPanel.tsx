import { ArrowDownToLine, ArrowUpFromLine, ShoppingBag, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ErrorBox, Panel, StatCard } from '../../components/ui';
import { useCan, useFeature } from '../../features/session';
import { t } from '../../i18n';
import { formatCell, formatMoney, formatQty, type ColType } from '../../lib/format';
import { useApi } from '../../lib/useApi';

type Report = {
  columns: { key: string; label: string; type: ColType }[];
  rows: Record<string, string | number | null>[];
  totals?: Record<string, string | number | null>;
};

const REPORT_LINKS = [
  ['wristbands-daily', 'Resumo por dia'],
  ['wristbands-items', 'Artigos'],
  ['wristbands-txs', 'Movimentos'],
  ['wristbands-shifts', 'Fechos de turno'],
] as const;

/** Tabela compacta de um relatório (mesmas colunas e totais do ecrã Relatórios). */
function MiniReport({ title, name, data }: { title: string; name: string; data?: Report | null }) {
  const numeric = (t: ColType) => t !== 'text' && t !== 'date';
  return (
    <div className="overflow-x-auto rounded-lg border">
      <div className="flex items-center justify-between border-b bg-gray-50 px-4 py-2 text-sm font-semibold">
        <span>{title}</span>
        <Link
          to={`/relatorios?r=${name}`}
          className="text-xs font-normal text-brand-700 hover:underline"
        >
          Ver completo / Excel / PDF
        </Link>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr>
            {data?.columns.map((c) => (
              <th
                key={c.key}
                className={`px-3 py-2 whitespace-nowrap ${numeric(c.type) ? 'text-right' : 'text-left'}`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {data && data.rows.length === 0 && (
            <tr>
              <td colSpan={data.columns.length} className="px-4 py-6 text-center text-gray-500">
                {t('common.empty')}
              </td>
            </tr>
          )}
          {data?.rows.slice(0, 10).map((r, i) => (
            <tr key={i}>
              {data.columns.map((c) => (
                <td
                  key={c.key}
                  className={`px-3 py-2 whitespace-nowrap ${numeric(c.type) ? 'text-right tabular-nums' : ''}`}
                >
                  {formatCell(c.type, r[c.key])}
                </td>
              ))}
            </tr>
          ))}
          {data?.totals && data.rows.length > 1 && (
            <tr className="bg-gray-50 font-semibold">
              {data.columns.map((c) => (
                <td
                  key={c.key}
                  className={`px-3 py-2 whitespace-nowrap ${numeric(c.type) ? 'text-right tabular-nums' : ''}`}
                >
                  {formatCell(c.type, data.totals![c.key])}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      {data && data.rows.length > 10 && (
        <p className="border-t px-4 py-2 text-xs text-gray-500">
          Mostram-se 10 de {data.rows.length}. O relatório completo tem todos.
        </p>
      )}
    </div>
  );
}

type Summary = {
  topups: number;
  topupsByMethod: { name: string; amount: number }[];
  charges: number;
  chargesNet: number;
  released: number;
  outstanding: number;
  activeWristbands: number;
  items: { code: string; name: string; qty: number; gross: number; net: number }[];
};

/**
 * Painel principal → quadro das pulseiras (mesmo período e unidade do painel): carregamentos,
 * consumos, reembolsos, saldo por usar e artigos vendidos. As vendas já entram no total "Vendas"
 * (sem IVA); aqui mostra-se o que o cliente pagou (com IVA), para controlo do dinheiro.
 */
export function WristbandsPanel({
  from,
  to,
  unitId,
}: {
  from: string;
  to: string;
  unitId: string;
}) {
  const enabled = useFeature('wristbands');
  const allowed = useCan('reports.view');
  const qs = new URLSearchParams({ from, to, ...(unitId && { unitId }) }).toString();
  const on = enabled && allowed;
  const { data, error } = useApi<Summary>(on ? `/wristbands/summary?${qs}` : null);
  const { data: daily } = useApi<Report>(on ? `/reports/wristbands-daily?${qs}` : null);
  const { data: shifts } = useApi<Report>(on ? `/reports/wristbands-shifts?${qs}` : null);
  if (!on) return null;

  return (
    <Panel
      title={t('wb.dash.title')}
      action={
        <div className="flex flex-wrap gap-3 text-xs">
          {REPORT_LINKS.map(([name, label]) => (
            <Link
              key={name}
              to={`/relatorios?r=${name}`}
              className="text-brand-700 hover:underline"
            >
              {label}
            </Link>
          ))}
        </div>
      }
    >
      <ErrorBox>{error}</ErrorBox>
      {data && (
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              icon={ArrowDownToLine}
              tone="emerald"
              label={t('wb.summary.topups')}
              value={formatMoney(data.topups)}
              hint={
                <span className="text-gray-500">
                  {data.topupsByMethod
                    .map((m) => `${m.name}: ${formatMoney(m.amount)}`)
                    .join(' · ')}
                </span>
              }
            />
            <StatCard
              icon={ShoppingBag}
              label={t('wb.summary.charges')}
              value={formatMoney(data.charges)}
              hint={
                <span className="text-gray-500">
                  {t('wb.dash.net', { amount: formatMoney(data.chargesNet) })}
                </span>
              }
            />
            <StatCard
              icon={ArrowUpFromLine}
              tone="amber"
              label={t('wb.summary.released')}
              value={formatMoney(data.released)}
            />
            <StatCard
              icon={Wallet}
              label={t('wb.summary.outstanding')}
              value={formatMoney(data.outstanding)}
              hint={
                <span className="text-gray-500">
                  {t('wb.summary.active', { n: data.activeWristbands })}
                </span>
              }
            />
          </div>

          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50">
                  <th className="px-4 py-2.5 text-left">{t('wb.dash.items')}</th>
                  <th className="px-4 py-2.5 text-right">{t('wb.dash.qty')}</th>
                  <th className="px-4 py-2.5 text-right">{t('common.total')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-gray-500">
                      {t('wb.dash.noSales')}
                    </td>
                  </tr>
                )}
                {data.items.map((i) => (
                  <tr key={i.code}>
                    <td className="px-4 py-2.5">{i.name}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatQty(i.qty)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatMoney(i.gross)}</td>
                  </tr>
                ))}
                {data.items.length > 0 && (
                  <tr className="bg-gray-50 font-semibold">
                    <td className="px-4 py-2.5">{t('common.total')}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {formatQty(data.items.reduce((s, i) => s + i.qty, 0))}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {formatMoney(data.items.reduce((s, i) => s + i.gross, 0))}
                      <div className="text-xs font-normal text-gray-500">
                        {t('wb.dash.net', { amount: formatMoney(data.chargesNet) })}
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <MiniReport title="Resumo por dia" name="wristbands-daily" data={daily} />
          <MiniReport title="Fechos de turno" name="wristbands-shifts" data={shifts} />
        </div>
      )}
    </Panel>
  );
}
