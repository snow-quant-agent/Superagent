/** Source status view (health, filtered Triggers, dropped replies) and Source settings cards. */
import { Fragment, useCallback, useEffect, useState } from 'react'
import type { FieldSpec } from '../sources/kind.ts'
import { usePoll, type AgentsFinding, type ApiResponse, type DroppedReply, type SourceStatusRow, type SourceView } from './api.ts'
import { Button, DisclosureRow, Dot, Icon, InfoTip, SegmentedControl, Switch, Tag } from './controls.tsx'
import { SaveBar } from './draft.tsx'
import { sourceMark } from './marks.ts'
import { usePanel, usePanelData } from './provider.tsx'
import { setupPage, settingsRoute, type Route } from './route.ts'
import { ConfigHistory, Fields, SourceField, useBlockDraft, useSettings } from './settings-kit.tsx'
import { actorName, errorText, healthText, localized, readableMarkers, reasonLabel, valueLabel, when } from './text.ts'
import { CheckSetupButton, Hint, LabelValue, LoadState, SetupMessage, StatusHead, When } from './widgets.tsx'

function SourceCard({ source }: { source: SourceView }) {
  const { t, call, notify } = usePanel()
  const { running } = usePanelData()
  const { reload } = useSettings()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const refreshLabels = async () => { const { added } = await call('POST sources/:id/labels',
    { id: source.id }); await reload(); return added }
  const draft = useBlockDraft(`source:${source.id}`, source.value, source.revision)
  const value = draft.value
  const { problem, value: saved } = source
  const changed = (key: string) => String(value.config[key] ?? '') !== String(saved.config[key] ?? '')
  // Saving a modified setup-sensitive field restarts dsh-superagent, interrupting running Assignments.
  const restarts = draft.dirty && source.restarts.some(changed)
  const description = localized(t, source.description)
  // Hide derived facts for unsaved field edits until the new value is saved.
  const scan = async () => {
    try {
      const { requested } = await call('POST sources/:id/scan', { id: source.id })
      if (!requested) { notify(t('scanUnavailable')); return }
      // Read the Source status once so the notice names what the scan saw instead of promising a later look.
      const rows = await call('GET sources')
      const detail = rows.find(row => row.id === source.id)?.health.find(entry => entry.name === 'agents')?.detail
      notify(detail ? t('scanDone', { detail }) : t('scanRequested'))
    } catch (failure) { notify(errorText(failure)) }
  }
  const scanButton = source.scan ? <Button variant="outline" size="sm" icon={<Icon name="refresh" size={14} />} onClick={scan}>
    {t('scanNow')}</Button> : undefined
  const field = (spec: FieldSpec) => <SourceField key={spec.key} field={spec} value={value.config[spec.key]} saved={saved.config[spec.key]}
    action={spec.key === 'autoOrigin' ? scanButton : undefined}
    labels={source.labels}
    refreshLabels={refreshLabels} fact={spec.type === 'fact' || !changed(spec.key) ? source.facts[spec.key] : undefined}
    onChange={next => draft.edit({ ...value, config: { ...value.config, [spec.key]: next } })} />
  const advanced = source.fields.filter(spec => spec.advanced)
  return <form id={`dt-source-${source.id}`} className="dt-card" onSubmit={event => { void draft.submit(event) }}>
    <Fields disabled={draft.busy}>
      <div className="dt-card-head">
        <div className="dt-row-main">
          <div className="dt-row-title">
            <span className="dt-card-title">{localized(t, source.title)}</span>{description && <InfoTip text={description} />}
            {!source.installed && <Tag tone="warning">{t('sourceNotInstalled')}</Tag>}
          </div>
        </div>
        {source.installed && <Switch checked={value.enabled} onChange={enabled => draft.edit({ ...value, enabled })}
          label={t('sourceEnable', { name: localized(t, source.title) })} />}

      </div>
      {problem && <div className="dt-row-buttons">
        <p className="dt-error" role="status"><SetupMessage problem={problem} lead /></p><CheckSetupButton />
      </div>}
      {!source.installed && <Hint>{t('sourceNotInstalledHint')}</Hint>}
      {source.installed && source.fields.filter(spec => !spec.advanced).map(field)}
      {source.installed && advanced.length > 0 && <DisclosureRow icon={<Icon name="settings" />} title={t('advanced')} open={advancedOpen}
        onToggle={() => setAdvancedOpen(!advancedOpen)}>
        <div className="dt-disclosure-body">{advanced.map(field)}</div>
      </DisclosureRow>}
    </Fields>
    <SaveBar {...draft} status={restarts && running > 0 ? t('restartInterrupts', { count: running }) : undefined}
      onDiscard={draft.discard} />
  </form>
}

