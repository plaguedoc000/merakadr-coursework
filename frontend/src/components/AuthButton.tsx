import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ChevronDown, Eye, EyeOff, Loader2, LogIn, LogOut, RefreshCw, Smartphone, User, X } from 'lucide-react'
import { toast } from 'sonner'
import Logo from '@/components/Logo'
import { api, type AuthState, type AuthUser } from '@/lib/api'
import { passwordChecks, validateEmail } from '@/lib/authValidation'
import { startFlidaLogin } from '@/lib/flida'
import { workspaceId } from '@/lib/photos'
import { cn } from '@/lib/utils'

export type AuthControlProps = {
  auth: AuthState | null
  syncing?: boolean
  onLoginSuccess: (user: AuthUser, claimedImages: number) => void
  onLogout: () => Promise<void>
  onSyncNow?: () => Promise<void>
}

const BUTTON =
  'flex h-9 items-center justify-center gap-2 border border-lab-sky/40 px-2.5 whitespace-nowrap transition-colors outline-none hover:bg-lab-blue/15 focus-visible:ring-2 focus-visible:ring-lab-blue focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 sm:px-3'

export { passwordChecks, validateEmail }

// Кнопка входа, меню личного аккаунта с синхронизацией и модальное окно входа/регистрации «МераКадр».
export default function AuthButton({ auth, syncing = false, onLoginSuccess, onLogout, onSyncNow }: AuthControlProps) {
  const [open, setOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [touched, setTouched] = useState({ email: false, password: false, confirm: false })
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => e.persisted && setBusy(false)
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: PointerEvent) => !menuRef.current?.contains(e.target as Node) && setMenuOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  function resetFormState(nextMode: 'login' | 'register') {
    setMode(nextMode)
    setError(null)
    setSubmitted(false)
    setTouched({ email: false, password: false, confirm: false })
    setConfirmPassword('')
  }

  function openModal() {
    setError(null)
    setSubmitted(false)
    setTouched({ email: false, password: false, confirm: false })
    setShowPassword(false)
    setShowConfirm(false)
    setOpen(true)
  }

  const emailErr = validateEmail(email)
  const hasEmail = email.trim().length > 0
  // Пустые поля подсвечиваем только после нажатия «Войти» / «Создать аккаунт»;
  // при уходе с поля проверяем формат только если пользователь уже что-то ввёл.
  const showEmailErr = (submitted || (touched.email && hasEmail)) && emailErr
  const pw = passwordChecks(password)
  const pwValidForRegister = pw.minLen && pw.hasMix
  const showLoginPwErr = mode === 'login' && submitted && !password
  const showRegPwErr = mode === 'register' && (submitted || (touched.password && password.length > 0)) && !pwValidForRegister
  const confirmMismatch =
    mode === 'register' &&
    confirmPassword.length > 0 &&
    confirmPassword !== password &&
    (touched.confirm || submitted || confirmPassword.length >= password.length)
  const showConfirmErr =
    mode === 'register' && (confirmMismatch || (submitted && !confirmPassword))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setSubmitted(true)
    setError(null)

    if (emailErr) return
    if (mode === 'login') {
      if (!password) return
    } else {
      if (!pwValidForRegister) return
      if (password !== confirmPassword) return
    }

    setBusy(true)
    try {
      const cleanEmail = email.trim().toLowerCase()
      const res =
        mode === 'register'
          ? await api.register(cleanEmail, password, name, workspaceId())
          : await api.login(cleanEmail, password, workspaceId())
      setOpen(false)
      setPassword('')
      setConfirmPassword('')
      setSubmitted(false)
      onLoginSuccess(res.user, res.claimed_images ?? 0)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выполнить вход')
    } finally {
      setBusy(false)
    }
  }

  async function loginWithFlida() {
    if (!auth?.flida_client_id || busy) return
    setBusy(true)
    setError(null)
    try {
      await startFlidaLogin(auth.flida_client_id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось войти через внешний сервис')
      setBusy(false)
    }
  }

  async function logout() {
    if (busy) return
    setMenuOpen(false)
    setBusy(true)
    try {
      await onLogout()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось выйти')
    } finally {
      setBusy(false)
    }
  }

  async function syncNow() {
    if (!onSyncNow || syncing) return
    setMenuOpen(false)
    await onSyncNow()
  }

  if (auth?.user) {
    return (
      <div ref={menuRef} className="relative">
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title={`${auth.user.name}${auth.user.email ? ` (${auth.user.email})` : ''} · синхронизация включена`}
          aria-label={`Аккаунт ${auth.user.name}`}
          className={cn(
            'flex h-9 items-center gap-1.5 border border-lab-sky/40 bg-lab-blue/10 px-2.5 text-white transition-colors outline-none hover:bg-lab-blue/20 focus-visible:ring-2 focus-visible:ring-lab-blue focus-visible:ring-inset sm:px-3',
            menuOpen && 'border-lab-blue bg-lab-blue/22',
          )}
        >
          <span className="relative flex items-center justify-center">
            <User className="size-3.5 shrink-0 text-lab-sky" aria-hidden="true" />
            <span
              className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,.9)]"
              aria-hidden="true"
            />
          </span>
          <span className="hidden max-w-36 truncate lg:inline">{auth.user.name}</span>
          <ChevronDown className={cn('size-3 shrink-0 text-lab-text/70 transition-transform', menuOpen && 'rotate-180')} aria-hidden="true" />
        </button>

        {menuOpen && (
          <div
            role="menu"
            className="absolute top-full right-0 z-50 mt-1.5 w-72 border border-[#3549A6] bg-[#0A0D22] p-1 font-sans shadow-[0_14px_40px_rgba(4,5,15,.94),0_0_24px_rgba(53,73,166,.3)]"
          >
            <div className="px-3 py-2.5">
              <div className="truncate text-sm font-semibold text-white">{auth.user.name}</div>
              {auth.user.email && <div className="mt-0.5 truncate font-mono text-[11px] text-lab-sky">{auth.user.email}</div>}
              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-emerald-300/90">
                <Smartphone className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Синхронизация ПК и телефона активна</span>
              </div>
            </div>

            {onSyncNow && (
              <button
                type="button"
                role="menuitem"
                disabled={syncing}
                onClick={() => void syncNow()}
                className="flex w-full items-center gap-2 border-t border-lab-sky/15 px-3 py-2.5 text-left font-mono text-xs text-lab-text transition-colors hover:bg-lab-blue/18 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3.5 shrink-0 text-lab-sky', syncing && 'animate-spin')} aria-hidden="true" />
                <span>{syncing ? 'ОБНОВЛЕНИЕ...' : 'ОБНОВИТЬ БИБЛИОТЕКУ'}</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              disabled={busy}
              onClick={() => void logout()}
              className="flex w-full items-center gap-2 border-t border-lab-sky/15 px-3 py-2.5 text-left font-mono text-xs text-[#FFB3BF] transition-colors hover:bg-lab-red/18 hover:text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : <LogOut className="size-3.5 shrink-0" aria-hidden="true" />}
              <span>ВЫЙТИ ИЗ АККАУНТА</span>
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={openModal}
        disabled={busy}
        title="Войти в аккаунт для синхронизации библиотеки между телефоном и компьютером"
        aria-label="Войти в аккаунт"
        className={BUTTON}
      >
        <LogIn className="size-4 shrink-0" aria-hidden="true" />
        <span className="hidden lg:inline">ВОЙТИ</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-lab-bg/82 p-4 backdrop-blur-[2px]"
          onClick={() => !busy && setOpen(false)}
        >
          <div
            className="max-h-[92dvh] w-full max-w-sm overflow-y-auto border border-[#3549A6] bg-[#0A0D22] p-6 font-sans text-lab-text shadow-[0_20px_60px_rgba(4,5,15,.95),0_0_32px_rgba(81,112,255,.28)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <Logo />
              <button
                type="button"
                disabled={busy}
                onClick={() => setOpen(false)}
                aria-label="Закрыть окно входа"
                className="flex size-8 items-center justify-center border border-lab-sky/30 text-lab-text/70 transition-colors hover:border-lab-sky hover:text-white disabled:opacity-40"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <h2 id="auth-dialog-title" className="mt-4 text-base font-semibold text-white">
              {mode === 'login' ? 'Вход в МераКадр' : 'Регистрация в МераКадр'}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-lab-text/70">
              Снимки и измерения сохраняются в личной библиотеке и автоматически синхронизируются между телефоном и компьютером.
            </p>

            <div className="mt-4 grid grid-cols-2 border border-lab-sky/40 font-mono text-[11px] font-semibold tracking-[.08em]">
              <button
                type="button"
                onClick={() => resetFormState('login')}
                aria-pressed={mode === 'login'}
                className={cn('h-9 transition-colors', mode === 'login' ? 'bg-lab-blue text-white' : 'text-lab-text/70 hover:text-white')}
              >
                ВХОД
              </button>
              <button
                type="button"
                onClick={() => resetFormState('register')}
                aria-pressed={mode === 'register'}
                className={cn('h-9 transition-colors', mode === 'register' ? 'bg-lab-blue text-white' : 'text-lab-text/70 hover:text-white')}
              >
                РЕГИСТРАЦИЯ
              </button>
            </div>

            <form onSubmit={submit} noValidate className="mt-4 flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="auth-email" className="font-mono text-[11px] font-medium tracking-[.06em] text-lab-text/80 uppercase">
                  Электронная почта
                </label>
                <input
                  id="auth-email"
                  type="email"
                  inputMode="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value)
                    if (error) setError(null)
                  }}
                  onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                  autoFocus
                  autoComplete="email"
                  aria-invalid={!!showEmailErr}
                  disabled={busy}
                  placeholder="name@example.com"
                  className={cn(
                    'h-10 border bg-[#070918] px-3 text-sm text-white placeholder:text-lab-text/35 outline-none transition-colors',
                    showEmailErr ? 'border-lab-red focus:border-lab-red' : 'border-lab-sky/40 focus:border-lab-blue',
                  )}
                />
                {showEmailErr && <span className="text-[11px] text-[#FFB3BF]">{emailErr}</span>}
              </div>

              {mode === 'register' && (
                <div className="flex flex-col gap-1">
                  <label htmlFor="auth-name" className="font-mono text-[11px] font-medium tracking-[.06em] text-lab-text/80 uppercase">
                    Имя (необязательно)
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    disabled={busy}
                    placeholder="Как к вам обращаться"
                    className="h-10 border border-lab-sky/40 bg-[#070918] px-3 text-sm text-white placeholder:text-lab-text/35 outline-none focus:border-lab-blue"
                  />
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label htmlFor="auth-password" className="font-mono text-[11px] font-medium tracking-[.06em] text-lab-text/80 uppercase">
                  Пароль
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (error) setError(null)
                    }}
                    onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    aria-invalid={showLoginPwErr || showRegPwErr}
                    disabled={busy}
                    placeholder={mode === 'register' ? 'Минимум 8 символов (буквы и цифры)' : '••••••••'}
                    className={cn(
                      'h-10 w-full border bg-[#070918] pr-10 pl-3 text-sm text-white placeholder:text-lab-text/35 outline-none transition-colors',
                      showLoginPwErr || showRegPwErr ? 'border-lab-red focus:border-lab-red' : 'border-lab-sky/40 focus:border-lab-blue',
                    )}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    className="absolute top-0 right-0 flex size-10 items-center justify-center text-lab-text/60 transition-colors hover:text-white"
                  >
                    {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
                {showLoginPwErr && <span className="text-[11px] text-[#FFB3BF]">Введите пароль</span>}
                {mode === 'register' && (
                  <ul className="mt-1 flex flex-col gap-1 text-[11px]">
                    <li className={cn('flex items-center gap-1.5', pw.minLen ? 'text-emerald-300' : showRegPwErr ? 'text-[#FFB3BF]' : 'text-lab-text/60')}>
                      <Check className={cn('size-3 shrink-0', pw.minLen ? 'opacity-100' : 'opacity-35')} aria-hidden="true" />
                      <span>Не менее 8 символов</span>
                    </li>
                    <li className={cn('flex items-center gap-1.5', pw.hasMix ? 'text-emerald-300' : showRegPwErr ? 'text-[#FFB3BF]' : 'text-lab-text/60')}>
                      <Check className={cn('size-3 shrink-0', pw.hasMix ? 'opacity-100' : 'opacity-35')} aria-hidden="true" />
                      <span>Содержит буквы и цифры</span>
                    </li>
                  </ul>
                )}
              </div>

              {mode === 'register' && (
                <div className="flex flex-col gap-1">
                  <label htmlFor="auth-confirm" className="font-mono text-[11px] font-medium tracking-[.06em] text-lab-text/80 uppercase">
                    Повторите пароль
                  </label>
                  <div className="relative">
                    <input
                      id="auth-confirm"
                      type={showConfirm ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value)
                        if (error) setError(null)
                      }}
                      onBlur={() => setTouched((t) => ({ ...t, confirm: true }))}
                      autoComplete="new-password"
                      aria-invalid={showConfirmErr || confirmMismatch}
                      disabled={busy}
                      placeholder="Введите пароль ещё раз"
                      className={cn(
                        'h-10 w-full border bg-[#070918] pr-10 pl-3 text-sm text-white placeholder:text-lab-text/35 outline-none transition-colors',
                        showConfirmErr || confirmMismatch ? 'border-lab-red focus:border-lab-red' : 'border-lab-sky/40 focus:border-lab-blue',
                      )}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowConfirm((v) => !v)}
                      aria-label={showConfirm ? 'Скрыть подтверждение пароля' : 'Показать подтверждение пароля'}
                      className="absolute top-0 right-0 flex size-10 items-center justify-center text-lab-text/60 transition-colors hover:text-white"
                    >
                      {showConfirm ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                    </button>
                  </div>
                  {(showConfirmErr || confirmMismatch) && (
                    <span className="text-[11px] text-[#FFB3BF]">
                      {!confirmPassword ? 'Повторите пароль для проверки' : 'Пароли не совпадают'}
                    </span>
                  )}
                  {confirmPassword && confirmPassword === password && (
                    <span className="flex items-center gap-1 text-[11px] text-emerald-300">
                      <Check className="size-3 shrink-0" aria-hidden="true" />
                      <span>Пароли совпадают</span>
                    </span>
                  )}
                </div>
              )}

              {error && (
                <div role="alert" className="border border-lab-red/70 bg-lab-red/14 px-3 py-2 text-xs text-[#FFB3BF]">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="mt-1 flex h-10 items-center justify-center gap-2 bg-lab-blue font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_20px_rgba(81,112,255,.45)] transition-opacity hover:brightness-110 disabled:opacity-50"
              >
                {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                {mode === 'login' ? 'ВОЙТИ' : 'СОЗДАТЬ АККАУНТ'}
              </button>
            </form>

            {auth?.flida_client_id && (
              <div className="mt-4 border-t border-lab-sky/20 pt-4">
                <button
                  type="button"
                  disabled={busy}
                  onClick={loginWithFlida}
                  className="flex h-9 w-full items-center justify-center gap-2 border border-lab-sky/40 bg-lab-blue/8 font-mono text-xs font-medium tracking-[.06em] text-lab-text transition-colors hover:border-lab-sky hover:bg-lab-blue/18 hover:text-white disabled:opacity-50"
                >
                  ВОЙТИ ЧЕРЕЗ ФЛИДА ID
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
