/** Ticket detail page: stage and actions, Mandate details, undelivered/delivered Inputs, subscribed Threads, and Assignments. */
import { useEffect, useState, type ReactNode } from 'react'
import { type ApiResponse,  ApiError, usePoll, type TicketPageView } from './api.ts'
import { Button, DisclosureRow, Dot, Icon, Input, Tag, type IconName } from './controls.tsx'
import { decisionMark, reportDot, ticketMark } from './marks.ts'
import { usePanel } from './provider.tsx'
import { settingsRoute } from './route.ts'
import { Earlier, ThreadLine, automatedRuns } from './rows.tsx'
import { actorName, errorText, localized, readableMarkers, reasonLabel, valueLabel, when } from './text.ts'
import { ActionLink, ConfirmButton, ExternalLink, Hint, KeyValues, LabelValue, LoadState, MarkdownLite, PageHead, Section, SessionButton,
  StageMark, When } from './widgets.tsx'

type Input = TicketPageView['inputs'][number]
function InputLine({ input, earlier = [] }: { input: Input; earlier?: { id: string; at: string; preview: string }[] }) {
  const { t, navigate } = usePanel()
  const trigger = input.kind === 'trigger' ? input.trigger : undefined
  return <li className="dt-row">
    <Dot state={input.delivered ? 'idle' : 'warning'} label={input.delivered ? t('inputDelivered') : t('inputUndelivered')} />
    <div className="dt-row-main">
      {trigger ? <div className="dt-row-title"><button type="button" className="dt-open" onClick={() => navigate({ page: 'trigger',
        id: trigger.thread, query: { trigger: trigger.id } })}>
        {actorName(t, trigger.actor)}{t('labelSeparator')}{readableMarkers(t, trigger.preview) || t('empty')}
      </button></div> : <div className="dt-row-title">{valueLabel(t, 'input', input.kind)}</div>}
      <div className="dt-row-meta">{input.kind === 'trigger' && <span>{valueLabel(t, 'input', input.kind)}</span>}<When
        at={input.at} /></div>
      {(input.kind === 'text' || input.kind === 'note') && input.text && <div className="dt-row-quote"><MarkdownLite text={input.text} /></div>}
      {trigger?.handback && <Hint>{t('inputHandedBack', { reason: trigger.handback.reason })}</Hint>}
      <Earlier items={earlier} />
    </div>
  </li>
}
function InputList({ inputs }: { inputs: Input[] }) {
  const sender = (input: Input) => input.kind === 'trigger' && input.trigger && !input.trigger.human
    ? `${input.trigger.actor.source}:${input.trigger.actor.id}` : undefined
  const shown = (input: Input) => ({ id: input.id, at: input.at, preview: input.kind === 'trigger' ? input.trigger?.preview ?? '' : '' })
  return <ul className="dt-list">{automatedRuns(inputs, sender).map(run => <InputLine key={run.item.id} input={run.item}
    earlier={run.earlier.map(shown)} />)}</ul>
}

