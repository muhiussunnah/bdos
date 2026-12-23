'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import {
  Send, Sparkles, Loader2, Search, Clock, CalendarCheck, Repeat, Trophy,
  Plus, ArrowRight, Inbox as InboxIcon, MessagesSquare, ArrowDownLeft, Trash2,
  FileText, XCircle, PhoneCall, PenLine, TrendingUp, FolderSync, Folder, FolderInput, FolderPlus, X, UserCheck, Star,
} from 'lucide-react';
import { useApp } from '@/components/providers/AppProvider';
import { Card, EmptyState, Thinking, Modal, Avatar } from '@/components/ui';
import { usePager, Pagination, ConfirmDialog } from '@/components/listing';
import { LeadDrawer } from '@/components/LeadDrawer';
import { ComposeModal } from '@/components/ComposeModal';
import { FollowupList } from '@/components/FollowupList';
import { ThreadDrawer } from '@/components/ThreadDrawer';
import { PipelineTile, StageBar } from '@/components/PipelineTile';
import { ThreeDot, type MenuItem } from '@/components/Menu';
import { useInboxFolders, useInboxStars, FolderBar, StarButton, DRAG_TYPE, type InboxFoldersApi, type InboxStarsApi } from '@/components/InboxFolders';
import { LeadFront } from '@/components/sales/LeadFront';
import { useLeadLog, useSalesperson } from '@/components/sales/CallFlow';
import { nameFromEmail, otherReplier, setPrimaryContact } from '@/lib/sales';
import { LeadPicker } from '@/components/LeadPicker';
import { SenderFilter, useSenderFilter, messageMatchesSender, ownAddressOf, ALL_SENDERS } from '@/components/SenderFilter';
import { DateRangeSelect, ExportButton, useDateFilter } from '@/components/DateRange';
import { buildThreads, rangeBounds, inRange, rangeLabel, splitQuoted, draftOf, stamp, type Thread } from '@/lib/threads';
import { exportLeads, exportThreads } from '@/lib/export';
import { promoteScheduled } from '@/lib/scheduled';
import { fetchAll, MAX_MESSAGES } from '@/lib/fetchAll';
import { PIPELINE, isPipelineKey, stepOf, stageLabel, type PipelineKey } from '@/lib/pipeline';
import { relTime } from '@/lib/utils';
import type { Message, Lead, Stage } from '@/lib/types';

/** 1–7 are the pipeline steps (shared with the dashboard); 8–9 are conversation views. */
type StageKey = PipelineKey | 'inbox' | 'waiting';

const EXTRA: { key: Exclude<StageKey, PipelineKey>; n: number; label: string; icon: typeof Send; hint: string; color: string }[] = [
  { key: 'inbox', n: 8, label: 'Inbox', icon: InboxIcon, hint: 'Conversations with a reply', color: '#A435E8' },
  { key: 'waiting', n: 9, label: 'Waiting for answer', icon: Clock, hint: 'They replied — your turn', color: '#E08C1F' },
];

const STEP_ICON: Record<PipelineKey, React.ReactNode> = {
  lead: <Sparkles size={14} />, contacted: <PhoneCall size={14} />, followup: <Repeat size={14} />, meeting: <CalendarCheck size={14} />,
  deal: <FileText size={14} />, won: <Trophy size={14} />, disqualified: <XCircle size={14} />,
};

const EMPTY: Record<PipelineKey, string> = {
  lead: 'No new leads. Use Find leads or Add lead to fill the pipeline.',
  contacted: 'Nobody in Outreach sent. Leads land here after the first email — call them, log the result, and the system schedules what is next.',
  followup: 'No follow-ups pending.',
  meeting: 'No booked meetings yet. Answer a reply and mark it as Meeting booked.',
  deal: 'No active deals yet. Mark a lead as Active deal once a proposal is sent.',
  won: 'No wins yet. Mark a signed deal as Won to see it here.',
  disqualified: 'Nothing disqualified. Mark leads that are not a fit as Disqualified to keep the pipeline clean.',
};

const LS_STAGE = 'klientic.inbox.stage';
/** once per browser session: move replies that landed in the wrong project (see /api/inbox/reroute) */
const SS_RESORT = 'klientic.inbox.resorted.v131';
const ALL_KEYS: StageKey[] = [...PIPELINE.map((p) => p.key), ...EXTRA.map((e) => e.key)];

