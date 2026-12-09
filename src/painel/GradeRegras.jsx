/*
 * Grade semanal e regras do box — Painel do administrador → Turmas.
 * Botão "Grade semanal e regras" + modal com as regras de reserva e a lista de turmas
 * por dia da semana (criar, editar, remover).
 * Regras no banco: supabase/migrations/20261213_grade_e_regras.sql.
 */
import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, CalendarRange, Loader2, Pencil, Plus, Save, Trash2 } from 'lucide-react'
import * as api from '../lib/api/painel'
import { Modal } from '../avisos/shared'
import { Chip } from './parts'

// 0 = domingo … 6 = sábado (igual a extract(dow) e getDay()). A lista começa na segunda.
const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
const LEVELS = [
  ['misto', 'Misto'],
  ['iniciante', 'Iniciante'],
  ['scaled', 'Scaled'],
  ['rx', 'RX'],
]
const CANCEL_OPTIONS = [
  [0, 'Até a aula começar'],
  [30, '30 min antes'],
  [60, '1 h antes'],
  [120, '2 h antes'],
  [180, '3 h antes'],
  [240, '4 h antes'],
  [360, '6 h antes'],
  [720, '12 h antes'],
  [1440, '24 h antes'],
  [2880, '48 h antes'],
]

const inputCls =
  'w-full rounded-xl border border-line bg-card px-3 py-2.5 text-sm text-fg placeholder:text-fg-subtle outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/20 disabled:opacity-60'
const primaryBtn =
  'inline-flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-3 text-sm font-bold text-on-accent transition hover:bg-accent-strong active:scale-[.98] disabled:opacity-60'

function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1 flex justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-fg-muted">
        {label} {hint && <span className="text-right font-normal normal-case text-fg-subtle">{hint}</span>}
      </span>
      {children}
    </label>
  )
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** Botão da aba Turmas. staff = coaches/administradores ativos ({ person_id, name }). */
export function GradeButton({ box, staff, notify, onChanged }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-card px-4 py-3 text-left ring-1 ring-line transition hover:ring-line-strong"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/15 text-highlight">
          <CalendarRange size={18} />
        </span>
        <span className="min-w-0 flex-1 text-sm">
          <b className="block text-fg">Grade semanal e regras</b>
          <span className="text-xs text-fg-muted">Horários fixos, vagas, cota de experimental, coach e prazos de reserva.</span>
        </span>
      </button>
      {open && <GradeModal box={box} staff={staff} notify={notify} onChanged={onChanged} onClose={() => setOpen(false)} />}
    </>
  )
}