function Details({ icon, title, open = false, children }: { icon: IconName; title: ReactNode; open?: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open)
  return <DisclosureRow icon={<Icon name={icon} />} title={title} open={shown} onToggle={() => setShown(!shown)}>
    <div className="dt-disclosure-body">{children}</div>
  </DisclosureRow>
}
function Assignments({ ticket }: { ticket: TicketPageView }) {
  const { t } = usePanel()
  const report = (state: string) => t('assignmentReportShort', { state: valueLabel(t, 'report', state) })
  return <ul className="dt-list">{ticket.assignments.slice().reverse().map((item, index) => <li key={item.id} className="dt-row">
    <Dot state={item.state === 'running' ? reportDot(item.report?.state) : 'idle'} label={valueLabel(t, 'assignment', item.state)} />
    <div className="dt-row-main">
      <div className="dt-row-title">{t('assignmentNumber', { number: ticket.assignments.length - index })}</div>
      <div className="dt-row-meta">
        {/* A running Assignment whose worker reported a non-progress state has ended its turn; show that report as its tag and end its span there. */}
        {item.turnEndedAt && item.report ? <Tag tone="neutral">{report(item.report.state)}</Tag> : <Tag tone={item.state === 'running'
          ? 'info'
          : 'neutral'}>{valueLabel(t, 'assignment', item.state)}</Tag>}
        {item.state !== 'running' && item.report && <span>{report(item.report.state)}</span>}
        <span>{t('assignmentSpan', { from: when(item.startedAt ?? item.createdAt, t('lang')), to: when(item.endedAt ?? item.turnEndedAt,
          t('lang')) || t('now') })}</span>
        {item.endedReason && <span>{reasonLabel(t, item.endedReason)}</span>}
      </div>
    </div>
    {item.ref && item.ref !== ticket.sessionId && <div className="dt-row-actions"><SessionButton variant="outline"
      sessionId={item.ref} /></div>}
  </li>)}</ul>
}
/** The work log: what a person tried and what came out of it, newest first. */
function Comments({ ticket }: { ticket: ApiResponse<'GET tickets/:id'> }) {
  const { t, call, notify } = usePanel()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async (): Promise<void> => {
    if (!text.trim()) return
    setBusy(true)
    try { await call('POST tickets/:id/comments', { id: ticket.id, body: { text: text.trim() } }); setText('') }
    catch (failure) { notify(errorText(failure)) }
    finally { setBusy(false) }
  }
  const decide = async (logId: string, accept: boolean): Promise<void> => {
    try { await call('POST tickets/:id/logs/:logId/decide', { id: ticket.id, logId, body: accept ? { accept } : { accept, code: 'vague' } }) }
    catch (failure) { notify(errorText(failure)) }
  }
  const comments = [...(ticket.comments ?? [])].reverse()
  return <Section title={t('commentsTitle')} count={comments.length || undefined}>
    <div className="dt-filters">
      <textarea className="dt-textarea" rows={2} value={text} placeholder={t('commentsPlaceholder')}
        onChange={event => setText(event.target.value)} />
      <Button variant="outline" size="sm" onClick={() => { void add() }} disabled={busy || !text.trim()}>{t('commentsAdd')}</Button>
    </div>
    {(ticket.pendingLogs ?? []).map(entry => <div key={entry.id} className="dt-banner">
      <span className="dt-banner-label">{t('logPending')}</span>
      <div className="dt-session-excerpt">{entry.text}</div>
      <div className="dt-banner-actions">
        <Button variant="outline" size="sm" onClick={() => { void decide(entry.id, true) }}>{t('logAccept')}</Button>
        <Button variant="ghost" size="sm" onClick={() => { void decide(entry.id, false) }}>{t('logReject')}</Button>
      </div>
    </div>)}
    {comments.length === 0 && !(ticket.pendingLogs ?? []).length ? <Hint>{t('commentsEmpty')}</Hint> : <ul className="dt-plain-list">{comments.map(comment => <li key={comment.id}>
      <div className="dt-detail"><span className="dt-hint">{when(comment.at, t('lang'))} · {comment.author}</span></div>
      <div className="dt-session-excerpt">{comment.text}</div>
    </li>)}</ul>}
  </Section>
}

/** How urgent this check item is: set by the assessor on accept, or by a person here. */
function Priority({ ticket }: { ticket: ApiResponse<'GET tickets/:id'> }) {
  const { t, call, notify } = usePanel()
  const [busy, setBusy] = useState(false)
  const set = async (value: number): Promise<void> => {
    setBusy(true)
    try { await call('POST tickets/:id/priority', { id: ticket.id, body: value < 0 ? { priority: -1 } : { priority: value } }) }
    catch (failure) { notify(errorText(failure)) }
    finally { setBusy(false) }
  }
  return <div className="dt-row-meta">
    <span className="dt-hint">{t('priorityLabel')}</span>
    {[0, 1, 2, 3, -1].map(value => <button key={value} type="button" disabled={busy}
      className={value === (ticket.priority ?? -1) ? 'dt-priority dt-priority-on' : 'dt-priority'}
      data-p={value < 0 ? undefined : value} onClick={() => { void set(value) }}>
      {value < 0 ? t('priorityNone') : `P${value}`}</button>)}
    {ticket.priorityReason && <span className="dt-hint">{ticket.priorityReason}</span>}
  </div>
}

