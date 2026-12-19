import { ArrowDownToLine, ArrowUpFromLine, ShoppingBag, Wallet } from 'lucide-react';
import { ErrorBox, Panel, StatCard } from '../../components/ui';
import { useCan, useFeature } from '../../features/session';
import { t } from '../../i18n';
import { formatMoney, formatQty } from '../../lib/format';
import { useApi } from '../../lib/useApi';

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
  const { data, error } = useApi<Summary>(enabled && allowed ? `/wristbands/summary?${qs}` : null);
  if (!enabled || !allowed) return null;

  return (
    <Panel title={t('wb.dash.title')}>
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
        </div>
      )}
    </Panel>
  );
}
