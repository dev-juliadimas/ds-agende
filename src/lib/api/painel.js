/*
 * API do Painel do administrador (/clientes/:slug/painel) e do formulário "Tenho interesse".
 * RPCs de supabase/migrations/20261123_painel_admin.sql — regras e permissões no banco.
 *
 * Ações devolvem { ok: true, data, message } | { ok: false, code, message } (nunca lançam).
 * Leituras lançam o erro (a tela mostra o estado de erro).
 */
import { requireSupabase } from '../supabase'
import { toFriendlyError } from './errors'

async function call(fn, params, successMessage) {
  try {
    const { data, error } = await requireSupabase().rpc(fn, params)
    if (error) return { ok: false, ...toFriendlyError(error) }
    const message = typeof successMessage === 'function' ? successMessage(data) : successMessage
    return { ok: true, data, message }
  } catch (err) {
    return { ok: false, ...toFriendlyError(err) }
  }
}

async function read(fn, params) {
  const { data, error } = await requireSupabase().rpc(fn, params)
  if (error) throw Object.assign(new Error(error.message), toFriendlyError(error))
  return data
}

/* ---------- público ---------- */

/** Formulário "Tenho interesse" da página do box (sem login). */
export function submitLead({ boxId, name, phone, interest, message, consent }) {
  return call(
    'submit_lead',
    { p_box: boxId, p_name: name, p_phone: phone, p_interest: interest || null, p_message: message || null, p_consent: consent },
    'Recebemos seu contato! O box vai falar com você pelo WhatsApp.',
  )
}

/* ---------- painel (só owner) ---------- */

export const isOwner = (boxId) => read('is_owner', { p_box: boxId })
export const fetchOverview = (boxId) => read('admin_overview', { p_box: boxId })
export const fetchMembers = async (boxId) => (await read('admin_members', { p_box: boxId })) || []
export const fetchLeads = async (boxId) => (await read('admin_leads', { p_box: boxId })) || []

/** Ficha de saúde (PAR-Q). RLS: só a equipe do box lê. null se a pessoa não tem ficha. */
export async function fetchHealthForm(personId) {
  const { data, error } = await requireSupabase().from('health_forms').select('*').eq('person_id', personId).maybeSingle()
  if (error) throw Object.assign(new Error(error.message), toFriendlyError(error))
  return data
}

const LEAD_MSG = {
  contatado: 'Marcado como contatado.',
  convertido: 'Marcado como convertido. 🎉',
  descartado: 'Interessado arquivado.',
  novo: 'Voltou para novos.',
}

export function updateLead({ leadId, status, notes }) {
  return call('admin_update_lead', { p_lead: leadId, p_status: status, p_notes: notes || null }, LEAD_MSG[status])
}

/** Baixa manual de cobrança pendente (dinheiro / maquininha / pix recebido no balcão). */
export function confirmPayment({ paymentId, method }) {
  return call('confirm_payment', { p_payment: paymentId, p_method: method }, 'Pagamento confirmado. Acesso liberado.')
}

/** Link do WhatsApp com mensagem pronta. */
export function waLink(phone, text) {
  const d = String(phone || '').replace(/\D/g, '')
  const num = d.length === 10 || d.length === 11 ? `55${d}` : d
  return `https://wa.me/${num}${text ? `?text=${encodeURIComponent(text)}` : ''}`
}

/* ---------- coach e owner (migrations/20261124_painel_coach.sql) ---------- */

/** Aulas dos próximos dias com a lista de quem vai. all=false: só as turmas de quem está logado. */
export const fetchStaffSessions = async (boxId, { days = 7, all = false } = {}) =>
  (await read('staff_sessions', { p_box: boxId, p_days: days, p_all: all })) || []

/* ---------- coach por aula e trocas (migrations/20261207_coach_por_aula_e_trocas.sql) ---------- */

/** Coaches e administradores do box (quem pode dar aula). */
export const fetchStaffCoaches = async (boxId) => (await read('staff_coaches', { p_box: boxId })) || []

/** Trocas pendentes + últimos 30 dias (coach: as dele; administrador: todas). */
export const fetchCoachSwaps = async (boxId) => (await read('my_coach_swaps', { p_box: boxId })) || []

/** Administrador: coach fixo da turma (toda semana). */
export function setSlotCoach({ slotId, coachId }) {
  return call('admin_set_slot_coach', { p_slot: slotId, p_coach: coachId }, 'Coach fixo da turma atualizado.')
}

/** Administrador: coach só desta data (null = volta para o coach fixo). */
export function setSessionCoach({ sessionId, coachId }) {
  return call('admin_set_session_coach', { p_session: sessionId, p_coach: coachId }, 'Coach desta aula atualizado.')
}

