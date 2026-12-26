import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, Smartphone, Copy, Printer, LogOut } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { Button, Card, Field, Modal, Spinner, cx } from './ui';

// Поле кода: 6 цифр из приложения или резервный код XXXXX-XXXXX. Шестая цифра отправляет форму сама
export function CodeInput({ value, onChange, onComplete, className, ...p }) {
  return (
    <input className={cx('input font-mono text-center text-[20px] tracking-[0.25em] h-12', className)} value={value} maxLength={11} placeholder="000000"
      autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} aria-label="Код подтверждения"
      onChange={(e) => {
        const v = e.target.value.replace(/\s/g, '').toUpperCase();
        onChange(v);
        if (/^\d{6}$/.test(v)) onComplete?.(v);
      }} {...p} />
  );
}

const ErrText = ({ text }) => (text ? <div role="alert" className="mt-3 text-[13px] text-red-600 bg-red-50 rounded-lg px-3 py-2">{text}</div> : null);

// Запрос кода перед действием. action(code) выполняет запрос; ошибка сервера показывается здесь же
export function CodeModal({ title = 'Подтвердите, что это вы', text = 'Введите код из приложения-аутентификатора.', action, onClose }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (c) => {
    if (busy || !c) return;
    setBusy(true); setErr('');
    try { await action(c); onClose(); } catch (e) { setErr(e.message); setCode(''); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={title} width={400}
      footer={<><Button onClick={onClose}>Отмена</Button><Button variant="primary" disabled={busy || code.length < 6} onClick={() => submit(code)}>{busy ? 'Проверяю…' : 'Подтвердить'}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); submit(code); }}>
        <p className="text-[13px] text-ink-2 mb-3">{text}</p>
        <CodeInput value={code} onChange={setCode} onComplete={submit} autoFocus />
        <ErrText text={err} />
        <p className="text-[11.5px] text-ink-3 mt-3">Нет телефона под рукой? Подойдёт резервный код.</p>
      </form>
    </Modal>
  );
}

function BackupCodes({ codes }) {
  const { toast } = useApp();
  const copy = async () => {
    try { await navigator.clipboard.writeText(codes.join('\n')); toast('Скопировано'); }
    catch { toast('Браузер не дал скопировать — выделите коды вручную', 'error'); }
  };
  const print = () => {
    const w = window.open('', '_blank');
    if (!w) return toast('Браузер заблокировал окно печати', 'error');
    w.document.write(`<title>Резервные коды CRM</title><h3>Резервные коды CRM</h3><p>Каждый код действует один раз.</p><pre style="font-size:18px;line-height:1.8">${codes.join('\n')}</pre>`);
    w.document.close(); w.print();
  };
  return (
    <div>
      <p className="text-[13px] text-ink-2 mb-3">Сохраните резервные коды. Каждый заменяет код из приложения один раз — пригодятся, если телефон потерян. <b>Больше они не покажутся.</b></p>
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-2xl border border-line bg-canvas/60 p-4 font-mono text-[14px] text-center select-all">{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <div className="flex gap-2 mt-3"><Button size="sm" icon={Copy} onClick={copy}>Скопировать</Button><Button size="sm" icon={Printer} onClick={print}>Распечатать</Button></div>
    </div>
  );
}

