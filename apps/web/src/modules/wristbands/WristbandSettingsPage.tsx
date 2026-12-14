import { useState } from 'react';
import { ConfirmButton } from '../../components/ConfirmButton';
import { buttonCls, ErrorBox, inputBase } from '../../components/ui';
import { useCan } from '../../features/session';
import { t } from '../../i18n';
import { api } from '../../lib/api';
import { useApi } from '../../lib/useApi';
import type { Unit } from '../types';

type Settings = { wristbandVatPct: string | null };

/** Definições → Pulseiras: % de IVA incluído nos preços (a receita entra sem IVA). */
export function WristbandSettingsPage() {
  const { data, error } = useApi<Settings>('/settings');
  return (
    <div className="space-y-6">
      {data ? <Form key={JSON.stringify(data)} initial={data} /> : <ErrorBox>{error}</ErrorBox>}
      <Terminals />
    </div>
  );
}

/** Chave dos terminais por unidade: escreve-se uma vez na app; gerar outra desliga os antigos. */
function Terminals() {
  const manage = useCan('settings.manage');
  const { data: units } = useApi<Unit[]>('/units');
  const [shown, setShown] = useState<{ unitId: string; key: string } | null>(null);
  const [error, setError] = useState('');
  if (!manage) return null;
  return (
    <section className="max-w-md space-y-3 rounded-xl border bg-white p-4 shadow-xs">
      <h2 className="text-sm font-semibold">{t('wb.terminals')}</h2>
      <p className="text-sm text-slate-600">{t('wb.terminalsHint')}</p>
      <ErrorBox>{error}</ErrorBox>
      <ul className="divide-y text-sm">
        {(units ?? [])
          .filter((u) => u.active)
          .map((u) => (
            <li key={u.id} className="space-y-2 py-2">
              <div className="flex items-center justify-between gap-3">
                <span>{u.name}</span>
                <ConfirmButton
                  className="rounded border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50"
                  onConfirm={async () => {
                    setError('');
                    try {
                      const r = await api<{ key: string }>(`/units/${u.id}/wristband-key`, {
                        method: 'POST',
                      });
                      setShown({ unitId: u.id, key: r.key });
                    } catch (x) {
                      setError((x as Error).message);
                    }
                  }}
                >
                  {t('wb.terminalKey')}
                </ConfirmButton>
              </div>
              {shown?.unitId === u.id && (
                <div className="rounded-lg bg-amber-50 p-3">
                  <div className="text-xs text-amber-800">{t('wb.terminalKeyShown')}</div>
                  <div className="font-mono text-xl tracking-widest">{shown.key}</div>
                </div>
              )}
            </li>
          ))}
      </ul>
    </section>
  );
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