function GradeModal({ box, staff, notify, onChanged, onClose }) {
  const [state, setState] = useState({ status: 'loading' })
  const [view, setView] = useState('list') // list | { slot? }
  const [busy, setBusy] = useState(null)

  const load = useCallback(async () => {
    try {
      setState({ status: 'ok', data: await api.fetchGrade(box.id) })
    } catch (e) {
      setState({ status: 'error', message: e.message })
    }
  }, [box.id])
  useEffect(() => {
    load()
  }, [load])

  const done = async (res) => {
    notify(res.message, res.ok ? 'ok' : 'err')
    if (!res.ok) return false
    await load()
    onChanged?.()
    return true
  }

  const remove = async (s) => {
    const who = []
    if (s.future_bookings) who.push(plural(s.future_bookings, 'reserva futura será desfeita', 'reservas futuras serão desfeitas'))
    if (s.fixed_students) who.push(plural(s.fixed_students, 'aluno perde o horário fixo', 'alunos perdem o horário fixo'))
    const msg = `Remover a turma de ${WEEKDAYS[s.weekday].toLowerCase()} às ${s.start_time}?\n\nAs aulas futuras dela serão canceladas.${
      who.length ? ` ${who.join(' e ')}. Avise os alunos.` : ''
    }`
    if (!window.confirm(msg)) return
    setBusy(s.id)
    await done(await api.removeSlot({ slotId: s.id }))
    setBusy(null)
  }

  if (view !== 'list' && state.status === 'ok') {
    const back = () => setView('list')
    return (
      <SlotForm
        box={box}
        slot={view.slot}
        defaultWeekday={view.weekday}
        modalities={state.data.modalities}
        staff={staff}
        onBack={back}
        onClose={onClose}
        onSaved={async (res) => (await done(res)) && back()}
      />
    )
  }

  const slots = state.data?.slots || []
  return (
    <Modal
      open
      onClose={onClose}
      title="Grade e regras"
      footer={
        state.status === 'ok' && (
          <button onClick={() => setView({})} className={primaryBtn}>
            <Plus size={16} /> Nova turma
          </button>
        )
      }
    >
      {state.status === 'loading' && (
        <div className="flex justify-center py-10 text-fg-muted">
          <Loader2 className="animate-spin" size={22} aria-label="Carregando" />
        </div>
      )}
      {state.status === 'error' && <p className="py-6 text-center text-sm text-fg-muted">Não foi possível carregar. {state.message}</p>}
      {state.status === 'ok' && (
        <>
          <RulesForm box={box} rules={state.data.rules} onSaved={done} />

          <h3 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wider text-fg-muted">Grade semanal</h3>
          <p className="mb-3 text-xs text-fg-muted">
            Mudanças em vagas, cota, coach e nível valem na hora para as próximas aulas. Para um dia só, use “Gerenciar data especial / Feriado”.
          </p>
          {!slots.length && <p className="py-6 text-center text-sm text-fg-muted">Nenhuma turma na grade. Crie a primeira em “Nova turma”.</p>}
          <div className="space-y-4">
            {WEEK_ORDER.map((wd) => {
              const day = slots.filter((s) => s.weekday === wd)
              if (!day.length) return null
              return (
                <section key={wd}>
                  <div className="mb-1.5 flex items-center justify-between">
                    <h4 className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">{WEEKDAYS[wd]}</h4>
                    <button
                      onClick={() => setView({ weekday: wd })}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-highlight hover:bg-elevated"
                    >
                      <Plus size={12} /> Turma
                    </button>
                  </div>
                  <ul className="space-y-1.5">
                    {day.map((s) => (
                      <li key={s.id} className="flex items-center gap-2 rounded-xl bg-card px-3 py-2 ring-1 ring-line">
                        <span className="h-8 w-1 shrink-0 rounded-full" style={{ background: s.modality_color || 'var(--color-accent)' }} />
                        <span className="font-display text-lg font-bold leading-none">{s.start_time}</span>
                        <span className="min-w-0 flex-1 text-xs">
                          <b className="block truncate text-sm text-fg">{s.label || s.modality_name || 'Turma'}</b>
                          <span className="text-fg-muted">
                            {s.capacity} vagas · {s.trial_quota} exp. · {s.coach_name || 'sem coach'}
                          </span>
                          {(s.future_bookings > 0 || s.fixed_students > 0) && (
                            <span className="block text-fg-subtle">
                              {[
                                s.future_bookings > 0 && plural(s.future_bookings, 'reserva futura', 'reservas futuras'),
                                s.fixed_students > 0 && plural(s.fixed_students, 'horário fixo', 'horários fixos'),
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          )}
                        </span>
                        {s.level !== 'misto' && <Chip tone="muted">{LEVELS.find(([k]) => k === s.level)?.[1]}</Chip>}
                        <button onClick={() => setView({ slot: s })} aria-label="Editar turma" className="rounded-lg p-2 text-fg-muted hover:bg-elevated hover:text-fg">
                          <Pencil size={15} />
                        </button>
                        <button
                          onClick={() => remove(s)}
                          disabled={busy != null}
                          aria-label="Remover turma"
                          className="rounded-lg p-2 text-fg-muted hover:bg-elevated hover:text-rose-600 disabled:opacity-50"
                        >
                          {busy === s.id ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          </div>
        </>
      )}
    </Modal>
  )
}

function RulesForm({ box, rules, onSaved }) {
  const [f, setF] = useState({
    minCancelMinutes: rules.min_cancel_minutes,
    bookAheadDays: rules.book_ahead_days,
    graceDays: rules.grace_days,
  })
  const [saving, setSaving] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const dirty =
    Number(f.minCancelMinutes) !== rules.min_cancel_minutes || Number(f.bookAheadDays) !== rules.book_ahead_days || Number(f.graceDays) !== rules.grace_days
  const cancelOpts = CANCEL_OPTIONS.some(([v]) => v === rules.min_cancel_minutes)
    ? CANCEL_OPTIONS
    : [...CANCEL_OPTIONS, [rules.min_cancel_minutes, `${rules.min_cancel_minutes} min antes`]].sort((a, b) => a[0] - b[0])

  const save = async (e) => {
    e.preventDefault()
    setSaving(true)
    await onSaved(await api.setBoxRules({ boxId: box.id, ...f }))
    setSaving(false)
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl bg-card p-3 ring-1 ring-line">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">Regras de reserva</h3>
      <Field label="Cancelar sem perder o crédito" hint="depois disso conta no limite da semana">
        <select className={inputCls} value={f.minCancelMinutes} onChange={set('minCancelMinutes')}>
          {cancelOpts.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Agenda abre" hint="dias antes">
          <input type="number" inputMode="numeric" min={0} max={60} className={inputCls} value={f.bookAheadDays} onChange={set('bookAheadDays')} required />
        </Field>
        <Field label="Carência" hint="dias após vencer">
          <input type="number" inputMode="numeric" min={0} max={15} className={inputCls} value={f.graceDays} onChange={set('graceDays')} required />
        </Field>
      </div>
      <p className="text-[11px] text-fg-subtle">
        Agenda 0 = só reserva no dia. Carência = dias que o aluno com mensalidade vencida ainda consegue reservar.
      </p>
      {dirty && (
        <button type="submit" disabled={saving} className={primaryBtn}>
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Salvar regras
        </button>
      )}
    </form>
  )
}

function SlotForm({ box, slot, defaultWeekday, modalities, staff, onBack, onClose, onSaved }) {
  const [f, setF] = useState(() => ({
    weekday: slot?.weekday ?? defaultWeekday ?? 1,
    time: slot?.start_time || '18:00',
    duration: slot?.duration_min ?? 60,
    capacity: slot?.capacity ?? 16,
    trialQuota: slot?.trial_quota ?? 5,
    modalityId: slot?.modality_id || '',
    coachId: slot?.coach_id || '',
    level: slot?.level || 'misto',
    label: slot?.label || '',
  }))
  const [saving, setSaving] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const locked = Boolean(slot && (slot.future_bookings > 0 || slot.fixed_students > 0))
  const overBooked = slot && slot.max_booked > Number(f.capacity)
  // coach fixo que saiu da equipe ativa continua aparecendo para não sumir do select
  const coaches = slot?.coach_id && !staff.some((p) => p.person_id === slot.coach_id) ? [...staff, { person_id: slot.coach_id, name: `${slot.coach_name} (inativo)` }] : staff

  const save = async (e) => {
    e.preventDefault()
    setSaving(true)
    const res = await api.saveSlot({ boxId: box.id, slotId: slot?.id, ...f })
    setSaving(false)
    onSaved(res)
  }

  return (
    <Modal
      open
      onClose={() => !saving && onClose()}
      title={slot ? 'Editar turma' : 'Nova turma'}
      footer={
        <button type="submit" form="slot-form" disabled={saving} className={primaryBtn}>
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} {slot ? 'Salvar turma' : 'Criar turma'}
        </button>
      }
    >
      <button onClick={onBack} className="mb-3 inline-flex items-center gap-1.5 text-xs font-semibold text-fg-muted hover:text-fg">
        <ArrowLeft size={14} /> Grade e regras
      </button>
      <form id="slot-form" onSubmit={save} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Dia">
            <select className={inputCls} value={f.weekday} onChange={set('weekday')} disabled={locked}>
              {WEEK_ORDER.map((wd) => (
                <option key={wd} value={wd}>
                  {WEEKDAYS[wd]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Horário">
            <input type="time" className={inputCls} value={f.time} onChange={set('time')} disabled={locked} required />
          </Field>
        </div>
        {locked && (
          <p className="-mt-2 text-[11px] text-fg-subtle">
            Dia e horário travados: a turma tem alunos com reserva ou horário fixo. Para mudar, crie a turma no horário novo e remova esta.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Modalidade">
            <select className={inputCls} value={f.modalityId} onChange={set('modalityId')}>
              <option value="">Sem modalidade</option>
              {modalities.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Nível">
            <select className={inputCls} value={f.level} onChange={set('level')}>
              {LEVELS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Nome no card" hint="opcional, ex.: Aulão de Sábado">
          <input className={inputCls} value={f.label} maxLength={40} onChange={set('label')} placeholder="Usa o nome da modalidade" />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Vagas">
            <input type="number" inputMode="numeric" min={1} max={200} className={inputCls} value={f.capacity} onChange={set('capacity')} required />
          </Field>
          <Field label="Experim.">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={Number(f.capacity) || 200}
              className={inputCls}
              value={f.trialQuota}
              onChange={set('trialQuota')}
              required
            />
          </Field>
          <Field label="Min">
            <input type="number" inputMode="numeric" min={15} max={240} step={5} className={inputCls} value={f.duration} onChange={set('duration')} required />
          </Field>
        </div>
        <p className="-mt-2 text-[11px] text-fg-subtle">
          Experim. = máximo de alunos em aula experimental nesta turma (0 = não recebe). Só turmas Misto ou Iniciante recebem experimental.
        </p>
        {overBooked && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-500/30 dark:text-amber-200">
            Já há aula com {slot.max_booked} reservas. Ninguém será tirado, mas não entra mais ninguém até ficar abaixo de {f.capacity}.
          </p>
        )}
        <Field label="Coach fixo">
          <select className={inputCls} value={f.coachId} onChange={set('coachId')}>
            <option value="">A definir</option>
            {coaches.map((p) => (
              <option key={p.person_id} value={p.person_id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </form>
    </Modal>
  )
}