// Подключение: (пароль, если вход был давно) → QR и проверка кода → резервные коды
// initial — при переносе на другой телефон ключ уже получен по коду со старого
function SetupWizard({ needPassword, initial, onDone }) {
  const [data, setData] = useState(initial || null);
  const [askPw, setAskPw] = useState(needPassword);
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [done, setDone] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const start = useCallback(async (password) => {
    setBusy(true); setErr('');
    try { setData(await api.post('/auth/2fa/setup', password ? { password } : {})); }
    catch (e) { setErr(e.message); setAskPw(true); }
    setBusy(false);
  }, []);
  useEffect(() => { if (!needPassword && !initial) start(); }, [needPassword, initial, start]);
  const enable = async (c) => {
    if (busy || !c) return;
    setBusy(true); setErr('');
    try { setDone(await api.post('/auth/2fa/enable', { code: c })); }
    catch (e) { setErr(e.message); setCode(''); }
    setBusy(false);
  };

  if (done) return (
    <div>
      <BackupCodes codes={done.backup_codes} />
      <Button variant="primary" className="w-full mt-5" onClick={() => onDone(done.user)}>Я сохранил коды</Button>
    </div>
  );
  if (!data) return askPw ? (
    <form onSubmit={(e) => { e.preventDefault(); start(pw); }}>
      <Field label="Пароль от CRM" hint="Подтвердите, что подключаете двухфакторку вы"><input type="password" className="input" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" autoFocus /></Field>
      <ErrText text={err} />
      <Button variant="primary" className="w-full mt-4" disabled={busy || !pw}>Продолжить</Button>
    </form>
  ) : <Spinner />;
  return (
    <form onSubmit={(e) => { e.preventDefault(); enable(code); }}>
      <ol className="text-[13px] text-ink-2 space-y-1 list-decimal pl-4">
        <li>Установите приложение: Яндекс Ключ, Google Authenticator или любое другое с кодами TOTP.</li>
        <li>Отсканируйте в нём QR-код.</li>
        <li>Введите 6 цифр, которые покажет приложение.</li>
      </ol>
      <img src={data.qr} alt="QR-код для приложения-аутентификатора" width={180} height={180} className="mx-auto my-4 rounded-xl border border-line bg-white" />
      <p className="text-[11.5px] text-ink-3 text-center mb-4">Не сканируется? Введите ключ вручную:<br /><span className="font-mono text-ink-2 select-all break-all">{data.secret.match(/.{1,4}/g).join(' ')}</span></p>
      <CodeInput value={code} onChange={setCode} onComplete={enable} />
      <ErrText text={err} />
      <Button variant="primary" className="w-full mt-4" disabled={busy || code.length < 6}>{busy ? 'Проверяю…' : 'Подключить'}</Button>
    </form>
  );
}

// Экран вместо CRM, пока обязательная двухфакторка не подключена
export function TwofaRequired() {
  const { setUser, logout, toast } = useApp();
  const [st, setSt] = useState(null);
  useEffect(() => { api.get('/auth/2fa').then(setSt).catch((e) => toast(e.message, 'error')); }, [toast]);
  return (
    <div className="min-h-full flex items-center justify-center px-4 py-10">
      <Card className="p-6 w-full max-w-[440px]">
        <div className="flex items-center gap-3 mb-4">
          <span className="size-10 rounded-full bg-brand text-brand-ink grid place-items-center shrink-0"><ShieldCheck size={20} /></span>
          <div><h1 className="text-[17px] font-semibold">Подключите двухфакторную защиту</h1><p className="text-[12.5px] text-ink-3">Без неё войти в CRM нельзя. Займёт пару минут.</p></div>
        </div>
        {!st ? <Spinner /> : <SetupWizard needPassword={st.need_password} onDone={setUser} />}
        <button type="button" onClick={logout} className="mt-4 mx-auto flex items-center gap-1.5 text-[12.5px] text-ink-3 hover:text-ink"><LogOut size={13} />Выйти</button>
      </Card>
    </div>
  );
}