/** Coach pede para outro coach assumir a aula ('aula' = só esta data, 'turma' = toda semana). */
export function requestSwap({ sessionId, toCoachId, scope, note }) {
  return call(
    'coach_request_swap',
    { p_session: sessionId, p_to: toCoachId, p_scope: scope, p_note: note || null },
    'Pedido enviado. A aula muda de coach quando ele aceitar.',
  )
}

export function respondSwap({ swapId, accept }) {
  return call('coach_respond_swap', { p_swap: swapId, p_accept: accept }, accept ? 'Troca aceita. A aula agora é sua.' : 'Troca recusada.')
}

export function cancelSwap({ swapId }) {
  return call('coach_cancel_swap', { p_swap: swapId }, 'Pedido de troca cancelado.')
}

/** Pessoas do box sem telefone/financeiro (aniversariantes e experimentais do coach). */
export const fetchStaffPeople = async (boxId) => (await read('staff_people', { p_box: boxId })) || []

/* ---------- feriados e aulas especiais (migrations/20261130_feriados_aulas_especiais.sql) ---------- */

/** Datas marcadas (feriado / especial) e dias com aula avulsa, de hoje em diante. */
export const fetchSpecialDays = async (boxId, days = 90) => (await read('admin_special_days', { p_box: boxId, p_days: days })) || []

/** Modalidades do box (RLS: membros leem). */
export async function fetchModalities(boxId) {
  const { data, error } = await requireSupabase()
    .from('modalities')
    .select('id, code, name, color')
    .eq('box_id', boxId)
    .eq('active', true)
    .order('display_order')
  if (error) throw Object.assign(new Error(error.message), toFriendlyError(error))
  return data || []
}

/** Marca a data. kind 'feriado' cancela as aulas da grade do dia; 'especial' só destaca. */
export function setSpecialDay({ boxId, day, kind, title, note }) {
  return call('admin_set_special_day', { p_box: boxId, p_day: day, p_kind: kind, p_title: title, p_note: note || null }, (r) => {
    if (kind !== 'feriado') return r?.reopened_sessions ? `Data salva. ${r.reopened_sessions} aula(s) da grade reabertas.` : 'Data especial salva.'
    const s = r?.cancelled_sessions || 0
    const b = r?.cancelled_bookings || 0
    return `Feriado salvo. ${s} aula(s) da grade cancelada(s)${b ? ` e ${b} reserva(s) desfeita(s)` : ''}.`
  })
}

export function removeSpecialDay({ boxId, day }) {
  return call('admin_remove_special_day', { p_box: boxId, p_day: day }, (r) =>
    r?.reopened_sessions ? `Marcação removida. ${r.reopened_sessions} aula(s) da grade voltaram.` : 'Marcação removida.',
  )
}

/** Aula avulsa numa data (não entra na grade fixa). time = 'HH:MM'. */
export function createSpecialSession({ boxId, day, time, label, duration, capacity, modalityId, coachId, level }) {
  return call(
    'admin_create_special_session',
    {
      p_box: boxId,
      p_day: day,
      p_time: time,
      p_label: label,
      p_duration: Number(duration),
      p_capacity: Number(capacity),
      p_modality: modalityId || null,
      p_coach: coachId || null,
      p_level: level || 'misto',
    },
    'Aula especial criada. Já aparece na agenda dos alunos.',
  )
}

export function cancelSpecialSession({ sessionId, reason }) {
  return call('admin_cancel_special_session', { p_session: sessionId, p_reason: reason || null }, (r) =>
    r?.result === 'apagada' ? 'Aula especial removida.' : `Aula especial cancelada${r?.cancelled_bookings ? ` (${r.cancelled_bookings} reserva(s) desfeita(s))` : ''}.`,
  )
}

/* ---------- gestão da equipe (migrations/20261208_gestao_equipe.sql) ---------- */

/** Administrador: dados, papel ('owner' | 'coach' | 'aluno') e permissão de publicar avisos direto. */
export function updateTeamMember({ boxId, personId, name, phone, email, birthDate, role, canPublish }) {
  return call(
    'admin_update_team_member',
    {
      p_box: boxId,
      p_person: personId,
      p_name: name,
      p_phone: phone,
      p_email: email || null,
      p_birth_date: birthDate || null,
      p_role: role,
      p_can_publish: !!canPublish,
    },
    (p) => (p?.role === 'aluno' ? `${p.name.split(' ')[0]} agora é aluno e saiu da equipe.` : 'Dados da equipe salvos.'),
  )
}

