/** The Sessions Tickets run in: what each is doing now, which check item it serves, and how far that item got. */
import type { ApiResponse } from './api.ts'
import { usePoll, type AgentsFinding } from './api.ts'
import { usePanel } from './provider.tsx'
import { errorText, when } from './text.ts'
import { Button, SegmentedControl, Tag } from './controls.tsx'
import { Hint, LoadState, Section, SessionButton, StatusHead } from './widgets.tsx'
import { useCallback, useEffect, useState } from 'react'

type Row = ApiResponse<'GET sessions'>['sessions'][number]

const stageLabel = (stage: string): string => `stage.${stage}`

export function SessionsPage() {
  const { t, call, navigate } = usePanel()
  const { data, error } = usePoll(() => call('GET sessions'), [])
  if (!data) return <LoadState error={error} loading />
  const rows = [...data.sessions].sort((left, right) => Number(right.live) - Number(left.live)
    || right.lastAt.localeCompare(left.lastAt))
  const stateLabel = (row: Row): string => row.state === 'running' ? t('sessionRunning') : row.state === 'idle'
    ? t('sessionIdle') : t('sessionUnloaded')
  return <>
    <StatusHead hint={t('sessionsIntro')} />
    {rows.length === 0 && <Hint>{t('sessionsNone')}</Hint>}
    {rows.length > 0 && <Section title={t('sessionsTitle')} count={rows.length}>
      <table className="dt-table">
        <thead><tr>
          <th>{t('sessionsSession')}</th><th>{t('sessionsState')}</th><th>{t('sessionsTicket')}</th>
          <th>{t('sessionsCompletion')}</th><th>{t('sessionsLastAt')}</th><th />
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>
          <td title={row.id}><span>{row.title || row.id}</span></td>
          <td>{stateLabel(row)}{row.live && <span className="dt-hint"> · {t('sessionsLive')}</span>}</td>
          <td>{row.tickets.length === 0 ? <span className="dt-hint">{t('sessionsNoTicket')}</span>
            : <ul className="dt-plain-list">{row.tickets.map(ticket => <li key={ticket.id}>
              <button type="button" className="dt-textlink" onClick={() => navigate({ page: 'execution', id: ticket.id })}>
                {ticket.title}
              </button>{' '}<span className="dt-hint">{ticket.live ? t(stageLabel(ticket.stage) as 'stage.working') : t('sessionsEnded')}</span>
            </li>)}</ul>}</td>
          <td>{row.steps.length ? `${row.steps.filter(step => step.done).length}/${row.steps.length}` : <span className="dt-hint">{t('sessionsNoSteps')}</span>}</td>
          <td className="dt-hint">{when(row.lastAt, t('lang'))}</td>
          <td><SessionButton sessionId={row.id} /></td>
        </tr>)}</tbody>
      </table>
    </Section>}
  </>
}