// Карточка в профиле
export function TwofaCard() {
  const { setUser, toast } = useApp();
  const [st, setSt] = useState(null);
  const [ask, setAsk] = useState(null); // move | backup | disable
  const [wizard, setWizard] = useState(null); // { initial? }
  const [codes, setCodes] = useState(null);
  const load = useCallback(() => api.get('/auth/2fa').then(setSt).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  if (!st) return null;
  const actions = {
    move: async (code) => setWizard({ initial: await api.post('/auth/2fa/setup', { code }) }),
    backup: async (code) => { setCodes((await api.post('/auth/2fa/backup', { code })).backup_codes); load(); },
    disable: async (code) => { setUser(await api.post('/auth/2fa/disable', { code })); toast('Двухфакторка отключена'); load(); },
  };
  return (
    <Card className="p-6 mt-4">
      <div className="flex items-center gap-3">
        <h2 className="text-[15px] font-semibold">Двухфакторная защита</h2>
        <span className={cx('inline-flex items-center gap-1.5 text-[12px] font-medium', st.enabled ? 'text-emerald-600' : 'text-ink-3')}><span className={cx('size-2 rounded-full', st.enabled ? 'bg-emerald-500' : 'bg-line')} />{st.enabled ? 'подключена' : 'не подключена'}</span>
      </div>
      <p className="text-[12.5px] text-ink-3 mt-1 mb-3">Код из приложения на телефоне спрашивается при входе и при каждом открытии паролей в базе знаний.
        {st.enabled && <span className={cx(st.backup_left < 3 && 'text-red-600')}> Осталось резервных кодов: {st.backup_left}.</span>}</p>
      <div className="flex flex-wrap gap-2">
        {!st.enabled ? <Button variant="primary" icon={ShieldCheck} onClick={() => setWizard({})}>Подключить</Button> : <>
          <Button icon={Smartphone} onClick={() => setAsk('move')}>Перенести на другой телефон</Button>
          <Button onClick={() => setAsk('backup')}>Новые резервные коды</Button>
          {!st.required && <Button variant="ghost" onClick={() => setAsk('disable')}>Отключить</Button>}
        </>}
      </div>
      {ask && <CodeModal action={actions[ask]} onClose={() => setAsk(null)}
        text={{ move: 'Введите код со старого телефона или резервный код.', backup: 'Прежние резервные коды перестанут действовать.', disable: 'После отключения пароли в базе знаний открыть будет нельзя.' }[ask]} />}
      {wizard && <Modal open onClose={() => setWizard(null)} title={wizard.initial ? 'Новый телефон' : 'Подключение двухфакторки'} width={440}>
        <SetupWizard needPassword={st.need_password} initial={wizard.initial} onDone={(u) => { setUser(u); setWizard(null); load(); toast('Двухфакторка подключена'); }} />
      </Modal>}
      {codes && <Modal open onClose={() => setCodes(null)} title="Резервные коды" width={440}><BackupCodes codes={codes} /></Modal>}
    </Card>
  );
}

// Переключатель для администратора в «Команде»
export function TwofaPolicy() {
  const { user, setUser, toast } = useApp();
  const [st, setSt] = useState(null);
  const [ask, setAsk] = useState(false);
  useEffect(() => { api.get('/auth/2fa').then(setSt).catch(() => {}); }, []);
  if (!st) return null;
  const put = async (required, code) => {
    const r = await api.put('/auth/2fa/required', { required, code });
    setSt((x) => ({ ...x, ...r }));
    if (r.required && !user.twofa) return setUser(await api.get('/auth/me')); // себе тоже нужно подключить
    toast(r.required ? 'Теперь двухфакторка обязательна для всех' : 'Двухфакторка больше не обязательна');
  };
  const toggle = () => (st.required ? setAsk(true) : put(true).catch((e) => toast(e.message, 'error')));
  return (
    <Card className="p-4 mb-3">
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="accent-[var(--color-brand)] size-4 mt-0.5" checked={st.required} onChange={toggle} />
        <span><span className="block text-[13.5px] font-semibold">Двухфакторка обязательна для всех сотрудников</span>
          <span className="block text-[12.5px] text-ink-3 mt-0.5">Кто не подключил, увидит при входе QR-код и не попадёт в CRM, пока не подключит. Пароли в базе знаний открываются только по коду в любом случае.</span></span>
      </label>
      {ask && <CodeModal title="Сделать необязательной" text="Сотрудники смогут входить одним паролем. Подтвердите кодом из приложения." action={(c) => put(false, c)} onClose={() => setAsk(false)} />}
    </Card>
  );
}
