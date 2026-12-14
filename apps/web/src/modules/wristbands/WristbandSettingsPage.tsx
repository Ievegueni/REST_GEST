import { useState } from 'react';
import { buttonCls, ErrorBox, inputBase } from '../../components/ui';
import { useCan } from '../../features/session';
import { t } from '../../i18n';
import { api } from '../../lib/api';
import { useApi } from '../../lib/useApi';

type Settings = { wristbandVatPct: string | null };

/** Definições → Pulseiras: % de IVA incluído nos preços (a receita entra sem IVA). */
export function WristbandSettingsPage() {
  const { data, error } = useApi<Settings>('/settings');
  return data ? <Form key={JSON.stringify(data)} initial={data} /> : <ErrorBox>{error}</ErrorBox>;
}

function Form({ initial }: { initial: Settings }) {
  const manage = useCan('settings.manage');
  const [vat, setVat] = useState(
    initial.wristbandVatPct == null ? '' : String(Number(initial.wristbandVatPct)),
  );
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  return (
    <section className="max-w-md space-y-3 rounded-xl border bg-white p-4 shadow-xs">
      <p className="text-sm text-slate-600">{t('wb.vatHint')}</p>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>{t('wb.vatPct')}</span>
        <input
          type="number"
          min={0}
          max={100}
          step="0.01"
          className={`${inputBase} w-24`}
          disabled={!manage}
          value={vat}
          onChange={(e) => setVat(e.target.value)}
        />
      </label>
      <ErrorBox>{error}</ErrorBox>
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      {manage && (
        <button
          className={buttonCls}
          onClick={async () => {
            setError('');
            setMsg('');
            try {
              await api('/settings', {
                method: 'PATCH',
                body: { wristbandVatPct: vat === '' ? null : Number(vat) },
              });
              setMsg(t('common.saved'));
            } catch (x) {
              setError((x as Error).message);
            }
          }}
        >
          {t('common.save')}
        </button>
      )}
    </section>
  );
}