/** Which Session this check item's next run uses, and where a person changes it. */
function Assignee({ ticket }: { ticket: ApiResponse<'GET tickets/:id'> }) {
  const { t, call, notify } = usePanel()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(ticket.assignee ?? '')
  const [sessions, setSessions] = useState<{ id: string; title: string }[]>([])
  // Show a Session by the name a person sees in their workspace, not by its id.
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => { setValue(ticket.assignee ?? '') }, [ticket.assignee])
  useEffect(() => {
    call('GET sessions').then(result => setNames(Object.fromEntries(result.sessions.filter(session => session.title)
      .map(session => [session.id, session.title])))).catch(() => { /* the id stays a usable fallback */ })
  }, [call])
  const start = async (): Promise<void> => {
    setEditing(true)
    try { setSessions((await call('GET sessions', { query: { assignable: '1' } })).sessions) } catch { setSessions([]) }
  }
  const save = async (): Promise<void> => {
    try { await call('POST tickets/:id/assign', { id: ticket.id, body: value.trim() ? { assignee: value.trim() } : {} }); setEditing(false) }
    catch (failure) { notify(errorText(failure)) }
  }
  return <div className="dt-row-meta">
    <LabelValue label={t('assigneeLabel')} value={<span title={ticket.sessionId || ticket.assignee || ''}>{(() => {
      const id = ticket.sessionId || ticket.assignee || ''
      return (id && names[id]) || id || t('assigneeDefault')
    })()}</span>} />
    {!editing && <button type="button" className="dt-textlink" onClick={() => { void start() }}>{t('assigneeChange')}</button>}
    {editing && <>
      <select className="dt-select" value={value} onChange={event => setValue(event.target.value)}>
        <option value="">{t('assigneeDefault')}</option>
        {sessions.map(session => <option key={session.id} value={session.id}>{session.id}{session.title ? ` · ${session.title}` : ''}</option>)}
        {value && !sessions.some(session => session.id === value) && <option value={value}>{value}</option>}
      </select>
      <Button variant="outline" size="sm" onClick={() => { void save() }}>{t('assigneeSave')}</Button>
      <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>{t('newMatterCancel')}</Button>
    </>}
  </div>
}

/** The checklist that makes a check item done: completion is the share of steps ticked. */
function Steps({ ticket }: { ticket: ApiResponse<'GET tickets/:id'> }) {
  const { t, call, notify } = usePanel()
  const [steps, setSteps] = useState(ticket.steps ?? [])
  const [text, setText] = useState('')
  useEffect(() => { setSteps(ticket.steps ?? []) }, [ticket.steps])
  const save = async (next: { id?: string; text: string; done: boolean }[]): Promise<void> => {
    setSteps(next.map(step => ({ id: step.id ?? `new-${step.text}`, text: step.text, done: step.done })))
    try { await call('PUT tickets/:id/steps', { id: ticket.id, body: { steps: next } }) }
    catch (failure) { notify(errorText(failure)) }
  }
  const done = steps.filter(step => step.done).length
  const add = async (): Promise<void> => {
    if (!text.trim()) return
    await save([...steps, { text: text.trim(), done: false }])
    setText('')
  }
  return <Section title={t('stepsTitle')} count={steps.length ? `${done}/${steps.length}` : undefined}>
    {steps.length === 0 && <Hint>{t('stepsEmpty')}</Hint>}
    <ul className="dt-plain-list">{steps.map(step => <li key={step.id} className="dt-step">
      <label className="dt-step-label">
        <input type="checkbox" checked={step.done} onChange={() => { void save(steps.map(item => item.id === step.id
          ? { ...item, done: !item.done } : item)) }} />
        <span className={step.done ? 'dt-step-done' : undefined}>{step.text}</span>
      </label>
      <button type="button" className="dt-textlink" onClick={() => { void save(steps.filter(item => item.id !== step.id)) }}>
        {t('stepsRemove')}
      </button>
    </li>)}</ul>
    <div className="dt-filters">
      <Input value={text} placeholder={t('stepsAdd')} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') void add() }} />
      <Button variant="outline" size="sm" onClick={() => { void add() }}>{t('stepsAddButton')}</Button>
    </div>
  </Section>
}

