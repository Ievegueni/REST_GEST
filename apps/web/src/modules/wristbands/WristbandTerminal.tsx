import { useState, type ReactNode } from 'react';
import { LogOut } from 'lucide-react';
import { buttonCls, ErrorBox, inputBase, inputCls } from '../../components/ui';
import { useCan, useFeature, useSession } from '../../features/session';
import { t } from '../../i18n';
import { ChargeTab, DeskTab } from './WristbandsPage';

/**
 * Terminal das pulseiras (app Android `apps/pulseiras`): ecrã inteiro, sem menu nem marca.
 * Só leitura da pulseira (NFC/QR/código), artigos e cobrança; a Caixa (activar, carregar,
 * reembolsar) aparece a quem tem `wristbands.manage`.
 */
export function WristbandTerminal() {
  const { session, loading, logout, unitId: sessionUnit } = useSession();
  const enabled = useFeature('wristbands');
  const canCharge = useCan('wristbands.charge');
  const canManage = useCan('wristbands.manage');
  const [tab, setTab] = useState<'charge' | 'desk'>('charge');
  const [picked, setPicked] = useState('');

  if (loading) return <Screen />;
  if (!session) return <Login />;

  const units = session.units;
  const unit = picked || sessionUnit || units[0]?.id || '';
  const tabs = [
    ...(canCharge ? (['charge'] as const) : []),
    ...(canManage ? (['desk'] as const) : []),
  ];
  const current = tabs.includes(tab) ? tab : tabs[0];

  return (
    <Screen>
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b bg-white px-3 py-2">
        {units.length > 1 ? (
          <select
            aria-label={t('wb.unit')}
            className={`${inputBase} min-w-0 flex-1`}
            value={unit}
            onChange={(e) => setPicked(e.target.value)}
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="flex-1 truncate font-semibold">{units[0]?.name}</span>
        )}
        <span className="hidden truncate text-sm text-gray-500 sm:block">{session.user.name}</span>
        <button
          className="rounded-lg p-2 text-gray-500 hover:bg-gray-100"
          aria-label={t('wb.logout')}
          onClick={logout}
        >
          <LogOut className="size-5" />
        </button>
      </header>
      {tabs.length > 1 && (
        <div className="flex gap-1 border-b bg-white p-1">
          {tabs.map((x) => (
            <button
              key={x}
              onClick={() => setTab(x)}
              className={`flex-1 rounded-md py-2.5 text-sm font-medium ${
                current === x ? 'bg-brand-600 text-white' : 'text-gray-600'
              }`}
            >
              {t(`wb.tab.${x}`)}
            </button>
          ))}
        </div>
      )}
      <main className="p-3">
        {!enabled || !current ? (
          <ErrorBox>{t('wb.noAccess')}</ErrorBox>
        ) : !unit ? null : current === 'charge' ? (
          <ChargeTab key={unit} unitId={unit} />
        ) : (
          <DeskTab key={unit} unitId={unit} />
        )}
      </main>
    </Screen>
  );
}

function Screen({ children }: { children?: ReactNode }) {
  return <div className="min-h-dvh bg-gray-50">{children}</div>;
}

/** Entrada simples (sem a marca da plataforma): utilizador do perfil Bar ou Caixa. */
function Login() {
  const { login } = useSession();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Screen>
      <form
        className="mx-auto max-w-sm space-y-4 p-6 pt-20"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await login(username.trim(), password);
          } catch (x) {
            setError((x as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1 className="text-center text-2xl font-semibold">{t('nav.wristbands')}</h1>
        <input
          className={inputCls}
          placeholder={t('wb.username')}
          autoCapitalize="none"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <input
          className={inputCls}
          type="password"
          placeholder={t('wb.password')}
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <ErrorBox>{error}</ErrorBox>
        <button className={`${buttonCls} w-full py-3`} disabled={busy || !username || !password}>
          {t('wb.login')}
        </button>
      </form>
    </Screen>
  );
}
