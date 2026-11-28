/** Execution status view (active Tickets and pause control) and Execution settings group (Executor capacity and workspace environment). */
import { useRef, useState } from 'react'
import { TicketBoard, stageGroup, type StageGroup } from './board.tsx'
import type { TicketFilter } from '../app/api.ts'
import { LIMITS } from '../limits.ts'
import { usePoll, type SettingsView, type SourceView, type StateView } from './api.ts'
import { Button, DisclosureRow, Icon, InfoTip, Input, Pill, SegmentedControl, Switch } from './controls.tsx'
import { SaveBar } from './draft.tsx'
import { usePanel } from './provider.tsx'
import { TicketLine } from './rows.tsx'
import { ConfigHistory, Field, Fields, ModelField, numberOf, useBlockDraft, useSettings } from './settings-kit.tsx'
import { errorText, localized } from './text.ts'
import { ConfirmButton, Hint, LabelValue, LoadMore, LoadState, Section, StatusHead } from './widgets.tsx'

type Layout = 'board' | 'list'
const GROUP_LABEL: readonly { group: StageGroup; label: 'board.person' | 'board.blocked' | 'board.doing' | 'board.done' }[] = [
  { group: 'person', label: 'board.person' }, { group: 'blocked', label: 'board.blocked' },
  { group: 'working', label: 'board.doing' }, { group: 'ended', label: 'board.done' },
]
interface ViewFilter { source: string; age: string }
const LAYOUT_KEY = 'dsh-superagent/execution-layout'
const VIEWS_KEY = 'dsh-superagent/execution-views'

/**
 * Browser storage, when it is usable. Some hosts expose `localStorage` without the Storage methods, and a view preference is
 * not worth failing a page for.
 */