/**
 * The last scan of the machine's other AI Sessions, one row each: open Sessions can be handed over here, which accepts the
 * Trigger the scan emitted directly instead of hoping the assessor judges it worthwhile a second time.
 */
export function SourceSettings({ focus }: { focus?: string }) {
  const { sources } = useSettings().settings
  useEffect(() => { if (focus) document.getElementById(`dt-source-${focus}`)?.scrollIntoView?.({ block: 'start' }) }, [focus])
  return <div className="dt-form">
    {sources.map(source => <SourceCard key={source.id} source={source} />)}
    <ConfigHistory blocks={['source:']} />
  </div>
}

function DroppedReplies({ items }: { items: DroppedReply[] }) {
  const { t, navigate } = usePanel()
  const [open, setOpen] = useState(false)
  // Link to the message's Ticket, or fall back to its Thread for messages queued before receipts recorded `ticketId`.
  const target = (item: DroppedReply): { route: Route; name: string } | undefined => item.ticket
    ? { route: { page: 'execution', id: item.ticket.id }, name: item.ticket.title }
    : item.thread ? { route: { page: 'trigger', id: item.thread }, name: t('term.thread') } : undefined
  return <DisclosureRow icon={<Icon name="dismiss" />} title={<>{t('sourceDroppedTitle')} <span
    className="dt-count">{items.length}</span></>} open={open}
    onToggle={() => setOpen(!open)}>
    <div className="dt-disclosure-body">
      <Hint>{t('sourceDroppedHint')}</Hint>
      <ul className="dt-list">{items.map(item => {
        const link = target(item)
        return <li key={item.id} className="dt-row"><Dot state="idle" /><div className="dt-row-main">
          <div className="dt-row-title dt-line">{readableMarkers(t, item.preview) || t('empty')}</div>
          <div className="dt-row-meta">
            <Tag tone="neutral">{reasonLabel(t, item.dropped.reason)}</Tag><When at={item.dropped.at} />
            {link && <button type="button" className="dt-textlink" onClick={() => navigate(link.route)}>{link.name}</button>}
          </div>
        </div></li>
      })}</ul>
    </div>
  </DisclosureRow>
}
function SourceRow({ source }: { source: SourceStatusRow }) {
  const { t, navigate } = usePanel()
  const { setup } = usePanelData()
  const [filteredOpen, setFilteredOpen] = useState(false)
  const { problem, dropped } = source
  const { dot, label: state } = sourceMark(t, source.state)
  const { received, filtered, lastAt } = source.stats
  // Omit healthy parts and suppress per-part notes when a setup problem already explains why the Source is stopped.
  const notes = source.enabled && !problem && !setup?.problem ? source.health.filter(item => item.state === 'error'
    || item.state === 'paused') : []
  return <li className="dt-row">
    <Dot state={dot} label={state} />
    <div className="dt-row-main">
      <div className="dt-row-title"><span className="dt-row-name">{localized(t, source.title)}</span><span className="dt-status-text"
        data-state={dot}>{state}</span></div>
      <div className="dt-row-meta">
        {received > 0 && <LabelValue label={t('sourceReceivedLabel')}
          value={received} />}{filtered > 0 && <LabelValue label={t('sourceFilteredLabel')} value={filtered} />}
        {lastAt && <LabelValue label={t('sourceLatestLabel')} value={when(lastAt, t('lang'))} />}
      </div>
      {problem && <p className="dt-error">
        <SetupMessage problem={problem} lead /> <button type="button" className="dt-textlink"
          onClick={() => navigate(settingsRoute('source', { source: source.id }))}>
          {t('sourceOpenSettings')}
        </button>
      </p>}
      {notes.map(item => <p key={item.name} className={item.state === 'error' ? 'dt-error dt-clamp' : 'dt-hint dt-clamp'}>
        {valueLabel(t, 'health', item.name)}{t('labelSeparator')}<span className={item.code ? undefined : 'dt-mono'}>{healthText(t,
          item)}</span>
      </p>)}
      {source.filtered.length > 0 && <DisclosureRow icon={<Icon name="filter" />} title={t('sourceFilteredTitle')} open={filteredOpen}
        onToggle={() => setFilteredOpen(!filteredOpen)}>
        <div className="dt-disclosure-body">
          <ul className="dt-list">{source.filtered.map(item => <li key={item.id} className="dt-row"><Dot state="idle" /><div
            className="dt-row-main">
            <div className="dt-row-title">{actorName(t, item.actor)}{t('labelSeparator')}{readableMarkers(t, item.preview)
              || t('empty')}</div>
            <div className="dt-row-meta"><Tag tone="neutral">{reasonLabel(t, item.reason)}</Tag><When at={item.at} /></div>
          </div></li>)}</ul>
        </div>
      </DisclosureRow>}
      {dropped.length > 0 && <DroppedReplies items={dropped} />}
    </div>
  </li>
}