/**
 * Administrador: desativa o coach. Se ele tem turma fixa ou aula de hoje em diante,
 * replacementId (coach/administrador ativo) é obrigatório e assume tudo na mesma transação.
 */
export function deactivateCoach({ boxId, coachId, replacementId }) {
  return call('deactivate_coach', { p_box_id: boxId, p_coach_id: coachId, p_replacement_coach_id: replacementId || null }, (r) => {
    const parts = []
    if (r?.slots) parts.push(`${r.slots} turma${r.slots === 1 ? '' : 's'} fixa${r.slots === 1 ? '' : 's'}`)
    if (r?.sessions) parts.push(`${r.sessions} aula${r.sessions === 1 ? '' : 's'}`)
    return parts.length ? `Coach desativado. ${parts.join(' e ')} transferida${r.slots + r.sessions === 1 ? '' : 's'}.` : 'Coach desativado.'
  })
}

export function reactivateCoach({ boxId, coachId }) {
  return call('reactivate_coach', { p_box_id: boxId, p_coach_id: coachId }, 'Coach reativado. Ele já pode receber aulas de novo.')
}

/* ---------- cadastro em lote e senha provisória (migrations/20261210_cadastro_em_lote.sql) ---------- */

/**
 * rows: [{ name, email, cpf, phone }]. dryRun = true só confere (prévia), false cria as contas.
 * Devolve por linha: { row_index, row_name, row_email, result, error_code, password_source, person_id, warning }
 */
export function importStudents({ boxId, rows, dryRun }) {
  return call('admin_import_students', { p_box: boxId, p_rows: rows, p_dry_run: dryRun }, null)
}

/** Volta a senha do aluno para o CPF (ou WhatsApp) e pede senha nova no próximo login. */
export function resetStudentPassword({ boxId, personId }) {
  return call('admin_reset_student_password', { p_box: boxId, p_person: personId }, (src) =>
    `Senha resetada para o ${src === 'cpf' ? 'CPF' : 'WhatsApp com DDD'} (só números). O aluno define uma nova no próximo login.`,
  )
}

/** Por pessoa: { person_id, has_cpf, must_change_password, can_reset, reset_source } */
export const fetchStudentAccess = async (boxId) => (await read('admin_student_access', { p_box: boxId })) || []

/* ---------- grade semanal e regras (migrations/20261213_grade_e_regras.sql) ---------- */

/** { rules, modalities, slots } — slots ativos com reservas futuras e alunos de horário fixo. */
export const fetchGrade = (boxId) => read('admin_get_grade', { p_box: boxId })

/** Cria (slotId vazio) ou edita uma turma da grade. time = 'HH:MM'. */
export function saveSlot({ boxId, slotId, weekday, time, duration, capacity, trialQuota, modalityId, coachId, level, label }) {
  return call(
    'admin_save_slot',
    {
      p_box: boxId,
      p_slot: slotId || null,
      p_weekday: Number(weekday),
      p_time: time,
      p_duration: Number(duration),
      p_capacity: Number(capacity),
      p_trial_quota: Number(trialQuota),
      p_modality: modalityId || null,
      p_coach: coachId || null,
      p_level: level || 'misto',
      p_label: label || null,
    },
    (r) => {
      const base = r?.created ? 'Turma criada. Já aparece na agenda dos alunos.' : 'Turma salva.'
      const reopened = r?.reopened_sessions ? ` ${r.reopened_sessions} aula(s) que tinham sido canceladas voltaram.` : ''
      const over = r?.over_capacity
        ? ` Atenção: ${r.over_capacity} aula(s) já têm mais reservas que as vagas novas. Ninguém foi tirado.`
        : ''
      return base + reopened + over
    },
  )
}

export function removeSlot({ slotId }) {
  return call('admin_remove_slot', { p_slot: slotId }, (r) => {
    const parts = []
    if (r?.cancelled_bookings) parts.push(`${r.cancelled_bookings} reserva(s) desfeita(s)`)
    if (r?.fixed_students) parts.push(`${r.fixed_students} horário(s) fixo(s) desligado(s)`)
    return `Turma removida da grade.${parts.length ? ` ${parts.join(' e ')}: avise os alunos.` : ''}`
  })
}

export function setBoxRules({ boxId, minCancelMinutes, bookAheadDays, graceDays }) {
  return call(
    'admin_set_box_rules',
    { p_box: boxId, p_min_cancel_minutes: Number(minCancelMinutes), p_book_ahead_days: Number(bookAheadDays), p_grace_days: Number(graceDays) },
    'Regras salvas. Já valem para as próximas reservas.',
  )
}