export default function InboxPage() {
  const { project, supabase, refreshCounts, user } = useApp();
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [stage, setStage] = useState<StageKey>('inbox');
  const [range, setRange] = useDateFilter('inbox');
  const [sender, setSender] = useSenderFilter('inbox');
  const [q, setQ] = useState('');
  const [drawerLead, setDrawerLead] = useState<Lead | null>(null);
  const [composeLead, setComposeLead] = useState<Lead | null>(null);
  const [threadKey, setThreadKey] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  // either a lead id (deletes the lead + everything linked) or a thread key (deletes just those messages)
  const [confirmDelete, setConfirmDelete] = useState<{ leadId?: string; threadKey?: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    try { const s = localStorage.getItem(LS_STAGE) as StageKey | null; if (s && ALL_KEYS.includes(s)) setStage(s); } catch { /* ignore */ }
  }, []);
  // Inbox folders: null = the main Inbox, otherwise the open folder
  const fx = useInboxFolders();
  const { by } = useSalesperson(null);
  const [folder, setFolder] = useState<string | null>(null);
  // starred ("important") conversations: they light up everywhere; the Starred chip lists them all
  const sx = useInboxStars();
  const [starView, setStarView] = useState(false);
  const pickStage = (s: StageKey) => { setStage(s); setFolder(null); setStarView(false); setQ(''); try { localStorage.setItem(LS_STAGE, s); } catch { /* ignore */ } };

  const load = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    await promoteScheduled(supabase, user.id).catch(() => 0); // drip-fed emails whose time has come
    const [{ data: m }, { data: l }] = await Promise.all([
      fetchAll<Message>((a, b) => supabase.from('messages').select('*').eq('project_id', project.id).order('created_at', { ascending: false }).order('id').range(a, b), MAX_MESSAGES).catch(() => []).then((data) => ({ data })),
      fetchAll<Lead>((a, b) => supabase.from('leads').select('*').eq('project_id', project.id).order('created_at', { ascending: false }).order('id').range(a, b)).catch(() => []).then((data) => ({ data })),
    ]);
    setMsgs((m as Message[]) || []);
    setLeads((l as Lead[]) || []);
    setLoading(false);
  }, [project, supabase, user.id]);
  useEffect(() => { load(); }, [load]);
  const log = useLeadLog(() => { load(); refreshCounts(); });

  // replies that were filed under the wrong project (before 1.3.1, or before their lead existed)
  const [sorting, setSorting] = useState(false);
  const resort = useCallback(async (quiet: boolean) => {
    setSorting(true);
    try {
      const res = await fetch('/api/inbox/reroute', { method: 'POST' });
      const d = await res.json(); if (!res.ok) throw new Error(d.error);
      try { sessionStorage.setItem(SS_RESORT, '1'); } catch { /* ignore */ }
      if (d.moved || d.linked || d.answers) {
        toast.success(`Replies sorted: ${d.moved} moved to their own project${d.linked ? ` · ${d.linked} linked to their lead` : ''}${d.answers ? ` · ${d.answers} of your answers followed` : ''}`);
        load(); refreshCounts();
      } else if (!quiet) toast.success('Every reply is already in the right project');
    } catch (e) { if (!quiet) toast.error(e instanceof Error ? e.message : 'Could not sort replies'); }
    finally { setSorting(false); }
  }, [load, refreshCounts]);
  const autoSorted = useRef(false);
  useEffect(() => {
    if (autoSorted.current) return;
    autoSorted.current = true;
    let done = false;
    try { done = sessionStorage.getItem(SS_RESORT) === '1'; } catch { /* ignore */ }
    if (!done) resort(true);
  }, [resort]);

  const leadById = useMemo(() => { const map: Record<string, Lead> = {}; leads.forEach((l) => (map[l.id] = l)); return map; }, [leads]);
  // account filter: only mail sent from / received at the chosen address
  const scopedMsgs = useMemo(() => (sender === ALL_SENDERS ? msgs : msgs.filter((m) => messageMatchesSender(m, sender))), [msgs, sender]);
  const seenAddrs = useMemo(() => [...new Set(msgs.map(ownAddressOf).filter(Boolean))], [msgs]);
  const threads = useMemo(() => buildThreads(scopedMsgs, leadById), [scopedMsgs, leadById]);
  const threadByKey = useMemo(() => { const m: Record<string, Thread> = {}; threads.forEach((t) => (m[t.key] = t)); return m; }, [threads]);
  const threadForLead = (leadId: string | null | undefined) => (leadId ? threadByKey[`lead:${leadId}`] || null : null);
  const bounds = useMemo(() => rangeBounds(range), [range]);

  // ── buckets (all respect the date range) ──
  const repliedThreads = useMemo(() => threads.filter((t) => t.inboundCount > 0 && inRange(t.last.sent_at || t.last.created_at, bounds)), [threads, bounds]);
  // a conversation moved into a folder leaves the Inbox (and "Waiting") until they write again
  const inboxThreads = useMemo(() => repliedThreads.filter((t) => !fx.folderOf(t)), [repliedThreads, fx.folderOf]);
  const folderThreads = useMemo(() => {
    const m: Record<string, Thread[]> = {};
    repliedThreads.forEach((t) => { const f = fx.folderOf(t); if (f) (m[f] ||= []).push(t); });
    return m;
  }, [repliedThreads, fx.folderOf]);
  const folderCounts = useMemo(() => Object.fromEntries(Object.entries(folderThreads).map(([k, v]) => [k, v.length])), [folderThreads]);
  // starred ones from the Inbox and every folder, newest first (same order as the Inbox)
  const starredThreads = useMemo(() => repliedThreads.filter((t) => sx.isStarred(t.key)), [repliedThreads, sx.isStarred]);
  const waitingThreads = useMemo(() => inboxThreads.filter((t) => t.theirTurn && !(t.lead && (t.lead.stage === 'meeting' || t.lead.stage === 'closed'))), [inboxThreads]);
  const byStep = useMemo(() => {
    const leadInRange = (l: Lead) => range.key === 'all' || inRange(l.last_contacted_at || l.updated_at || l.created_at, bounds);
    const withSender = (l: Lead) => sender === ALL_SENDERS || !!threadByKey[`lead:${l.id}`];
    // latest activity first: their newest reply / our newest email, then the last contact, then when added
    const now = Date.now();
    const at = (v: string | null | undefined) => (v ? new Date(v).getTime() || 0 : 0);
    const activity = (l: Lead) => {
      const t = threadByKey[`lead:${l.id}`];
      return Math.max(t ? Math.min(stamp(t.last), now) : 0, at(l.last_contacted_at), at(l.created_at));
    };
    const out = {} as Record<PipelineKey, Lead[]>;
    for (const p of PIPELINE) out[p.key] = leads.filter((l) => (p.stages as string[]).includes(l.stage) && leadInRange(l) && withSender(l)).sort((a, b) => activity(b) - activity(a));
    return out;
  }, [leads, bounds, range, sender, threadByKey]);

  const counts: Record<StageKey, number> = {
    lead: byStep.lead.length, contacted: byStep.contacted.length, followup: byStep.followup.length, meeting: byStep.meeting.length,
    deal: byStep.deal.length, won: byStep.won.length, disqualified: byStep.disqualified.length,
    inbox: inboxThreads.length, waiting: waitingThreads.length,
  };

  async function moveLead(leadId: string | null | undefined, toStage: Stage) {
    if (!leadId) return toast.error('This conversation is not linked to a lead yet.');
    const label = stepOf(toStage).label;
    const patch: Record<string, unknown> = { stage: toStage, updated_at: new Date().toISOString() };
    if (toStage === 'followup1') patch.next_action_at = new Date().toISOString();
    if (['meeting', 'positive', 'closed', 'lost'].includes(toStage)) patch.next_action_at = null;
    const { error } = await supabase.from('leads').update(patch).eq('id', leadId);
    if (error) return toast.error(error.message);
    toast.success(`Moved to ${label}`);
    load(); refreshCounts();
  }

  if (!project) return <Thinking label="Loading…" />;

  /** Three-dot menu: the move actions use exactly the names on the stage cards. */
  /** someone else at the organisation answered → make that address the primary contact (old one kept) */
  async function makePrimary(lead: Lead, email: string) {
    try {
      await setPrimaryContact(supabase, lead, { email, name: nameFromEmail(email) || undefined }, by);
      toast.success(`${email} is now the primary contact of ${lead.company_name} · ${lead.email || 'the old address'} is kept`);
      load(); refreshCounts();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not update the contact'); }
  }

  const menuFor = (leadId: string | null | undefined, threadK?: string | null) => {
    const lead = leadId ? leadById[leadId] : null;
    const current = lead ? stepOf(lead.stage).key : null;
    const replier = threadK ? otherReplier(lead, threadByKey[threadK]?.lastInbound?.from_email) : null;
    return [
      ...(threadK ? [{ label: 'Open conversation', icon: <MessagesSquare size={14} />, run: () => setThreadKey(threadK) }] : []),
      ...(lead && replier ? [{ label: `Make ${replier} primary contact`, icon: <UserCheck size={14} />, run: () => makePrimary(lead, replier) }] : []),
      ...(lead?.email ? [{ label: 'Write email', icon: <PenLine size={14} />, run: () => setComposeLead(lead) }] : []),
      ...(lead ? log.items(lead) : []),
      ...PIPELINE.filter((p) => p.key !== 'lead' && p.key !== current).map((p) => ({
        label: `Mark as ${p.label.toLowerCase()}`, icon: STEP_ICON[p.key], run: () => moveLead(leadId, p.target),
      })),
      leadId
        ? { label: 'Delete lead', icon: <Trash2 size={14} />, danger: true, run: () => setConfirmDelete({ leadId }) }
        : { label: 'Delete conversation', icon: <Trash2 size={14} />, danger: true, run: () => threadK && setConfirmDelete({ threadKey: threadK }) },
    ];
  };
  /** ⋮ → Move to … (folders), shown on conversation rows */
  const folderItems = (t: Thread): MenuItem[] => {
    const cur = fx.folderOf(t);
    return [
      ...fx.folders.filter((f) => f.id !== cur).map((f) => ({ label: `Move to “${f.name}”`, icon: <FolderInput size={14} />, run: () => fx.move([t.key], f.id) })),
      ...(cur ? [{ label: 'Move back to Inbox', icon: <InboxIcon size={14} />, run: () => fx.move([t.key], null) }] : []),
      { label: 'Move to a new folder…', icon: <FolderPlus size={14} />, run: () => { fx.create([t.key]); } },
    ];
  };
  /** ⋮ → Star / Remove star, then the folder moves */
  const rowItems = (t: Thread): MenuItem[] => [
    sx.isStarred(t.key)
      ? { label: 'Remove star', icon: <Star size={14} />, run: () => sx.star([t.key], false) }
      : { label: 'Star — mark as important', icon: <Star size={14} />, run: () => sx.star([t.key], true) },
    ...folderItems(t),
  ];
  const openConversationOrLead = (l: Lead) => { const t = threadForLead(l.id); if (t) setThreadKey(t.key); else setDrawerLead(l); };

  async function doDelete() {
    if (!confirmDelete) return;
    setDeleting(true);
    let error: { message: string } | null = null;
    if (confirmDelete.leadId) {
      ({ error } = await supabase.from('leads').delete().eq('id', confirmDelete.leadId));
    } else if (confirmDelete.threadKey) {
      const ids = (threadByKey[confirmDelete.threadKey]?.raw || []).map((m) => m.id);
      if (ids.length) ({ error } = await supabase.from('messages').delete().in('id', ids));
    }
    setDeleting(false);
    if (error) return toast.error(error.message);
    toast.success(confirmDelete.leadId ? 'Lead deleted' : 'Conversation deleted');
    setConfirmDelete(null); setThreadKey(null); setDrawerLead(null);
    load(); refreshCounts();
  }
  const refresh = () => { load(); refreshCounts(); };
  const current = isPipelineKey(stage) ? PIPELINE.find((p) => p.key === stage)! : EXTRA.find((s) => s.key === stage)!;

  // export = exactly what the current stage shows (date range + search), all pages
  const qq = q.toLowerCase();
  const matchLead = (l: Lead) => !qq || `${l.company_name} ${l.contact_name} ${l.email} ${l.phone || ''}`.toLowerCase().includes(qq);
  const matchThread = (t: Thread) => !qq || `${t.lead?.company_name || ''} ${t.counterpart} ${t.last.subject} ${t.last.body}`.toLowerCase().includes(qq);
  const exportLeadList = isPipelineKey(stage) ? byStep[stage].filter(matchLead) : [];
  const shownThreads = starView ? starredThreads : folder ? folderThreads[folder] || [] : stage === 'inbox' ? inboxThreads : stage === 'waiting' ? waitingThreads : [];
  const exportThreadList = shownThreads.filter(matchThread);
  const doExport = () => {
    const what = `inbox-${stage}`;
    if (isPipelineKey(stage)) exportLeads(exportLeadList, what, project.name, rangeLabel(range));
    else exportThreads(exportThreadList, what, project.name, rangeLabel(range));
  };

  // little "alive" facts for the conversation tiles
  const dayAgo = Date.now() - 86400000;
  const repliedToday = inboxThreads.filter((t) => t.lastInbound && new Date(t.lastInbound.sent_at || t.lastInbound.created_at).getTime() >= dayAgo).length;
  const oldestWaiting = waitingThreads.reduce((m, t) => Math.min(m, new Date(t.last.sent_at || t.last.created_at).getTime()), Infinity);
  const inboxSub = <><b className="text-ink">{repliedToday}</b> new {repliedToday === 1 ? 'reply' : 'replies'} in the last 24h · <b className="text-ink">{waitingThreads.length}</b> your turn</>;
  const waitingSub = waitingThreads.length
    ? <span className="inline-flex items-center gap-1.5"><span className="live-dot" /> Longest waiting <b className="text-ink">{relTime(new Date(oldestWaiting).toISOString())}</b> — answer first</span>
    : <>Everyone has an answer 🎉</>;
  const contactedTotal = counts.contacted + counts.followup + counts.meeting + counts.deal + counts.won + counts.disqualified;

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="eyebrow">Sales pipeline</div>
            <h2 className="text-[16px] font-extrabold tracking-tight text-ink">Move leads from left to right <span className="text-faint">→</span></h2>
          </div>
          <span className="text-[12.5px] text-dim"><b className="text-ink">{leads.length}</b> leads · click a stage to work it</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
          {PIPELINE.map((p, i) => (
            <PipelineTile key={p.key} index={i} n={p.n} label={p.label} hint={p.hint} emoji={p.emoji} color={p.color} count={counts[p.key]}
              active={stage === p.key} onClick={() => pickStage(p.key)} />
          ))}
        </div>
        <StageBar className="px-1" segments={PIPELINE.map((p) => ({ key: p.key, label: p.label, count: counts[p.key], color: p.color }))} />
      </section>

      <section className="space-y-3">
        <div className="eyebrow">Conversations</div>
        <div className="grid gap-3 md:grid-cols-3">
          {EXTRA.map((s, i) => {
            const Ico = s.icon;
            return <PipelineTile key={s.key} index={7 + i} size="lg" n={s.n} label={s.label} hint={s.hint} icon={<Ico size={22} />} color={s.color} count={counts[s.key]}
              active={stage === s.key} onClick={() => pickStage(s.key)} sub={s.key === 'inbox' ? inboxSub : waitingSub} />;
          })}
          <HealthCard index={9} contacted={contactedTotal} replied={repliedThreads.length} meetings={counts.meeting + counts.won} won={counts.won} />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        {starView ? (
          <>
            <h2 className="inline-flex items-center gap-1.5 text-[15px] font-extrabold text-ink"><Star size={15} fill="currentColor" style={{ color: 'var(--star)' }} /> Starred</h2>
            <span className="text-[12px] text-faint">· the important ones, from the Inbox and every folder · they stay here until you remove the star</span>
          </>
        ) : folder ? (
          <>
            <h2 className="inline-flex items-center gap-1.5 text-[15px] font-extrabold text-ink"><Folder size={15} className="text-accent" /> {fx.nameOf(folder)}</h2>
            <span className="text-[12px] text-faint">· folder · conversations come back to the Inbox when they write again</span>
          </>
        ) : (
          <>
            <h2 className="text-[15px] font-extrabold text-ink">{current.n}. {current.label}</h2>
            <span className="text-[12px] text-faint">· {current.hint}</span>
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <SenderFilter value={sender} onChange={setSender} seen={seenAddrs} />
          <DateRangeSelect value={range} onChange={setRange} />
          <ExportButton count={exportLeadList.length + exportThreadList.length} noun={isPipelineKey(stage) ? 'leads' : 'conversations'} onClick={doExport} />
          <div className="flex items-center gap-2 rounded-[11px] border border-line bg-surface px-3 py-2">
            <Search size={14} className="text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="w-40 bg-transparent text-[13px] outline-none text-ink" />
          </div>
          <button onClick={() => resort(false)} disabled={sorting} className="btn btn-ghost" title="Move replies that landed in another project's Inbox to the project of the lead they answer">
            {sorting ? <Loader2 size={15} className="animate-spin" /> : <FolderSync size={15} />} Sort replies
          </button>
          <button onClick={() => setLogOpen(true)} className="btn btn-ghost"><Plus size={15} /> Log a reply</button>
        </div>
      </div>

      {loading ? <Thinking label="Loading pipeline…" /> : (
        <>
          {(stage === 'inbox' || stage === 'waiting') && (
            <div className="space-y-3">
              <FolderBar api={fx} active={starView ? '__starred' : folder} inboxCount={stage === 'waiting' && !folder ? waitingThreads.length : inboxThreads.length} counts={folderCounts}
                onPick={(f) => { setFolder(f); setStarView(false); setQ(''); }}
                starred={{ count: starredThreads.length, active: starView, onPick: () => { setStarView(true); setFolder(null); setQ(''); }, onDrop: (keys) => sx.star(keys, true) }} />
              <ThreadList threads={shownThreads} q={q} menuFor={menuFor} onOpen={(t) => setThreadKey(t.key)} folders={fx} stars={sx} extraItems={rowItems} currentFolder={starView ? null : folder}
                empty={starView ? 'No starred conversations. Click the ☆ next to a conversation to star it — the whole row lights up so it is easy to find.' : folder ?`Nothing in “${fx.nameOf(folder)}”. Drag a conversation onto the folder above, or use ⋮ → Move to.` : stage === 'waiting' ? 'Nothing waiting — every reply has been answered.' : 'No replies yet. When a lead writes back, the whole conversation shows up here.'} />
            </div>
          )}
          {stage === 'followup' && <FollowupList leads={byStep.followup} q={q} onOpen={openConversationOrLead} onWrite={setComposeLead} onChange={refresh} menuFor={(id) => menuFor(id, threadForLead(id)?.key)} />}
          {isPipelineKey(stage) && stage !== 'followup' && (
            <LeadList key={stage} pagerKey={`inbox-${stage}`} leads={byStep[stage]} q={q} empty={EMPTY[stage]} onOpen={openConversationOrLead} onOpenLead={setDrawerLead}
              onWrite={setComposeLead} onChange={refresh} log={log} threadFor={threadForLead} menuFor={(id) => menuFor(id, threadForLead(id)?.key)} />
          )}
        </>
      )}

      <ThreadDrawer thread={threadKey ? threadByKey[threadKey] || null : null} onClose={() => setThreadKey(null)} onChange={refresh}
        onMove={(id, s) => moveLead(id, s)} onOpenLead={(l) => { setThreadKey(null); setDrawerLead(l); }}
        onDelete={(id) => setConfirmDelete({ leadId: id })} onDeleteThread={(key) => setConfirmDelete({ threadKey: key })}
        starred={threadKey ? sx.isStarred(threadKey) : false} onStar={threadKey ? () => sx.toggle(threadKey) : undefined} />
      <ConfirmDialog open={!!confirmDelete} busy={deleting} onCancel={() => setConfirmDelete(null)} onConfirm={doDelete}
        title={confirmDelete?.leadId ? 'Delete this lead?' : 'Delete this conversation?'}
        body={confirmDelete?.leadId
          ? <>This permanently removes <b className="text-ink">{leadById[confirmDelete.leadId]?.company_name || 'the lead'}</b> together with every email, reply and task linked to it. This cannot be undone.</>
          : <>This removes every message with <b className="text-ink">{confirmDelete?.threadKey ? threadByKey[confirmDelete.threadKey]?.counterpart : ''}</b> from Klientic. Emails already delivered stay in their inbox.</>} />
      <LeadDrawer lead={drawerLead} onClose={() => setDrawerLead(null)} onChange={refresh} />
      <ComposeModal open={!!composeLead} lead={composeLead} onClose={() => setComposeLead(null)} onSent={refresh} />
      {logOpen && <LogReplyModal projectId={project.id} leads={leads} onClose={() => setLogOpen(false)} onDone={() => { pickStage('waiting'); refresh(); }} />}
      {log.modals}
    </div>
  );
}

/* ── pipeline health: reply → meeting → win conversion ───────────────────────── */
function HealthCard({ contacted, replied, meetings, won, index }: { contacted: number; replied: number; meetings: number; won: number; index: number }) {
  const [on, setOn] = useState(false);
  useEffect(() => { const t = setTimeout(() => setOn(true), 80); return () => clearTimeout(t); }, []);
  const rows = [
    { label: 'Reply rate', value: replied, of: contacted, hint: `${replied} of ${contacted} contacted leads replied`, color: '#A435E8', icon: <ArrowDownLeft size={13} /> },
    { label: 'Meeting rate', value: meetings, of: replied, hint: `${meetings} of ${replied} conversations became a meeting`, color: '#DB2777', icon: <CalendarCheck size={13} /> },
    { label: 'Win rate', value: won, of: meetings, hint: `${won} of ${meetings} meetings won`, color: '#16A34A', icon: <Trophy size={13} /> },
  ];
  return (
    <div className="card reveal !p-5" style={{ animationDelay: `${index * 55}ms` }}>
      <div className="flex items-center gap-2.5">
        <span className="grid h-9 w-9 place-items-center rounded-xl" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}><TrendingUp size={16} /></span>
        <div><div className="text-[12.5px] font-extrabold text-ink">Pipeline health</div><div className="text-[11px] text-faint">For the selected period</div></div>
      </div>
      <div className="mt-4 space-y-3.5">
        {rows.map((r) => {
          const pct = r.of ? Math.min(100, Math.round((r.value / r.of) * 100)) : 0;
          return (
            <div key={r.label} title={r.hint}>
              <div className="flex items-center justify-between text-[12px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-dim"><span style={{ color: r.color }}>{r.icon}</span>{r.label}</span>
                <span className="text-[11px] text-faint">{r.value}/{r.of} · <b className="text-[12px] text-ink">{pct}%</b></span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
                <div className="h-full rounded-full transition-[width] duration-700 ease-out" style={{ width: on ? `${pct}%` : '0%', background: r.color }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

type MenuFor = (leadId: string | null | undefined, threadKey?: string | null) => { label: string; icon?: React.ReactNode; run: () => void; danger?: boolean }[];

/* ── Inbox / Waiting: conversations ──────────────────────────────────────────── */
function ThreadList({ threads, q, empty, menuFor, onOpen, folders, stars, extraItems, currentFolder }: {
  threads: Thread[]; q: string; empty: string; menuFor: MenuFor; onOpen: (t: Thread) => void;
  folders?: InboxFoldersApi; stars?: InboxStarsApi; extraItems?: (t: Thread) => MenuItem[]; currentFolder?: string | null;
}) {
  const filtered = useMemo(() => threads.filter((t) => !q || `${t.lead?.company_name || ''} ${t.counterpart} ${t.last.subject} ${t.last.body}`.toLowerCase().includes(q.toLowerCase())), [threads, q]);
  const pager = usePager(filtered, 'inbox-threads', 25);
  useEffect(() => { pager.reset(); }, [q, threads.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // pick several conversations → drag them together or "Move to"
  const [sel, setSel] = useState<Set<string>>(new Set());
  useEffect(() => { setSel(new Set()); }, [threads]);
  const toggle = (k: string) => setSel((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const moveSel = async (to: string | null) => { await folders?.move([...sel], to); setSel(new Set()); };
  if (!filtered.length) return <Card><EmptyState icon={<InboxIcon size={38} />} title={q ? 'No matches' : 'Nothing here'} sub={empty} /></Card>;
  return (
    <Card className="!p-0">
      {folders && sel.size > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-t-[inherit] border-b border-line bg-[var(--accent-soft)] px-4 py-2.5 text-[12.5px]">
          <b className="text-ink">{sel.size} selected</b>
          {stars && (
            <>
              <button onClick={async () => { await stars.star([...sel], true); setSel(new Set()); }} className="btn btn-ghost btn-sm"><Star size={13} fill="currentColor" style={{ color: 'var(--star)' }} /> Star</button>
              {[...sel].some((k) => stars.isStarred(k)) && <button onClick={async () => { await stars.star([...sel], false); setSel(new Set()); }} className="btn btn-ghost btn-sm"><Star size={13} /> Remove star</button>}
            </>
          )}
          <span className="text-dim">— drag them onto a folder, or move to:</span>
          {currentFolder && <button onClick={() => moveSel(null)} className="btn btn-ghost btn-sm"><InboxIcon size={13} /> Inbox</button>}
          {folders.folders.filter((f) => f.id !== currentFolder).map((f) => (
            <button key={f.id} onClick={() => moveSel(f.id)} className="btn btn-ghost btn-sm"><Folder size={13} /> {f.name}</button>
          ))}
          <button onClick={async () => { await folders.create([...sel]); setSel(new Set()); }} className="btn btn-ghost btn-sm"><FolderPlus size={13} /> New folder…</button>
          <button onClick={() => setSel(new Set())} className="ml-auto inline-flex items-center gap-1 text-dim hover:text-ink"><X size={13} /> Clear</button>
        </div>
      )}
      {pager.slice.map((t, i) => {
        const starred = !!stars?.isStarred(t.key);
        return (
        <div key={t.key} style={{ animationDelay: `${Math.min(i, 12) * 35}ms` }}
          draggable={!!folders}
          onDragStart={(e) => {
            const keys = sel.has(t.key) ? [...sel] : [t.key];
            e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(keys));
            e.dataTransfer.setData('text/plain', `${keys.length} conversation${keys.length === 1 ? '' : 's'}`);
            e.dataTransfer.effectAllowed = 'move';
          }}
          className={`reveal flex items-center gap-3 border-t border-line p-4 transition first:border-t-0 ${sel.has(t.key) ? 'bg-[var(--accent-soft)]' : starred ? 'row-star' : 'hover:bg-surface-2'} ${t.theirTurn && !starred ? 'row-turn' : ''} ${folders ? 'cursor-grab active:cursor-grabbing' : ''}`}>
          {(folders || stars) && (
            <div className="-ml-1 flex flex-none items-center gap-0.5">
              {folders && (
                <input type="checkbox" checked={sel.has(t.key)} onChange={() => toggle(t.key)} aria-label="Select conversation"
                  className="h-4 w-4 flex-none cursor-pointer accent-[var(--accent)]" title="Select — then drag or move several at once" />
              )}
              {stars && <StarButton on={starred} onClick={() => stars.toggle(t.key)} />}
            </div>
          )}
          <button onClick={() => onOpen(t)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <span className="relative flex-none">
              <Avatar name={t.lead?.company_name || t.counterpart} size={38} />
              <span className="absolute -bottom-1 -right-1 grid place-items-center rounded-full border-2 border-surface text-white"
                style={{ width: 18, height: 18, background: t.theirTurn ? 'var(--amber)' : 'var(--green)' }} title={t.theirTurn ? 'They wrote last' : 'You wrote last'}>
                {t.theirTurn ? <ArrowDownLeft size={10} /> : <Send size={10} />}
              </span>
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-bold text-ink">{t.lead?.company_name || t.counterpart}</span>
                {t.theirTurn && <span className="inline-flex flex-none items-center gap-1.5 rounded-md px-1.5 py-px text-[10px] font-bold uppercase tracking-wide" style={{ background: 'var(--amber-soft)', color: 'var(--amber)' }}><span className="live-dot" style={{ width: 5, height: 5 }} />Your turn</span>}
                {t.theirTurn && draftOf(t.lastInbound) && <span className="inline-flex flex-none items-center gap-1 rounded-md px-1.5 py-px text-[10px] font-bold uppercase tracking-wide" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }} title="An AI draft is waiting for you to check. It has not been sent."><Sparkles size={10} /> Draft ready</span>}
                {t.lead && <span className={`stagetag s-${t.lead.stage} hidden sm:inline`}>{stageLabel(t.lead.stage)}</span>}
              </div>
              <div className="truncate text-[12px] text-dim">{t.last.direction === 'inbound' ? '' : 'You: '}{t.last.subject ? `${t.last.subject} — ` : ''}{splitQuoted(t.last.body).fresh.replace(/\s+/g, ' ').slice(0, 120)}</div>
            </div>
            <span className="hidden whitespace-nowrap text-[11px] text-faint sm:inline">{t.messages.length} msg · {t.inboundCount} from them</span>
            <span className="whitespace-nowrap text-[11.5px] text-faint">{relTime(t.last.sent_at || t.last.created_at)}</span>
          </button>
          <ThreeDot items={(() => { const base = menuFor(t.leadId, t.key); const extra = extraItems ? extraItems(t) : []; return [...base.slice(0, 1), ...extra, ...base.slice(1)]; })()} />
        </div>
        );
      })}
      <Pagination page={pager.page} pages={pager.pages} pageSize={pager.pageSize} total={pager.total} onPage={pager.setPage} onPageSize={pager.setPageSize} noun="conversations" />
    </Card>
  );
}

/* ── Pipeline steps (Lead, Outreach sent, Meeting booked, Active deal, Won, Disqualified): lead cards ── */
function LeadList({ leads, q, empty, pagerKey, onOpen, onOpenLead, onWrite, onChange, log, threadFor, menuFor }: {
  leads: Lead[]; q: string; empty: string; pagerKey: string; onOpen: (l: Lead) => void; onOpenLead: (l: Lead) => void; onWrite: (l: Lead) => void; onChange: () => void;
  log: ReturnType<typeof useLeadLog>;
  threadFor: (leadId: string) => Thread | null; menuFor: (leadId: string) => { label: string; icon?: React.ReactNode; run: () => void; danger?: boolean }[];
}) {
  const filtered = useMemo(() => leads.filter((l) => !q || `${l.company_name} ${l.contact_name} ${l.email} ${l.phone || ''} ${l.role || ''}`.toLowerCase().includes(q.toLowerCase())), [leads, q]);
  const pager = usePager(filtered, pagerKey, 24);
  useEffect(() => { pager.reset(); }, [q, leads.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!filtered.length) return <Card><EmptyState icon={<Trophy size={38} />} title={q ? 'No matches' : 'Nothing here yet'} sub={empty} /></Card>;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {pager.slice.map((l, i) => {
          const t = threadFor(l.id);
          return (
            <LeadFront key={l.id} lead={l} thread={t} index={i} onOpen={onOpen} onWrite={onWrite} onChange={onChange} log={log}
              menu={[
                ...(t ? [{ label: 'History (all messages)', icon: <MessagesSquare size={14} />, run: () => onOpen(l) }] : []),
                { label: 'Open lead details', icon: <ArrowRight size={14} />, run: () => onOpenLead(l) },
                ...menuFor(l.id).filter((m) => m.label !== 'Open conversation'),
              ]} />
          );
        })}
      </div>
      {pager.pages > 1 && (
        <Card className="!p-0 [&>div]:border-t-0">
          <Pagination page={pager.page} pages={pager.pages} pageSize={pager.pageSize} total={pager.total} onPage={pager.setPage} onPageSize={pager.setPageSize} noun="leads" />
        </Card>
      )}
    </div>
  );
}

/* ── manually log a reply that landed in another mailbox ──────────────────────── */
function LogReplyModal({ projectId, leads, onClose, onDone }: { projectId: string; leads: Lead[]; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [leadId, setLeadId] = useState('');
  const [busy, setBusy] = useState(false);
  const options = leads.filter((l) => l.email);
  async function submit() {
    if (!text.trim()) return toast.error('Paste the reply text');
    setBusy(true);
    try {
      const res = await fetch('/api/inbox/classify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, text, leadId: leadId || undefined }) });
      const data = await res.json(); if (!res.ok) throw new Error(data.error);
      toast.success(`Logged & classified: ${data.category}`); onDone(); onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed'); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Log an incoming reply">
      <p className="mb-3 text-[12.5px] text-dim">If a reply landed in another mailbox, paste it here so it joins the conversation under &ldquo;Waiting for answer&rdquo;.</p>
      <div className="field"><label>From lead (optional)</label>
        <LeadPicker leads={options} value={leadId} onChange={setLeadId} placeholder="Search company, contact or email — e.g. sunlight" /></div>
      <div className="field"><label>Reply text</label><textarea className="input min-h-[160px]" value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the email reply you received…" /></div>
      <div className="flex justify-end gap-2"><button onClick={onClose} className="btn btn-ghost">Cancel</button><button onClick={submit} disabled={busy} className="btn btn-accent">{busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Log &amp; classify</button></div>
    </Modal>
  );
}