/** What happened on the Ticket, newest first: the Assignments and the messages delivered to it, in one line each. */
function Activity({ ticket }: { ticket: ApiResponse<'GET tickets/:id'> }) {
  const { t } = usePanel()
  const events = [
    ...ticket.assignments.map(assignment => ({ at: assignment.startedAt ?? assignment.createdAt,
      text: `${t('activityAssignment')} · ${assignment.state}${assignment.report ? ` · ${t(`report.${assignment.report.state}` as 'report.ready')}` : ''}` })),
    ...ticket.inputs.map(input => ({ at: input.at,
      text: `${t('activityInput')} · ${input.kind}${input.delivered ? '' : ` · ${t('activityUndelivered')}`}` })),
  ].filter(event => event.at).sort((left, right) => right.at.localeCompare(left.at)).slice(0, 20)
  if (events.length < 2) return undefined
  return <Section title={t('activityTitle')} count={events.length}>
    <ul className="dt-plain-list">{events.map((event, index) => <li key={index} className="dt-detail">
      <span className="dt-hint">{when(event.at, t('lang'))}</span>{' · '}{event.text}
    </li>)}</ul>
  </Section>
}

function MandateDetails({ ticket, actor }: { ticket: TicketPageView; actor: string }) {
  const { t, navigate } = usePanel()
  const { mandate, decision } = ticket
  const fact = (item: TicketPageView['basis']['facts'][number]): string => {
    if (item.name === 'legacyAuthority') return valueLabel(t, 'legacy', item.value)
    if (item.name === 'mode' || item.name === 'addressed') return valueLabel(t, item.name, item.value)
    if (item.name === 'admission') return valueLabel(t, 'admissionCell', item.value)
    if (item.name === 'rules') return item.value.map(rule => rule.name).join(t('listSeparator'))
    return item.name === 'sender' ? item.value : t('yes')
  }
  const { legacy } = ticket.basis
  // Omit `sender` when it matches `actor`, which is already shown on the status line.
  const facts = ticket.basis.facts.filter(item => !(item.name === 'sender' && item.value === actor))
  const direction = decision?.direction
  const rows: [string, ReactNode][] = decision ? [
    [t('term.trigger'), <button type="button" className="dt-trigger-link" onClick={() => navigate({ page: 'trigger', id: decision.thread,
      query: { trigger: decision.triggerIds[0] ?? '' } })}>
      <span className="dt-trigger-text">{readableMarkers(t, decision.preview) || t('empty')}</span>
      <span className="dt-row-meta"><span>{valueLabel(t, 'source', mandate.actor.source)} · {actor}</span><When at={decision.at} /></span>
    </button>],
    [t('term.decision'), <div className="dt-kv-stack">
      <span>{decisionMark(t, decision.outcome).label}</span>
      <Hint>{reasonLabel(t, decision.reason)}</Hint>
      {decision.rules.map(rule => <Hint key={rule.id}>{t(rule.matched ? 'ruleMatched' : 'ruleUnmatched', { rule: rule.name,
        reason: rule.reason })}</Hint>)}
      {direction && <Hint>{t('directionLine', { intent: t(direction.implementation_requested ? 'intentYes' : 'intentNo'),
        basis: valueLabel(t, 'targetBasis', direction.target_basis),
        design: t(direction.requires_design_decision ? 'designNeeded' : 'designNotNeeded') })} {t('directionEvidence',
          { evidence: direction.evidence })}</Hint>}
    </div>],
  ] : []
  const version = <button type="button" className="dt-textlink dt-mono" onClick={() => navigate(settingsRoute('eval',
    { version: mandate.policyVersion }))}>{mandate.policyVersion.slice(0, 8)}</button>
  return <Section title={t('mandateDetails')} icon="shield">
    <KeyValues rows={[...rows, [t('term.scope'), legacy ? t('legacyScopeShort') : mandate.scope || t('empty')],
      ...facts.map((item): [string, string] => [valueLabel(t, 'basis', item.name), fact(item)]),
      ...legacy ? [] : [[t('policyVersion'), version] as [string, ReactNode]]]} />
  </Section>
}