export function SourceStatus() {
  const { t, call, navigate } = usePanel()
  const { setup } = usePanelData()
  const { data, error } = usePoll(() => call('GET sources'), [])
  // Global deployment setup problems halt all Sources and show at the top; Source-specific setup problems show on that Source's row.
  const elsewhere = setup?.problem?.place === 'deployment' ? setup.problem : undefined
  return <div className="dt-form">
    <StatusHead hint={t('sourceStatusIntro')} settings="source" />
    {elsewhere && <p className="dt-error">
      <SetupMessage problem={elsewhere} lead /> <button type="button" className="dt-textlink"
        onClick={() => navigate(setupPage(elsewhere.place))}>{t('setupFixLink')}</button>
    </p>}
    <LoadState error={error} loading={!data} />
    {data && <ul className="dt-list">{data.map(source => <SourceRow key={source.id} source={source} />)}</ul>}
    <AgentsScan />
  </div>
}

function AgentsScan() {
  const { t, call, notify, navigate } = usePanel()
  const [view, setView] = useState<ApiResponse<'GET agents'>>()
  const [error, setError] = useState<Error>()
  const [tab, setTab] = useState<'todo' | 'ticketed' | 'done' | 'archived' | 'all'>('todo')
  // The finding whose handoff is choosing a Session, and the Sessions to choose from.
  const [choosing, setChoosing] = useState<string>()
  const [known, setKnown] = useState<{ id: string; title: string }[]>([])
  const [picked, setPicked] = useState('')
  const reload = useCallback(async () => { setView(await call('GET agents')) }, [call])
  useEffect(() => { reload().catch(setError) }, [reload])
  if (error) return <div className="dt-scan"><p className="dt-error">{errorText(error)}</p></div>
  if (!view) return <div className="dt-scan"><Hint>{t('agentsScanLoading')}</Hint></div>
  if (!view.at) return <div className="dt-scan"><Hint>{t('agentsScanNone')}</Hint></div>
  // Every Session sits in exactly one bucket, so acting on it moves it rather than making it vanish.
  const bucket = (finding: AgentsFinding): 'todo' | 'ticketed' | 'done' | 'archived' => finding.archived ? 'archived'
    : finding.ticketId ? finding.ticketOpen === false ? 'done' : 'ticketed' : finding.open ? 'todo' : 'done'
  const groups = { todo: [] as AgentsFinding[], ticketed: [] as AgentsFinding[], done: [] as AgentsFinding[], archived: [] as AgentsFinding[] }
  for (const finding of view.findings) groups[bucket(finding)].push(finding)
  const shown = tab === 'all' ? [...groups.todo, ...groups.ticketed, ...groups.done, ...groups.archived] : groups[tab]
  const count = (origin: string): number => view.findings.filter(finding => finding.origin === origin).length
  const choose = async (event: { preventDefault(): void; stopPropagation(): void }, finding: AgentsFinding) => {
    event.preventDefault()
    event.stopPropagation()
    setPicked('')
    setChoosing(`${finding.origin}:${finding.sessionId}`)
    // What a person can see in their workspace: the Sessions DSH has on disk, newest first.
    try { setKnown((await call('GET sessions', { query: { assignable: '1' } })).sessions
      .sort((left, right) => right.lastAt.localeCompare(left.lastAt))) }
    catch { setKnown([]) }
  }
  const handoff = async (event: { preventDefault(): void; stopPropagation(): void }, finding: AgentsFinding) => {
    event.preventDefault()
    event.stopPropagation()
    try {
      const { ticketId } = await call('POST agents/handoff', { body: { origin: finding.origin, sessionId: finding.sessionId,
        ...picked ? { assignee: picked } : {} } })
      notify(t('handoffStarted', { ticket: ticketId ? ticketId.slice(0, 8) : '—' }))
      await reload()
      // Straight to the check item: that is where the next step is.
      if (ticketId) navigate({ page: 'execution', id: ticketId })
    } catch (failure) { notify(t('handoffFailed', { error: errorText(failure) })) }
  }
  const archive = async (event: { preventDefault(): void; stopPropagation(): void }, finding: AgentsFinding) => {
    event.preventDefault()
    event.stopPropagation()
    try {
      await call('POST agents/archive', { body: { origin: finding.origin, sessionId: finding.sessionId, revision: finding.revision } })
      notify(t('archiveDone'))
      await reload()
    } catch (failure) { notify(t('archiveFailed', { error: errorText(failure) })) }
  }
  const field = (label: string, value: string) => <div className="dt-detail">
    <span className="dt-field-head">{label}</span><span className="dt-session-value">{value}</span>
  </div>
  return <div className="dt-scan">
    <div className="dt-card-head"><div className="dt-row-main"><div className="dt-row-title">
      <span className="dt-card-title">{t('agentsScanTitle')}</span>
      <Tag>{t('agentsScanOpen', { open: groups.todo.length, total: view.findings.length })}</Tag>
    </div>
    <div className="dt-detail">{t('agentsScanMeta', { at: when(view.at, t('lang')), mode: view.mode === 'manual' ? t('agentsScanManual') : t('agentsScanAuto') })}
      {' · '}DSH {count('dsh')} / ZCode {count('zcode')} / Claude {count('claude')}</div></div></div>
    <div className="dt-field">
      <SegmentedControl className="dt-segmented dt-scan-tabs" label={t('agentsScanTitle')} value={tab}
        options={[{ value: 'todo', label: t('agentsScanTabTodo', { count: groups.todo.length }) },
          { value: 'ticketed', label: t('agentsScanTabTicketed', { count: groups.ticketed.length }) },
          { value: 'done', label: t('agentsScanTabDone', { count: groups.done.length }) },
          { value: 'archived', label: t('agentsScanTabArchived', { count: groups.archived.length }) },
          { value: 'all', label: t('agentsScanTabAll', { count: view.findings.length }) }]}
        onChange={value => setTab(value as 'todo' | 'ticketed' | 'done' | 'archived' | 'all')} />
    </div>
    {shown.length === 0 && <Hint>{view.findings.length ? t('agentsScanEmptyGroup') : t('agentsScanEmpty')}</Hint>}
    {shown.map(finding => <Fragment key={`${finding.origin}:${finding.sessionId}`}>
      <details className="dt-session">
      <summary className="dt-session-head">
        <span className="dt-session-title">
          <span>{finding.open ? '●' : '○'} [{finding.origin}] {finding.title ?? finding.sessionId}</span>
          <span className="dt-detail">{finding.reason} · {when(finding.lastAt, t('lang'))}</span>
        </span>
        {finding.archived && <Tag>{t('archivedTag')}</Tag>}
        {finding.ticketId
          ? <Button variant="outline" size="sm" onClick={event => { event.preventDefault(); event.stopPropagation()
            navigate({ page: 'execution', id: finding.ticketId! }) }}>{finding.ticketOpen ? t('signalsTicket') : t('signalsTicketDone')} →</Button>
          : <Button variant="outline" size="sm" onClick={event => { void choose(event, finding) }}>{t('handoffNow')}</Button>}
        {!finding.archived && <Button variant="ghost" size="sm" onClick={event => { void archive(event, finding) }}>{t('archiveNow')}</Button>}
      </summary>
      <div className="dt-session-body">
        {field(t('agentsScanReason'), finding.reason)}
        {finding.request && field(t('agentsScanLast'), finding.request)}
        {finding.excerpt && finding.excerpt !== finding.request && <div className="dt-detail">
          <span className="dt-field-head">{t('agentsScanExcerpt')}</span>
          <div className="dt-session-excerpt">{finding.excerpt}</div>
        </div>}
        {finding.cwd && field(t('agentsScanCwd'), finding.cwd)}
        {field(t('agentsScanId'), `${finding.origin}:${finding.sessionId}`)}
        <div className="dt-detail"><span className="dt-field-head">{t('agentsScanRecord')}</span>
          <span className="dt-mono">{`sqb-pm/agents-scans/sessions/${finding.origin}-${finding.sessionId.replace(/[^A-Za-z0-9._-]+/g, '-')}.md`}</span></div>
      </div>
      </details>
      {choosing === `${finding.origin}:${finding.sessionId}` && <div className="dt-session-body">
              <div className="dt-detail">
                <span className="dt-field-head">{t('handoffSessionLabel')}</span>
                <select className="dt-select" value={picked} onChange={event => setPicked(event.target.value)}>
                  <option value="">{t('handoffSessionDefault')}</option>
                  {known.map(session => <option key={session.id} value={session.id}>{session.id}{session.title ? ` · ${session.title}` : ''}</option>)}
                </select>
              </div>
              <div className="dt-filters">
                <Button variant="outline" size="sm" onClick={event => { void handoff(event, finding) }}>{t('handoffConfirm')}</Button>
                <Button variant="ghost" size="sm" onClick={() => setChoosing(undefined)}>{t('newMatterCancel')}</Button>
              </div>
            </div>}
    </Fragment>)}
  </div>
}

