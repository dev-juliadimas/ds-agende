/*
 * Notificações do administrador (sino do Painel).
 * Tabela notificacoes de supabase/migrations/20261212_notificacoes_admin.sql:
 * o RLS só deixa o owner ativo do box ler e mudar `lida`. Quem cria é o trigger em leads.
 */
import { requireSupabase } from '../supabase'
import { toFriendlyError } from './errors'

const COLS = 'id, box_id, tipo, titulo, mensagem, lead_id, nome, telefone, contexto, lida, created_at'

const fail = (error) => {
  throw Object.assign(new Error(error.message), toFriendlyError(error))
}

export async function fetchNotificacoes(boxId, limit = 30) {
  const { data, error } = await requireSupabase()
    .from('notificacoes')
    .select(COLS)
    .eq('box_id', boxId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) fail(error)
  return data || []
}

export async function countNaoLidas(boxId) {
  const { count, error } = await requireSupabase()
    .from('notificacoes')
    .select('id', { count: 'exact', head: true })
    .eq('box_id', boxId)
    .eq('lida', false)
  if (error) fail(error)
  return count || 0
}

export async function marcarLida(id, lida = true) {
  const { error } = await requireSupabase().from('notificacoes').update({ lida }).eq('id', id)
  if (error) fail(error)
}

export async function marcarTodasLidas(boxId) {
  const { error } = await requireSupabase().from('notificacoes').update({ lida: true }).eq('box_id', boxId).eq('lida', false)
  if (error) fail(error)
}