export function TicketPage({ id }: { id: string }) {
  const { t, call } = usePanel()
  const { data, error, reload } = usePoll(() => call('GET tickets/:id', { id }), [id])
  const after = async (request: Promise<unknown>) => { await request; await reload() }
  if (!data) return <><PageHead
    title={t('term.ticket')} />{error instanceof ApiError && error.missing ? <Hint>{t('ticketNotFound')}</Hint> : <LoadState
      error={error} loading />}</>
  const status = ticketMark(t, data)
  const actor = actorName(t, data.mandate.actor)
  const { legacy } = data.basis
  const undelivered = data.inputs.filter(input => !input.delivered)
  const failedText = /^(?:\w+Error|Error)\b[:：]/.test(data.summary)
  const failed = data.stage === 'person' && data.action === 'failed'
  const opening = data.threads.find(thread => thread.url)
  const ended = data.ended && (() => {
    const outcome = valueLabel(t, 'outcome', data.ended.outcome), reason = reasonLabel(t, data.ended.reason), time = when(data.ended.at,
      t('lang'))
    return reason ? t('endedAt', { time, outcome, reason }) : t('endedAtShort', { time, outcome })
  })()
  const channel = data.channels[0]
  return <>
    <PageHead title={data.title}>
      {opening?.url && <ActionLink href={opening.url}>{t('openThread', { source: valueLabel(t, 'source', opening.source) })}</ActionLink>}
      {data.actions.retry && <ConfirmButton variant="outline" icon="refresh" label={t('retry')} title={t('retryTitle')}
        message={t('retryConfirm', { title: data.title })}
        onConfirm={() => after(call('POST tickets/:id/retry', { id }))} />}
      {data.state === 'open' && <ConfirmButton variant="outline" icon={data.writable ? 'review' : 'copy'} label={data.writable
        ? t('writableOff') : t('writableOn')} title={t('writableTitle')} message={t(data.writable ? 'writableOffConfirm' : 'writableOnConfirm',
        { title: data.title })} onConfirm={() => after(call('POST tickets/:id/writable', { id, body: { writable: !data.writable } }))} />}
      {data.ended && <ConfirmButton variant="outline" icon="refresh" label={t('reopen')} title={t('reopenTitle')}
        message={t('reopenConfirm', { title: data.title })}
        onConfirm={() => after(call('POST tickets/:id/reopen', { id }))} />}
      {data.canRerun && <ConfirmButton variant="outline" icon="play" label={t('rerun')} title={t('rerunTitle')}
        message={t('rerunConfirm', { title: data.title })}
        onConfirm={() => after(call('POST tickets/:id/rerun', { id, body: {} }))} />}
      {data.permanent && data.state === 'open' && <ConfirmButton variant="outline" icon="review" label={t('completeTicket')}
        title={t('completeTicketTitle')} message={t('completeConfirm', { title: data.title })}
        onConfirm={() => after(call('POST tickets/:id/complete', { id }))} />}
      {data.sessionId && <SessionButton variant="outline" sessionId={data.sessionId} />}
    </PageHead>
    {error && <LoadState error={error} loading={false} />}
    <div className="dt-row-meta dt-status-line">
      <StageMark state={status.dot} icon={status.icon} label={status.label} />
      <LabelValue label={t('ticketMandateLabel')} value={valueLabel(t, 'strength', data.mandate.strength)} />
      <LabelValue label={t('ticketActorLabel')} value={`${valueLabel(t, 'source', data.mandate.actor.source)} · ${actor}`} />
      <LabelValue label={t('ticketUpdatedLabel')} value={when(data.updatedAt, t('lang'))} />
    </div>
    {ended && <Hint>{ended}</Hint>}
    <Comments ticket={data} />
    {data.state === 'open' && <Priority ticket={data} />}
    {data.state === 'open' && <Assignee ticket={data} />}
    {data.state === 'open' && data.steps.length === 0 && <div className="dt-row-meta">
      <span className="dt-hint">{t('stepsGeneratedHint')}</span>
      <ConfirmButton variant="outline" icon="refresh" label={t('stepsGenerate')} title={t('stepsGenerateTitle')}
        message={t('stepsGenerateConfirm', { title: data.title })}
        onConfirm={() => after(call('POST tickets/:id/rerun', { id, body: { note: t('stepsGenerateNote') } }))} />
    </div>}
    {data.attention && <div className="dt-banner"><span className="dt-banner-label">{t('attentionPrefix')}</span><MarkdownLite
      text={data.attention.question} />
      {channel && <div className="dt-banner-actions">
        <ActionLink href={channel.url} icon="message">{t('answerIn', { source: valueLabel(t, 'source', channel.source) })}</ActionLink>
      </div>}</div>}
    {/* Ordinary progress stays in the Session/Channels; only a report that halted work (blocked/failed) is shown here. */}
    {data.actions.retry && data.summary && <p className={`dt-banner${failed ? ' dt-danger' : ''}${failedText ? ' dt-mono' : ''}`}>
      <span className="dt-banner-label">{t(failed ? 'failedPrefix' : 'blockedPrefix')}</span>{data.summary}
    </p>}
    {data.deliveryError && <p className="dt-banner dt-danger dt-mono">
      <span className="dt-banner-label">{t('deliveryFailedPrefix')}</span>{data.deliveryError}
    </p>}
    <Steps ticket={data} />
    <Activity ticket={data} />
    <MandateDetails ticket={data} actor={actor} />
    {undelivered.length > 0 && <Section title={t('undeliveredInputs')} count={undelivered.length}>
      <Hint>{data.deliveryError ? t('inputRetryHint') : data.paused ? t('inputPausedHint') : t('inputWaitingHint')}</Hint>
      <InputList inputs={undelivered} />
    </Section>}
    {data.threads.length > 0 && <Section title={t('subscribedThreads')} count={data.threads.length}>
      <ul className="dt-list">{data.threads.map(thread => <ThreadLine key={thread.key} thread={thread} ticketId={data.id}
        context={thread.context} />)}</ul>
    </Section>}
    <div className="dt-details">
      {/* A single Assignment adds nothing beyond the status line; list Assignments only once work has been resumed or handed over. */}
      {data.assignments.length > 1 && <Details icon="queue" title={`${t('term.assignment')} · ${data.assignments.length}`} open><Assignments
        ticket={data} /></Details>}
      {data.environment.length > 0 && <Details icon="settings" title={t('term.environment')}>
        <table className="dt-table"><tbody>{data.environment.map(variable => <tr key={variable.key} title={localized(t,
          variable.description)}>
          <td className="dt-mono">{variable.key}</td><td className="dt-mono">{variable.value || <span
            className="dt-hint">{t('empty')}</span>}</td>
        </tr>)}</tbody></table>
      </Details>}
      <Details icon="message" title={t('term.channel')}>
        <ul className="dt-plain-list">{data.channels.map((item, index) => <li key={index}>
          <ExternalLink href={item.url} icon={item.source === 'github' ? 'pull' : 'message'}>{localized(t, item.label)}</ExternalLink>
        </li>)}</ul>
      </Details>
      {data.inputs.length > undelivered.length && <Details icon="inbox" title={t('deliveredInputs',
        { count: data.inputs.length - undelivered.length })}>
        <InputList inputs={data.inputs.filter(input => input.delivered)} />
      </Details>}
      <Details icon="hash" title={t('identifiers')}>
        <KeyValues rows={[[t('ticketId'), <span className="dt-mono">{data.id}</span>], [t('executionDirectory'), <span
          className="dt-mono">{data.directory ?? t('empty')}</span>],
          ...legacy && data.mandate.scope ? [[t('legacyAssignment'), <span
            className="dt-mono dt-clamp">{data.mandate.scope}</span>] as [string, ReactNode]] : []]} />
      </Details>
    </div>
    {data.actions.stop && <div className="dt-danger-zone">
      <span className="dt-hint">{t('stopHint')}</span>
      <ConfirmButton variant="outline" label={t('stop')} title={t('stopConfirmTitle')} message={t('stopConfirm', { title: data.title })}
        onConfirm={() => after(call('POST tickets/:id/stop', { id }))} />
    </div>}
  </>
}
