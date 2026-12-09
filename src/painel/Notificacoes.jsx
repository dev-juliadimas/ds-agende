/*
 * Sino de notificações do administrador (topo do Painel).
 *
 * Hoje só há um tipo: 'quero_ser_chamado' — alguém clicou em "Quero ser chamado" no formulário
 * da página do box. O trigger em leads cria a linha (supabase/migrations/20261212_notificacoes_admin.sql)
 * e o Realtime entrega o INSERT aqui na hora, filtrado por box_id (o RLS barra outros boxes).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, Check, CheckCheck, Loader2, MessageCircle, UserRound } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { waLink } from '../lib/api/painel'
import * as api from '../lib/api/notificacoes'
import { timeAgo } from '../avisos/shared'

const firstName = (n) => String(n || '').split(' ')[0]

/* ---------- dados + Realtime ---------- */

export function useNotificacoes(boxId, { onNew } = {}) {
  const [rows, setRows] = useState([])
  const [unread, setUnread] = useState(0)
  const [status, setStatus] = useState('loading') // loading | ready | error
  const onNewRef = useRef(onNew)
  onNewRef.current = onNew
  const known = useRef(new Set()) // ids já na tela: o Realtime não repete toast nem contador

  const reload = useCallback(async () => {
    if (!boxId) return
    try {
      const [list, count] = await Promise.all([api.fetchNotificacoes(boxId), api.countNaoLidas(boxId)])
      list.forEach((n) => known.current.add(n.id))
      setRows(list)
      setUnread(count)
      setStatus('ready')
    } catch {
      setStatus((s) => (s === 'ready' ? s : 'error'))
    }
  }, [boxId])

  useEffect(() => {
    reload()
  }, [reload])

  useEffect(() => {
    if (!supabase || !boxId) return
    const filter = `box_id=eq.${boxId}`
    const channel = supabase
      .channel(`notificacoes:${boxId}:${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notificacoes', filter }, ({ new: n }) => {
        if (known.current.has(n.id)) return
        known.current.add(n.id)
        setRows((prev) => [n, ...prev.filter((x) => x.id !== n.id)].slice(0, 30))
        if (!n.lida) setUnread((c) => c + 1)
        onNewRef.current?.(n)
      })
      // lida em outra aba/aparelho: sincroniza
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notificacoes', filter }, ({ new: n }) => {
        setRows((prev) => prev.map((x) => (x.id === n.id ? { ...x, ...n } : x)))
        api.countNaoLidas(boxId).then(setUnread).catch(() => {})
      })
      .subscribe((st) => st === 'SUBSCRIBED' && reload()) // o que chegou enquanto conectava

    const onVisible = () => document.visibilityState === 'visible' && reload()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      supabase.removeChannel(channel)
    }
  }, [boxId, reload])

  const rowsRef = useRef(rows)
  rowsRef.current = rows

  const markRead = useCallback(async (id) => {
    const row = rowsRef.current.find((x) => x.id === id)
    if (!row || row.lida) return
    setRows((prev) => prev.map((x) => (x.id === id ? { ...x, lida: true } : x)))
    setUnread((c) => Math.max(0, c - 1))
    try {
      await api.marcarLida(id)
    } catch {
      reload()
    }
  }, [reload])

  const markAllRead = useCallback(async () => {
    setRows((prev) => prev.map((x) => ({ ...x, lida: true })))
    setUnread(0)
    try {
      await api.marcarTodasLidas(boxId)
    } catch {
      reload()
    }
  }, [boxId, reload])

  return { rows, unread, status, reload, markRead, markAllRead }
}

/* ---------- sino + lista ---------- */

function useNow(ms = 60000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

function Item({ n, box, now, onRead, onOpen }) {
  const text = `Olá, ${firstName(n.nome)}! Aqui é do ${box.name}. Vi que você pediu para a gente te chamar${n.contexto ? ` (${n.contexto.toLowerCase()})` : ''} 😊`
  return (
    <li className={`px-4 py-3 ${n.lida ? '' : 'bg-accent/5'}`}>
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.lida ? 'bg-transparent' : 'bg-rose-500'}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <b className="truncate text-sm text-fg">{n.nome || n.titulo}</b>
            <time dateTime={n.created_at} className="shrink-0 text-[11px] text-fg-subtle">
              {timeAgo(n.created_at, now)}
            </time>
          </div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-highlight">{n.titulo}</p>
          <p className="mt-0.5 text-xs text-fg-muted">{n.mensagem}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {n.telefone && (
              <a
                href={waLink(n.telefone, text)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onRead(n.id)}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-wa px-2.5 text-xs font-bold text-white hover:opacity-90"
              >
                <MessageCircle size={13} /> Chamar no WhatsApp
              </a>
            )}
            <button
              onClick={() => onOpen(n)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-fg-soft ring-1 ring-line hover:bg-elevated hover:text-fg"
            >
              <UserRound size={13} /> Ver cadastro
            </button>
            {!n.lida && (
              <button
                onClick={() => onRead(n.id)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-fg-muted hover:bg-elevated hover:text-fg"
              >
                <Check size={13} /> Marcar como lida
              </button>
            )}
          </div>
        </div>
      </div>
    </li>
  )
}

/** `notif`: retorno de useNotificacoes. `onOpenLead(n)`: leva à aba Interessados com o lead. */
export function NotificationBell({ box, notif, onOpenLead }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const now = useNow()
  const { rows, unread, status, markRead, markAllRead } = notif

  useEffect(() => {
    if (!open) return
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false)
    const onKey = (e) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const openLead = (n) => {
    markRead(n.id)
    setOpen(false)
    onOpenLead?.(n)
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={unread ? `Notificações: ${unread} não lida${unread > 1 ? 's' : ''}` : 'Notificações'}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Notificações"
        className="relative rounded-lg p-2 text-fg-muted hover:bg-card hover:text-fg"
      >
        <Bell size={16} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-canvas">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notificações"
          className="animate-slideup fixed inset-x-3 top-[64px] z-40 overflow-hidden rounded-2xl bg-card shadow-2xl ring-1 ring-line sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <b className="text-sm">Solicitações de contato</b>
            {unread > 0 && (
              <button onClick={markAllRead} className="inline-flex items-center gap-1 text-xs font-semibold text-fg-soft hover:text-fg">
                <CheckCheck size={14} /> Marcar todas como lidas
              </button>
            )}
          </div>
          <div className="max-h-[70vh] overflow-y-auto">
            {status === 'loading' ? (
              <div className="flex justify-center py-8 text-fg-muted">
                <Loader2 className="animate-spin" size={20} aria-label="Carregando" />
              </div>
            ) : status === 'error' ? (
              <p className="px-4 py-8 text-center text-sm text-fg-muted">Não foi possível carregar as notificações.</p>
            ) : !rows.length ? (
              <p className="px-4 py-8 text-center text-sm text-fg-muted">
                Nada por aqui. Quando alguém clicar em “Quero ser chamado” na página do box, aparece aqui na hora.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {rows.map((n) => (
                  <Item key={n.id} n={n} box={box} now={now} onRead={markRead} onOpen={openLead} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
