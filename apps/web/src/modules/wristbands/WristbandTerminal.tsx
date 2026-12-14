import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, Delete, UserRound, Users } from 'lucide-react';
import { buttonCls, ErrorBox, inputCls, secondaryCls } from '../../components/ui';
import { useCan, useFeature, useSession } from '../../features/session';
import { t } from '../../i18n';
import { api, ApiError } from '../../lib/api';
import { ChargeTab, DeskTab } from './WristbandsPage';

/**
 * Terminal das pulseiras (app Android `apps/pulseiras`): ecrã inteiro, sem menu nem marca.
 * 1. Liga-se uma vez à unidade com a chave do terminal (Definições → Pulseiras).
 * 2. Escolhe-se o utilizador num botão e entra-se com o PIN de 4 números (teclado no ecrã).
 * 3. Cobrar (e Caixa, a quem tem `wristbands.manage`) nessa unidade. A sessão não expira
 *    por inactividade: fica até alguém carregar em "Trocar utilizador".
 */
type TerminalInfo = { unit: { id: string; name: string }; users: { id: string; name: string }[] };

const KEY = 'restgest.terminalKey';
const readKey = () => {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
};
const saveKey = (k: string) => {
  try {
    if (k) localStorage.setItem(KEY, k);
    else localStorage.removeItem(KEY);
  } catch {
    /* sem armazenamento: pede a chave outra vez ao abrir */
  }
};
const keyHeader = (k: string) => ({ 'x-terminal-key': k });

export function WristbandTerminal() {
  const { session, loading } = useSession();
  const [key, setKey] = useState(readKey);
  const [info, setInfo] = useState<TerminalInfo | null>(null);
  const [error, setError] = useState('');

  const loadInfo = useCallback(
    (k: string) =>
      api<TerminalInfo>('/auth/terminal-users', { headers: keyHeader(k) }).then(
        (d) => {
          setInfo(d);
          setError('');
          return true;
        },
        (e: Error) => {
          // chave apagada ou gerada outra: volta a pedir a chave
          if (e instanceof ApiError && e.status === 401) {
            saveKey('');
            setKey('');
          }
          setError(e.message);
          return false;
        },
      ),
    [],
  );
  useEffect(() => {
    if (key) void loadInfo(key);
  }, [key, loadInfo]);

  if (loading) return <Screen />;
  if (!key)
    return (
      <Pair
        onPair={async (k) => {
          if (!(await loadInfo(k))) return;
          saveKey(k);
          setKey(k);
        }}
        error={error}
      />
    );
  if (!session)
    return <UserPick info={info} error={error} terminalKey={key} onRefresh={() => loadInfo(key)} />;
  return <Working unit={info?.unit ?? null} />;
}

function Screen({ children }: { children?: ReactNode }) {
  return <div className="terminal-dark min-h-dvh bg-gray-50">{children}</div>;
}

/** Primeira vez: chave do terminal desta unidade (o gerente gera-a no RestoGest). */
function Pair({ onPair, error }: { onPair: (key: string) => Promise<void>; error: string }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Screen>
      <form
        className="mx-auto max-w-sm space-y-4 p-6 pt-20"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await onPair(value.trim().toUpperCase());
          setBusy(false);
        }}
      >
        <h1 className="text-center text-2xl font-semibold">{t('wb.term.pairTitle')}</h1>
        <p className="text-center text-sm text-gray-500">{t('wb.term.pairHint')}</p>
        <input
          className={`${inputCls} text-center font-mono text-lg tracking-widest`}
          placeholder="XXXX-XXXX-XXXX"
          autoCapitalize="characters"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <ErrorBox>{error}</ErrorBox>
        <button className={`${buttonCls} w-full py-3`} disabled={busy || !value.trim()}>
          {t('wb.term.pair')}
        </button>
      </form>
    </Screen>
  );
}