const store = {
  get(key: string): string | null {
    try { return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function' ? localStorage.getItem(key) : null }
    catch { return null }
  },
  set(key: string, value: string): void {
    try { if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') localStorage.setItem(key, value) }
    catch { /* A view preference that cannot be stored is not an error. */ }
  },
}
const readViews = (): { name: string; filter: ViewFilter }[] => {
  try { return JSON.parse(store.get(VIEWS_KEY) ?? '[]') as { name: string; filter: ViewFilter }[] } catch { return [] }
}

/** Opens a matter by hand: a title, what to do, and which Session works on it. */
function NewMatter({ onCreated }: { onCreated: () => Promise<void> }) {
  const { t, call, notify } = usePanel()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [scope, setScope] = useState('')
  const [assignee, setAssignee] = useState('')
  const [sessions, setSessions] = useState<{ id: string; title: string }[]>([])
  const [busy, setBusy] = useState(false)
  const start = async (): Promise<void> => {
    setOpen(true)
    try { setSessions((await call('GET sessions', { query: { assignable: '1' } })).sessions) } catch { setSessions([]) }
  }
  const create = async (): Promise<void> => {
    if (!title.trim() || !scope.trim()) return
    setBusy(true)
    try {
      await call('POST agents/new', { body: { title: title.trim(), scope: scope.trim(), ...assignee ? { assignee } : {} } })
      notify(t('newMatterCreated'))
      setTitle(''); setScope(''); setAssignee(''); setOpen(false)
      await onCreated()
    } catch (failure) { notify(t('newMatterFailed', { error: errorText(failure) })) }
    finally { setBusy(false) }
  }
  if (!open) return <div className="dt-filters"><Button variant="outline" size="sm" icon="plus"
    onClick={() => { void start() }}>{t('newMatter')}</Button></div>
  return <div className="dt-card">
    <div className="dt-card-head"><span className="dt-card-title">{t('newMatter')}</span></div>
    <Field label={t('newMatterTitle')}><Input value={title} onChange={event => setTitle(event.target.value)} /></Field>
    <Field label={t('newMatterScope')}><textarea className="dt-textarea" rows={3} value={scope}
      onChange={event => setScope(event.target.value)} /></Field>
    <Field label={t('newMatterSession')} hint={t('newMatterSessionHint')}>
      <select className="dt-select" value={assignee} onChange={event => setAssignee(event.target.value)}>
        <option value="">{t('newMatterNone')}</option>
        {sessions.map(session => <option key={session.id} value={session.id}>{session.id}{session.title ? ` · ${session.title}` : ''}</option>)}
      </select>
    </Field>
    <div className="dt-filters">
      <Button variant="outline" size="sm" onClick={() => { void create() }} disabled={busy || !title.trim() || !scope.trim()}>{t('newMatterCreate')}</Button>
      <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{t('newMatterCancel')}</Button>
    </div>
  </div>
}

/** The board is the default: what a person needs is which column a matter sits in, not a flat table. */
export function ExecutionStatus({ filter: current, state, reload }: {
  filter: TicketFilter; state: StateView; reload: () => Promise<void>
}) {
  const { t, call, navigate } = usePanel()
  const [limit, setLimit] = useState(20)
  const [layout, setLayout] = useState<Layout>(() => (store.get(LAYOUT_KEY) === 'list' ? 'list' : 'board'))
  const switchLayout = (next: Layout): void => { store.set(LAYOUT_KEY, next); setLayout(next) }
  const [filter, setFilter] = useState<ViewFilter>({ source: 'all', age: 'all' })
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [views, setViews] = useState<{ name: string; filter: ViewFilter }[]>(readViews)
  const [listGroup, setListGroup] = useState<StageGroup>('working')
  const { data, error, reload: reloadTickets } = usePoll(
    () => call('GET tickets', { query: { state: layout === 'board' ? 'open' : listGroup === 'ended' ? 'ended' : 'open',
      limit: layout === 'board' ? 100 : 100 } }), [limit, layout, listGroup])
  const { paused, load: { maxWorkers } } = state
  const pause = async () => { await call('POST executor/pause', { body: { paused: !paused } }); await reload() }
  const status = state.setup.problem ? { tone: 'warning', label: t('executorWaitingSetup') } : paused ? { tone: 'warning',
    label: t('processingPaused') }
    : { tone: 'ongoing', label: t('executorRunning') }
  const action = paused ? 'resumeProcessing' : 'pauseProcessing'
  const keep = (ticket: { threads: { source?: string }[]; updatedAt: string }): boolean => {
    if (filter.source !== 'all' && ticket.threads[0]?.source !== filter.source) return false
    if (filter.age === 'all') return true
    const hours = filter.age === '24h' ? 24 : 24 * 7
    return Date.now() - Date.parse(ticket.updatedAt) <= hours * 3_600_000
  }
  // The board groups its own columns, so it takes every open Ticket; only the list narrows to one group.
  const visible = (data?.items ?? []).filter(keep)
  const items = layout === 'board' ? visible : visible.filter(ticket => stageGroup(ticket) === listGroup)
    .sort((left, right) => (left.priority ?? 9) - (right.priority ?? 9) || right.updatedAt.localeCompare(left.updatedAt))
    .sort((left, right) => (left.priority ?? 9) - (right.priority ?? 9) || right.updatedAt.localeCompare(left.updatedAt))
  const toggle = (id: string): void => setSelected(previous => {
    const next = new Set(previous)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const bulk = async (request: 'stop' | 'retry'): Promise<void> => {
    for (const id of selected) await call(request === 'stop' ? 'POST tickets/:id/stop' : 'POST tickets/:id/retry', { id }).catch(() => undefined)
    setSelected(new Set())
    await reloadTickets()
  }
  const saveView = (): void => {
    const name = typeof window !== 'undefined' && typeof window.prompt === 'function' ? window.prompt(t('viewName'))?.trim() : undefined
    if (!name) return
    const next = [...views.filter(view => view.name !== name), { name, filter }]
    store.set(VIEWS_KEY, JSON.stringify(next)); setViews(next)
  }
  return <>
    <StatusHead hint={t('executionStatusIntro')} settings="execution" />
    <div className="dt-row-meta dt-status-line">
      <span className="dt-status-text" data-state={status.tone}>{status.label}</span>
      {!state.setup.problem && <>
        <LabelValue label={t('executingLabel')} value={`${state.load.running} / ${maxWorkers}`} />
        <LabelValue label={t('queuedLabel')} value={state.load.queued} />
      </>}
      <ConfirmButton variant="outline" icon={paused ? 'play' : 'pause'} label={t(action)} title={t(action)} message={t(paused
        ? 'resumeProcessingConfirm' : 'pauseProcessingConfirm')} onConfirm={pause} />
    </div>
    <NewMatter onCreated={reloadTickets} />
    <div className="dt-filters">
      <SegmentedControl className="dt-segmented dt-field-segmented" label={t('layoutLabel')} value={layout}
        options={[{ value: 'board', label: t('layoutBoard') }, { value: 'list', label: t('layoutList') }]}
        onChange={value => switchLayout(value as Layout)} />
      {layout === 'list' && GROUP_LABEL.map(({ group, label }) => <Pill key={group} active={listGroup === group}
        onClick={() => { setLimit(20); setListGroup(group) }}>{t(label)}</Pill>)}
    </div>
    <div className="dt-filters">
      <select className="dt-select dt-filter-select" value={filter.source}
        onChange={event => setFilter({ ...filter, source: event.target.value })}>
        <option value="all">{t('filterAllSources')}</option>
        <option value="project">project</option><option value="agents">agents</option><option value="github">github</option>
      </select>
      <select className="dt-select dt-filter-select" value={filter.age} onChange={event => setFilter({ ...filter, age: event.target.value })}>
        <option value="all">{t('filterAllTime')}</option><option value="24h">{t('filter24h')}</option><option value="7d">{t('filter7d')}</option>
      </select>
      <Button variant="ghost" size="sm" onClick={saveView}>{t('saveView')}</Button>
      {views.map(view => <Pill key={view.name} active={view.filter.source === filter.source && view.filter.age === filter.age}
        onClick={() => setFilter(view.filter)}>{view.name}</Pill>)}
    </div>
    {layout === 'list' && current === 'idle' && <Hint>{t('idleHint')}</Hint>}
    <LoadState error={error} loading={!data} />
    {layout === 'board'
      ? <TicketBoard tickets={items} onChanged={reloadTickets} />
      : data && (items.length ? <>
        {selected.size > 0 && <div className="dt-filters">
          <span className="dt-hint">{t('selectedCount', { count: selected.size })}</span>
          <Button variant="outline" size="sm" onClick={() => { void bulk('retry') }}>{t('bulkRetry')}</Button>
          <Button variant="outline" size="sm" onClick={() => { void bulk('stop') }}>{t('bulkStop')}</Button>
        </div>}
        <ul className="dt-list">{items.map(ticket => <TicketLine key={ticket.id} ticket={ticket}
          selected={selected.has(ticket.id)} onSelect={() => toggle(ticket.id)}
          question={ticket.stage === 'person'} onChanged={reloadTickets} />)}</ul>
      </> : <Hint>{t('none')}</Hint>)}
    {layout === 'list' && data?.next_offset != null && <LoadMore onMore={() => setLimit(limit + 20)} />}
  </>
}

const firstSentence = (text: string): string => /^[^。；;.]*(?:[。；;]|\.(?=\s|$))?/.exec(text)?.[0] ?? text
function EnvironmentVariables({ groups, sources,
  onPick }: { groups: SettingsView['environment']['variables']; sources: SourceView[]; onPick: (key: string) => void }) {
  const { t } = usePanel()
  const [open, setOpen] = useState(false)
  const owner = (id: string) => id === 'executor' ? t('term.executor') : localized(t, sources.find(source => source.id === id)?.title ?? id)
  const count = groups.reduce((sum, group) => sum + group.variables.length, 0)
  return <DisclosureRow icon={<Icon name="hash" />} title={<>{t('environmentVariables')} <span className="dt-count">{count}</span></>}
    open={open} onToggle={() => setOpen(!open)}>
    <div className="dt-disclosure-body">
      <Hint>{t('environmentPick')}</Hint>
      <table className="dt-table">
        <thead><tr><th>{t('environmentKey')}</th><th>{t('environmentDescription')}</th><th>{t('environmentOwner')}</th></tr></thead>
        <tbody>{groups.flatMap(group => group.variables.map(variable => <tr key={variable.key}>
          <td><button type="button" className="dt-textlink dt-mono" onClick={() => onPick(variable.key)}>{variable.key}</button></td>
          <td title={localized(t, variable.description)}>{firstSentence(localized(t, variable.description))}</td>
          <td>{owner(group.owner)}{!group.enabled && <span className="dt-hint"> · {t('sourceOff')}</span>}</td>
        </tr>))}</tbody>
      </table>
    </div>
  </DisclosureRow>
}
export function ExecutionSettings() {
  const { t } = usePanel()
  const { blocks, environment, sources } = useSettings().settings
  // Keep raw user text (such as separators between blocked commands) in the draft and parse only on save.
  const executor = blocks.executor.value
  const saved = { ...executor, maxWorkers: String(executor.maxWorkers), blockedCommands: executor.blockedCommands.join(' ') }
  const draft = useBlockDraft('executor', saved, blocks.executor.revision,
    value => ({ ...value, maxWorkers: numberOf(value.maxWorkers), blockedCommands: value.blockedCommands.split(/[\s,]+/).filter(Boolean) }))
  const value = draft.value
  const edit = (next: Partial<typeof value>) => draft.edit({ ...value, ...next })
  const prepare = useRef<HTMLTextAreaElement>(null)
  const insert = (key: string) => {
    const field = prepare.current
    const at = field?.selectionStart ?? value.prepare.length, to = field?.selectionEnd ?? at
    edit({ prepare: `${value.prepare.slice(0, at)}"$${key}"${value.prepare.slice(to)}` })
    requestAnimationFrame(() => { field?.focus(); const caret = at + key.length + 3; field?.setSelectionRange(caret, caret) })
  }
  return <div className="dt-form">
    <form className="dt-form" onSubmit={event => { void draft.submit(event) }}>
      <Fields disabled={draft.busy}>
        <div className="dt-form dt-block">
          <h2 className="dt-block-title">{t('term.executor')}<InfoTip text={t('executorIntro')} /></h2>
          <Section title={t('executorModel')} hint={t('executorModelHint')}><ModelField id="dt-worker-model" value={value.model}
            onChange={model => edit({ model })} /></Section>
          <Field label={t('maxWorkers')} hint={t('maxWorkersHint')}>
            <Input type="number" min={LIMITS.maxWorkers.min} max={LIMITS.maxWorkers.max} required value={value.maxWorkers}
              onChange={event => edit({ maxWorkers: event.target.value })} />
          </Field>
        </div>
        <div className="dt-form dt-block">
          <h2 className="dt-block-title">{t('term.environment')}<InfoTip text={t('environmentIntro')} /></h2>
          <Field label={t('executionDirectory')} hint={t('executionDirectoryHint')} note={value.directory ? undefined
            : t('executionDirectoryDefault', { root: environment.root })}>
            <Input className="dt-mono" value={value.directory} placeholder={t('executionDirectoryEmpty')} spellCheck={false} pattern="/.*"
              onChange={event => edit({ directory: event.target.value })} />
          </Field>
          <Field label={t('prepareCommand')} hint={t('prepareCommandHint')}>
            <textarea ref={prepare} className="dt-textarea dt-mono" rows={3} maxLength={LIMITS.prepareCommand} spellCheck={false}
              placeholder={t('prepareCommandEmpty')} value={value.prepare}
              onChange={event => edit({ prepare: event.target.value })} />
          </Field>
          <EnvironmentVariables groups={environment.variables} sources={sources} onPick={insert} />
          <Field label={t('requireAssignee')} hint={t('requireAssigneeHint')}>
            <Switch checked={value.requireAssignee} onChange={checked => edit({ requireAssignee: checked })} label={t('requireAssignee')} />
          </Field>
          <Field label={t('executorDesk')} hint={t('executorDeskHint')}>
            <Input className="dt-mono" value={value.desk} placeholder={t('executorDeskNone')} spellCheck={false}
              onChange={event => edit({ desk: event.target.value })} />
          </Field>
          <Field label={t('blockedCommands')} hint={t('blockedCommandsHint')}>
            <Input className="dt-mono" value={value.blockedCommands} placeholder={t('blockedCommandsNone')} spellCheck={false}
              onChange={event => edit({ blockedCommands: event.target.value })} />
          </Field>
        </div>
      </Fields>
      <SaveBar {...draft} onDiscard={draft.discard} />
    </form>
    <ConfigHistory blocks={['executor', 'pause']} />
  </div>
}
