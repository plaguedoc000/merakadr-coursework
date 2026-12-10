import { useEffect } from 'react'
import { Loader2 } from 'lucide-react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import Logo from '@/components/Logo'
import { api } from '@/lib/api'
import { finishFlidaLogin } from '@/lib/flida'

export default function FlidaCallbackPage() {
  const navigate = useNavigate()

  useEffect(() => {
    let alive = true
    api
      .me()
      .then(({ flida_client_id }) => {
        if (!flida_client_id) throw new Error('Вход через Флида ID не настроен')
        return finishFlidaLogin(flida_client_id)
      })
      .then(({ user, claimed_images }) => {
        if (!alive) return
        toast.success(claimed_images ? `Вы вошли: ${user.name}. Перенесено снимков: ${claimed_images}` : `Вы вошли: ${user.name}`)
      })
      .catch((e: Error) => alive && toast.error(e.message))
      .finally(() => alive && navigate('/', { replace: true }))
    return () => {
      alive = false
    }
  }, [navigate])

  return (
    <div className="lab-bg flex min-h-dvh flex-col items-center justify-center gap-5 px-6 text-center text-lab-text">
      <Logo />
      <div className="flex items-center gap-2.5 border border-lab-sky/30 bg-[#0A0D22]/90 px-6 py-4 font-mono text-xs text-lab-text/85">
        <Loader2 className="size-4 animate-spin text-lab-blue" aria-hidden="true" />
        Входим через Флида ID…
      </div>
    </div>
  )
}