/** Ecrã de entrada: um botão por utilizador; ao tocar, teclado do PIN. */
function UserPick({
  info,
  error,
  terminalKey,
  onRefresh,
}: {
  info: TerminalInfo | null;
  error: string;
  terminalKey: string;
  onRefresh: () => void;
}) {
  const [user, setUser] = useState<{ id: string; name: string } | null>(null);
  if (user) return <PinPad user={user} terminalKey={terminalKey} onBack={() => setUser(null)} />;
  return (
    <Screen>
      <div className="mx-auto max-w-2xl space-y-4 p-4 pt-8">
        <h1 className="text-center text-xl font-semibold">
          {info?.unit.name ?? ''}
          <span className="block text-sm font-normal text-gray-500">{t('wb.term.whoAreYou')}</span>
        </h1>
        <ErrorBox>{error}</ErrorBox>
        {info && info.users.length === 0 && (
          <p className="text-center text-sm text-gray-500">{t('wb.term.noUsers')}</p>
        )}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {info?.users.map((u) => (
            <button
              key={u.id}
              onClick={() => setUser(u)}
              className="flex flex-col items-center gap-2 rounded-xl border bg-white p-5 shadow-xs active:bg-brand-50"
            >
              <span className="flex size-14 items-center justify-center rounded-full bg-brand-100 text-xl font-semibold text-brand-700">
                {u.name.trim().charAt(0).toUpperCase()}
              </span>
              <span className="line-clamp-2 text-center font-medium">{u.name}</span>
            </button>
          ))}
        </div>
        <button className={`${secondaryCls} mx-auto flex`} onClick={onRefresh}>
          <Users className="size-4" />
          {t('wb.term.refresh')}
        </button>
      </div>
    </Screen>
  );
}

const PIN_LEN = 4;

function PinPad({
  user,
  terminalKey,
  onBack,
}: {
  user: { id: string; name: string };
  terminalKey: string;
  onBack: () => void;
}) {
  const { loginWithToken } = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const press = async (d: string) => {
    if (busy || pin.length >= PIN_LEN) return;
    const next = pin + d;
    setPin(next);
    setError('');
    if (next.length < PIN_LEN) return;
    setBusy(true);
    try {
      const { accessToken } = await api<{ accessToken: string }>('/auth/pin-login', {
        body: { userId: user.id, pin: next },
        headers: keyHeader(terminalKey),
      });
      await loginWithToken(accessToken);
    } catch (e) {
      setError((e as Error).message);
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const key = (id: string, label: ReactNode, onClick: () => void, aria?: string) => (
    <button
      key={id}
      type="button"
      aria-label={aria}
      onClick={onClick}
      disabled={busy}
      className="flex h-20 items-center justify-center rounded-2xl border bg-white text-3xl font-medium shadow-xs active:bg-brand-50 disabled:opacity-50"
    >
      {label}
    </button>
  );

  return (
    <Screen>
      <div className="mx-auto max-w-sm space-y-5 p-4 pt-6">
        <button className="flex items-center gap-1 text-sm text-gray-500" onClick={onBack}>
          <ArrowLeft className="size-4" />
          {t('wb.term.back')}
        </button>
        <div className="flex flex-col items-center gap-2">
          <UserRound className="size-10 text-gray-400" />
          <div className="text-lg font-semibold">{user.name}</div>
          <div className="text-sm text-gray-500">{t('wb.term.enterPin')}</div>
        </div>
        <div className="flex justify-center gap-4" aria-label={t('wb.term.enterPin')}>
          {Array.from({ length: PIN_LEN }, (_, i) => (
            <span
              key={i}
              className={`size-4 rounded-full ${i < pin.length ? 'bg-brand-600' : 'bg-gray-300'}`}
            />
          ))}
        </div>
        {/* espaço fixo: a mensagem não desloca o teclado (toques errados) */}
        <p role="alert" className="h-5 text-center text-sm font-medium text-red-600">
          {error}
        </p>
        <div className="grid grid-cols-3 gap-3">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, d, () => void press(d)))}
          <span />
          {key('0', '0', () => void press('0'))}
          {key(
            'del',
            <Delete className="size-6" />,
            () => setPin(pin.slice(0, -1)),
            t('wb.term.erase'),
          )}
        </div>
      </div>
    </Screen>
  );
}

/** Terminal a trabalhar: unidade fixa (a do terminal), Cobrar e Caixa conforme o perfil. */
function Working({ unit }: { unit: { id: string; name: string } | null }) {
  const { session, logout } = useSession();
  const enabled = useFeature('wristbands');
  const canCharge = useCan('wristbands.charge');
  const canManage = useCan('wristbands.manage');
  const [tab, setTab] = useState<'charge' | 'desk'>('charge');
  const tabs = [
    ...(canCharge ? (['charge'] as const) : []),
    ...(canManage ? (['desk'] as const) : []),
  ];
  const current = tabs.includes(tab) ? tab : tabs[0];
  const unitId = unit?.id ?? session?.units[0]?.id ?? '';

  return (
    <Screen>
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b bg-white px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{session?.user.name}</div>
          <div className="truncate text-xs text-gray-500">{unit?.name}</div>
        </div>
        <button className={secondaryCls} onClick={logout}>
          <Users className="size-4" />
          {t('wb.term.switchUser')}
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
        ) : !unitId ? null : current === 'charge' ? (
          <ChargeTab key={unitId} unitId={unitId} />
        ) : (
          <DeskTab key={unitId} unitId={unitId} />
        )}
      </main>
    </Screen>
  );
}
