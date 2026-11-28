/**
 * Kanban board over open Tickets: one column per what a Ticket is waiting for. A card opens the Ticket; its buttons do the
 * same work the list does, so a person can clear the board without leaving it.
 */
import { useCallback, useEffect, useState } from 'react'
import type { TicketRow } from './api.ts'
import { PriorityTag } from './rows.tsx'
import { ConfirmButton } from './widgets.tsx'
import { ticketMark } from './marks.ts'
import { usePanel } from './provider.tsx'
import { valueLabel, when } from './text.ts'
import { When } from './widgets.tsx'

/** The four states a person cares about; the board's columns and the list's filters both use them. */
export type StageGroup = 'person' | 'blocked' | 'working' | 'ended'
export const stageGroup = (ticket: { stage: string; action?: string }): StageGroup => {
  if (ticket.stage === 'ended') return 'ended'
  if (ticket.stage === 'person') return ticket.action === 'answer' || ticket.action === 'review' ? 'person' : 'blocked'
  return 'working'
}
type ColumnLabel = 'board.person' | 'board.blocked' | 'board.doing'
const COLUMNS: readonly { key: StageGroup; label: ColumnLabel }[] = [
  { key: 'person', label: 'board.person' },
  { key: 'blocked', label: 'board.blocked' },
  { key: 'working', label: 'board.doing' },
]

function Card({ ticket, onChanged }: { ticket: TicketRow; onChanged: () => Promise<void> }) {
  const { t, call, navigate } = usePanel()
  const mark = ticketMark(t, ticket)
  const after = async (request: Promise<unknown>) => { await request; await onChanged() }
  const source = ticket.threads[0]?.source
  return <article className="dt-card-item">
    <button type="button" className="dt-card-title-button" onClick={() => navigate({ page: 'execution', id: ticket.id })}>
      {ticket.title}
    </button>
    <div className="dt-card-meta">
      <span className="dt-card-mark" data-state={mark.dot} title={mark.label} />
      <span>{mark.label}</span>
      {ticket.priority !== null && <PriorityTag priority={ticket.priority} reason={ticket.priorityReason} />}
      {!ticket.assignee && !ticket.sessionId && <span className="dt-hint">{t('awaitingSession')}</span>}
      {source && <span className="dt-hint">· {valueLabel(t, 'source', source)}</span>}
      {ticket.steps.length > 0 && <span className="dt-hint">· {ticket.steps.filter(step => step.done).length}/{ticket.steps.length}</span>}
      {ticket.updatedAt && <When at={ticket.updatedAt} />}
    </div>
    {(ticket.actions.retry || ticket.actions.stop || ticket.canRerun) && <div className="dt-card-actions">
      {ticket.canRerun && <ConfirmButton variant="outline" icon="play" label={t('rerun')} title={t('rerunTitle')}
        message={t('rerunConfirm', { title: ticket.title })}
        onConfirm={() => after(call('POST tickets/:id/rerun', { id: ticket.id, body: {} }))} />}
      {ticket.actions.retry && <ConfirmButton variant="outline" icon="refresh" label={t('retry')} title={t('retryTitle')}
        message={t('retryConfirm', { title: ticket.title })} onConfirm={() => after(call('POST tickets/:id/retry', { id: ticket.id }))} />}
      {ticket.actions.stop && <ConfirmButton variant="outline" icon="stop" label={t('stop')} title={t('stopConfirmTitle')}
        message={t('stopConfirm', { title: ticket.title })} onConfirm={() => after(call('POST tickets/:id/stop', { id: ticket.id }))} />}
    </div>}
  </article>
}

/** Recently ended Tickets: a check item's work is still worth seeing after it closes. */
function DoneColumn({ onChanged }: { onChanged: () => Promise<void> }) {
  const { t, call, navigate } = usePanel()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<TicketRow[]>([])
  const load = useCallback(async () => {
    try { setRows((await call('GET tickets', { query: { state: 'ended', limit: 10 } })).items) } catch { setRows([]) }
  }, [call])
  useEffect(() => { if (open) void load() }, [open, load, onChanged])
  return <section className="dt-board-column" data-column="done">
    <header className="dt-board-head"><button type="button" className="dt-textlink" onClick={() => setOpen(!open)}>
      {t('board.done')}{open ? ' ▾' : ` ${rows.length || ''}`}
    </button><span className="dt-count">{open ? rows.length : ''}</span></header>
    {open && (rows.length ? rows.map(ticket => <article className="dt-card-item" key={ticket.id}>
      <button type="button" className="dt-card-title-button" onClick={() => navigate({ page: 'execution', id: ticket.id })}>
        {ticket.title}
      </button>
      <div className="dt-card-meta"><span className="dt-hint">{ticket.ended?.outcome ?? ''}</span>
        {ticket.updatedAt && <When at={ticket.updatedAt} />}</div>
    </article>) : <p className="dt-hint">{t('board.empty')}</p>)}
  </section>
}

/** The board: columns in the order a person acts, each with its open Tickets. */
export function TicketBoard({ tickets, onChanged }: { tickets: readonly TicketRow[]; onChanged: () => Promise<void> }) {
  const { t } = usePanel()
  return <div className="dt-board">{COLUMNS.map(column => {
    // Most urgent first, then the most recently touched.
    const mine = tickets.filter(ticket => stageGroup(ticket) === column.key)
      .sort((left, right) => (left.priority ?? 9) - (right.priority ?? 9) || right.updatedAt.localeCompare(left.updatedAt))
    return <section className="dt-board-column" key={column.key} data-column={column.key}>
      <header className="dt-board-head"><span>{t(column.label)}</span><span className="dt-count">{mine.length}</span></header>
      {mine.length ? mine.map(ticket => <Card key={ticket.id} ticket={ticket} onChanged={onChanged} />)
        : <p className="dt-hint">{t('board.empty')}</p>}
    </section>
  })}<DoneColumn onChanged={onChanged} /></div>
}

/** The one-line summary the board's cards show for a Ticket's age. */
export const cardWhen = (ticket: TicketRow): string => ticket.updatedAt ? when(ticket.updatedAt, 'zh') : ''
