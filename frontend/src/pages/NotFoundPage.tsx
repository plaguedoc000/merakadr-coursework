import { Link } from 'react-router'
import Logo from '@/components/Logo'

export default function NotFoundPage() {
  return (
    <div className="lab-bg flex min-h-dvh flex-col items-center justify-center gap-5 px-6 text-center text-lab-text">
      <Logo />
      <div className="border border-lab-sky/25 bg-[#0A0D22]/90 px-10 py-8 shadow-[0_0_32px_rgba(53,73,166,.25)]">
        <p className="font-mono text-5xl font-semibold text-white">404</p>
        <p className="mt-2 text-sm text-lab-text/75">Такой страницы нет</p>
        <Link
          to="/"
          className="mt-5 inline-flex h-10 items-center bg-lab-red px-5 font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_20px_rgba(224,30,60,.45)] transition hover:brightness-110"
        >
          НА ГЛАВНУЮ
        </Link>
      </div>
    </div>
  )
}
