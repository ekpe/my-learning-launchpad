import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, Loader2, Plus, RefreshCw, Star, UserPlus } from 'lucide-react';
import { auth } from '../../firebase';
import { Button } from '../ui/Button';
import { DEFAULT_AGENDA, DEFAULT_EVENT_ID, DEFAULT_SUBTITLE, DEFAULT_TITLE } from '../../config/webinar';
import { formatEventWhen, utcIsoToZonedLocal, zonedLocalToUtcIso } from '../../../api/_lib/webinar-shared';

type Json = Record<string, any>;

interface Registrant {
  id: string;
  type: 'registration' | 'interest';
  firstName: string;
  lastName: string;
  email: string;
  organization: string;
  role: string;
  sector: string;
  country: string;
  marketingOptIn: boolean;
  attended: boolean;
  attribution: Json;
  delivery: Record<string, { status: string; lastEvent?: string; error?: string; scheduledAt?: string }>;
  createdAt: string | null;
}

const field = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/30';
const label = 'mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500';

async function api(resource: string, opts: { method?: 'GET' | 'POST'; body?: Json; query?: Record<string, string> } = {}): Promise<Json> {
  const token = await auth.currentUser?.getIdToken();
  const qs = new URLSearchParams({ resource, ...(opts.query ?? {}) }).toString();
  const res = await fetch(`/api/admin?${qs}`, {
    method: opts.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: Json;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Server error ${res.status}: ${text.slice(0, 160)}`);
  }
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { data });
  return data;
}

type Approval = 'draft' | 'pending' | 'approved' | 'declined';
interface EventRow {
  id: string;
  title: string;
  startsAt: string | null;
  timezone: string;
  registrationStatus: string;
  webinarStatus: string;
  approval: Approval;
  reviewNote: string;
  ownerId: string | null;
  ownerName: string;
  hostName: string;
}

const APPROVAL_LABEL: Record<Approval, string> = {
  draft: 'Draft (private)',
  pending: 'Waiting for approval',
  approved: 'Live',
  declined: 'Changes needed',
};
const APPROVAL_STYLE: Record<Approval, string> = {
  draft: 'bg-slate-100 text-slate-800',
  pending: 'bg-amber-100 text-amber-900',
  approved: 'bg-green-100 text-green-800',
  declined: 'bg-red-100 text-red-900',
};

const blankForm = (isAdmin: boolean) => ({
  title: isAdmin ? DEFAULT_TITLE : '',
  subtitle: isAdmin ? DEFAULT_SUBTITLE : '',
  localStart: '',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  durationMinutes: 60,
  registrationStatus: 'waitlist',
  webinarStatus: 'scheduled',
  replayAvailable: false,
  capacity: '',
  agendaText: isAdmin ? DEFAULT_AGENDA.map((a) => `${a.time} | ${a.title}`).join('\n') : '',
  hostName: '',
  hostTitle: '',
  hostBio: '',
  hostPhoto: '',
  about: '',
  outcomesText: '',
  meetUrl: '',
  replayUrl: '',
  worksheetUrl: '',
  calendarEventId: '',
});

const slug = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

/** Runs a cursor-paged admin operation until the server reports it is done. */
async function runBatches(resource: string, body: Json, onProgress: (totals: Json) => void): Promise<Json> {
  const totals: Json = {};
  let cursor: string | null = null;
  do {
    const out: Json = await api(resource, { method: 'POST', body: { ...body, cursor } });
    for (const [k, v] of Object.entries(out)) if (typeof v === 'number') totals[k] = (totals[k] ?? 0) + v;
    cursor = out.nextCursor ?? null;
    onProgress({ ...totals });
  } while (cursor);
  return totals;
}

const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection from attendee-supplied text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export const WebinarAdmin = ({ role = 'ADMIN' }: { role?: 'ADMIN' | 'INSTRUCTOR' }) => {
  const isAdmin = role === 'ADMIN';
  const [eventId, setEventId] = useState(isAdmin ? DEFAULT_EVENT_ID : '');
  // A webinar the person has started but not saved yet: its id is theirs to choose, and loading must not wipe the form.
  const [isNewLocal, setIsNewLocal] = useState(false);
  const [idSuffix, setIdSuffix] = useState('');
  const [idIsAuto, setIdIsAuto] = useState(false);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [featuredId, setFeaturedId] = useState<string | null>(null);
  const [approval, setApproval] = useState<Approval>('approved');
  const [reviewNote, setReviewNote] = useState('');
  const [declineNote, setDeclineNote] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [exists, setExists] = useState(true);
  const [registrants, setRegistrants] = useState<Registrant[]>([]);

  const [f, setF] = useState(() => blankForm(isAdmin));
  const [dirty, setDirty] = useState(false);
  const update = (patch: Partial<typeof f>) => {
    setF((p) => ({ ...p, ...patch }));
    setDirty(true);
    if (isNewLocal && idIsAuto && typeof patch.title === 'string') setEventId(`${slug(patch.title) || 'webinar'}-${idSuffix}`);
  };

  const [template, setTemplate] = useState('followup-thanks');

  // "Write your own message"
  const [cSubject, setCSubject] = useState('');
  const [cMessage, setCMessage] = useState('');
  const [cDetails, setCDetails] = useState(false);
  const [cBtnLabel, setCBtnLabel] = useState('');
  const [cBtnUrl, setCBtnUrl] = useState('');
  const [cAudience, setCAudience] = useState<'registrants' | 'registrants+waitlist' | 'promotional'>('registrants');
  const [cTestTo, setCTestTo] = useState(auth.currentUser?.email ?? '');
  const [recap, setRecap] = useState('');
  const [attendedText, setAttendedText] = useState('');
  const [progress, setProgress] = useState<string>('');

  const loadList = useCallback(async () => {
    try {
      const data = await api('webinar-list');
      setEvents(data.events ?? []);
      setFeaturedId(data.featuredEventId ?? null);
    } catch (e: any) {
      setNotice({ type: 'error', text: e.message });
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const load = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    setNotice(null);
    setProblems([]);
    try {
      const data = await api('webinar-get', { query: { eventId } });
      setExists(!!data.exists);
      setRegistrants(data.registrations ?? []);
      if (!data.exists) {
        setF(blankForm(isAdmin));
        setApproval(isAdmin ? 'approved' : 'draft');
        setReviewNote('');
      }
      if (data.exists) {
        const p = data.public ?? {};
        const q = data.private ?? {};
        setApproval((p.approval as Approval) ?? 'approved');
        setReviewNote(p.reviewNote ?? '');
        setF({
          hostName: p.hostName ?? '',
          hostTitle: p.hostTitle ?? '',
          hostBio: p.hostBio ?? '',
          hostPhoto: p.hostPhoto ?? '',
          about: p.about ?? '',
          outcomesText: Array.isArray(p.outcomes) ? p.outcomes.join('\n') : '',
          title: p.title ?? DEFAULT_TITLE,
          subtitle: p.subtitle ?? DEFAULT_SUBTITLE,
          localStart: p.startsAt ? utcIsoToZonedLocal(p.startsAt, p.timezone || 'UTC') : '',
          timezone: p.timezone || 'UTC',
          durationMinutes: p.durationMinutes ?? 60,
          registrationStatus: p.registrationStatus ?? 'waitlist',
          webinarStatus: p.webinarStatus ?? 'scheduled',
          replayAvailable: p.replayAvailable === true,
          capacity: p.capacity ? String(p.capacity) : '',
          agendaText: (p.agenda?.length ? p.agenda : DEFAULT_AGENDA).map((a: any) => `${a.time} | ${a.title}`).join('\n'),
          meetUrl: q.meetUrl ?? '',
          replayUrl: q.replayUrl ?? '',
          worksheetUrl: q.worksheetUrl ?? '',
          calendarEventId: q.calendarEventId ?? '',
        });
        setDirty(false);
      }
    } catch (e: any) {
      setNotice({ type: 'error', text: e.message });
    } finally {
      setLoading(false);
    }
  }, [eventId, isAdmin]);

  useEffect(() => {
    if (eventId && !isNewLocal) load();
  }, [load, eventId, isNewLocal]);

  const startNew = () => {
    const suffix = Math.random().toString(36).slice(2, 6);
    setIdSuffix(suffix);
    setIdIsAuto(true);
    setIsNewLocal(true);
    setEventId(`webinar-${suffix}`);
    setExists(false);
    setRegistrants([]);
    setApproval(isAdmin ? 'approved' : 'draft');
    setReviewNote('');
    setProblems([]);
    setNotice(null);
    setF(blankForm(isAdmin));
    setDirty(false);
  };

  const openEvent = (id: string) => {
    setIsNewLocal(false);
    setEventId(id);
  };

  const startsAtUtc = useMemo(() => {
    if (!f.localStart) return null;
    try {
      return zonedLocalToUtcIso(f.localStart, f.timezone);
    } catch {
      return null;
    }
  }, [f.localStart, f.timezone]);

  const run = async (name: string, fn: () => Promise<string>) => {
    setBusy(name);
    setNotice(null);
    setProgress('');
    try {
      setNotice({ type: 'success', text: await fn() });
    } catch (e: any) {
      setNotice({ type: 'error', text: e.message });
    } finally {
      setBusy(null);
      setProgress('');
    }
  };

  const save = () =>
    run('save', async () => {
      const agenda = f.agendaText
        .split('\n')
        .map((l) => l.split('|').map((s) => s.trim()))
        .filter((p) => p.length >= 2 && p[0] && p[1])
        .map((p) => ({ time: p[0], title: p.slice(1).join(' | ') }));
      await api('webinar-save', {
        method: 'POST',
        body: {
          eventId,
          public: {
            title: f.title,
            subtitle: f.subtitle,
            startsAt: startsAtUtc,
            timezone: f.timezone,
            durationMinutes: Number(f.durationMinutes),
            registrationStatus: f.registrationStatus,
            webinarStatus: f.webinarStatus,
            replayAvailable: f.replayAvailable,
            capacity: f.capacity ? Number(f.capacity) : null,
            agenda,
            hostName: f.hostName,
            hostTitle: f.hostTitle,
            hostBio: f.hostBio,
            hostPhoto: f.hostPhoto,
            about: f.about,
            outcomes: f.outcomesText.split('\n').map((x) => x.trim()).filter(Boolean),
          },
          private: { meetUrl: f.meetUrl, replayUrl: f.replayUrl, worksheetUrl: f.worksheetUrl, calendarEventId: f.calendarEventId },
        },
      });
      setIsNewLocal(false);
      await load();
      await loadList();
      return isAdmin
        ? 'Saved. The public page reflects these settings immediately. Reminders already scheduled are unchanged until you reschedule them.'
        : 'Saved. Your webinar is still private. When it is ready, press "Send for approval".';
    });

  const submit = () =>
    run('submit', async () => {
      if (dirty && !window.confirm('You have unsaved changes. Sending uses the SAVED details. Continue anyway?')) return 'Cancelled.';
      try {
        await api('webinar-submit', { method: 'POST', body: { eventId } });
      } catch (e: any) {
        if (Array.isArray(e.data?.problems)) setProblems(e.data.problems);
        throw e;
      }
      await load();
      await loadList();
      return 'Sent for approval. The academy will review it; you will get an email when it is approved or if changes are needed.';
    });

  const review = (decision: 'approve' | 'decline') =>
    run('review', async () => {
      if (decision === 'decline' && !declineNote.trim()) throw new Error('Write a short note telling the instructor what to change.');
      await api('webinar-review', { method: 'POST', body: { eventId, decision, note: declineNote } });
      setDeclineNote('');
      await load();
      await loadList();
      return decision === 'approve' ? 'Approved. The webinar page is live and the instructor has been emailed.' : 'Declined with your note. The instructor has been emailed.';
    });

  const feature = (id: string | null) =>
    run('feature', async () => {
      await api('webinar-featured-save', { method: 'POST', body: { eventId: id } });
      await loadList();
      return id ? 'This webinar is now the one the site features (the /webinar page and the announcement bar).' : 'Restored the default featured webinar.';
    });

  const progressText = (t: Json) =>
    setProgress(Object.entries(t).map(([k, v]) => `${k}: ${v}`).join(' · '));

  const reschedule = () =>
    run('reschedule', async () => {
      if (dirty && !window.confirm('You have unsaved changes. Rescheduling uses the SAVED event details. Continue anyway?')) return 'Cancelled.';
      const t = await runBatches('webinar-reschedule', { eventId }, progressText);
      await load();
      return `Reminders rescheduled for ${t.processed ?? 0} registrant(s)${t.failed ? `, ${t.failed} failed (see the table)` : ''}.`;
    });

  const refreshDelivery = () =>
    run('delivery', async () => {
      const t = await runBatches('webinar-refresh-delivery', { eventId }, progressText);
      await load();
      return `Checked delivery status for ${t.checked ?? 0} registrant(s).`;
    });

  const customBody = () => ({
    eventId,
    subject: cSubject,
    message: cMessage,
    includeDetails: cDetails,
    buttonLabel: cBtnLabel,
    buttonUrl: cBtnUrl,
    audience: cAudience,
  });

  const customPreview = () =>
    run('preview', async () => {
      const out = await api('webinar-custom', { method: 'POST', body: { ...customBody(), dryRun: true } });
      return `Dry run: ${out.recipients} recipient(s), ${out.alreadySent} already received this exact message, ${out.toSend} would be sent${out.promotional ? ' (promotional: opted-in registrants only)' : ''}. Nothing was sent.`;
    });

  const customTest = () =>
    run('test', async () => {
      await api('webinar-custom', { method: 'POST', body: { ...customBody(), test: true, testTo: cTestTo } });
      return `A test copy was sent to ${cTestTo.trim().toLowerCase()}. Check the layout and links, then send to everyone.`;
    });

  const customSend = () =>
    run('send', async () => {
      const preview = await api('webinar-custom', { method: 'POST', body: { ...customBody(), dryRun: true } });
      if (!preview.toSend) return 'No eligible recipients to send to (everyone has already received this exact message, or nobody matches the audience).';
      if (!window.confirm(`Send "${cSubject}" to ${preview.toSend} recipient(s) now? This sends real emails and cannot be undone.`)) return 'Cancelled. Nothing was sent.';
      const t = await runBatches('webinar-custom', { ...customBody(), dryRun: false, confirm: true }, progressText);
      await load();
      return `Sent ${t.sent ?? 0}, failed ${t.failed ?? 0}, skipped ${t.skipped ?? 0}.`;
    });

  const broadcastPreview = () =>
    template === 'custom' ? customPreview() : run('preview', async () => {
      const out = await api('webinar-broadcast', { method: 'POST', body: { eventId, template, dryRun: true } });
      return `Dry run: ${out.recipients} eligible recipient(s), ${out.alreadySent} already sent, ${out.toSend} would be sent${out.promotional ? ' (promotional: opted-in registrants only)' : ''}. Nothing was sent.`;
    });

  const broadcastSend = () =>
    template === 'custom' ? customSend() : run('send', async () => {
      const preview = await api('webinar-broadcast', { method: 'POST', body: { eventId, template, dryRun: true } });
      if (!preview.toSend) return 'No eligible recipients to send to.';
      if (!window.confirm(`Send "${template}" to ${preview.toSend} recipient(s) now? This sends real emails and cannot be undone.`)) return 'Cancelled. Nothing was sent.';
      const t = await runBatches(
        'webinar-broadcast',
        { eventId, template, dryRun: false, confirm: true, recap: recap.split('\n').map((s) => s.trim()).filter(Boolean) },
        progressText
      );
      await load();
      return `Sent ${t.sent ?? 0}, failed ${t.failed ?? 0}, skipped ${t.skipped ?? 0}.`;
    });

  const markAttended = () =>
    run('attended', async () => {
      const emails = attendedText.split(/[\s,;]+/).filter((e) => e.includes('@'));
      const out = await api('webinar-mark-attended', { method: 'POST', body: { eventId, emails } });
      await load();
      return `Marked ${out.matched} attended; ${out.unmatchedCount} email(s) didn't match a registrant${out.unmatchedCount ? `: ${(out.unmatched as string[]).slice(0, 5).join(', ')}${out.unmatchedCount > 5 ? '…' : ''}` : ''}.`;
    });

  const exportCsv = () => {
    const head = ['Type', 'First name', 'Last name', 'Email', 'Organization', 'Role', 'Sector', 'Country', 'Marketing opt-in', 'Attended', 'Registered at (UTC)', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'Confirmation', 'Confirmation last event', '24h reminder', '1h reminder'];
    const rows = registrants.map((r) => [
      r.type, r.firstName, r.lastName, r.email, r.organization, r.role, r.sector, r.country,
      r.marketingOptIn ? 'yes' : 'no', r.attended ? 'yes' : 'no', r.createdAt,
      r.attribution.utm_source, r.attribution.utm_medium, r.attribution.utm_campaign, r.attribution.utm_content, r.attribution.utm_term,
      r.delivery.confirmation?.status, r.delivery.confirmation?.lastEvent, r.delivery.reminder24?.status, r.delivery.reminder1?.status,
    ]);
    const csv = [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `webinar-${eventId}-registrants.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const counts = useMemo(
    () => ({
      total: registrants.length,
      reg: registrants.filter((r) => r.type === 'registration').length,
      interest: registrants.filter((r) => r.type === 'interest').length,
      optIn: registrants.filter((r) => r.marketingOptIn).length,
      attended: registrants.filter((r) => r.attended).length,
    }),
    [registrants]
  );

  return (
    <div className="space-y-10 p-8">
      {!isAdmin && (
        <section className="rounded-2xl border border-blue-100 bg-blue-50 p-5 text-sm text-blue-950" aria-label="How webinars work">
          <p className="font-bold">How it works</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Press <strong>New webinar</strong> and fill in the details, your bio and the date.</li>
            <li>Press <strong>Send for approval</strong>. It stays private until the academy approves it.</li>
            <li>Once approved it has its own page. Open registration, then share the link.</li>
            <li>Registrants appear below. Email them updates and reminders, and mark who attended.</li>
          </ol>
        </section>
      )}

      {/* Your webinars */}
      <section className="space-y-3" aria-labelledby="wa-list">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="wa-list" className="text-xl font-bold text-slate-900">{isAdmin ? 'All webinars' : 'Your webinars'}</h3>
          <Button onClick={startNew} className="rounded-xl bg-blue-900"><Plus className="h-4 w-4" /> New webinar</Button>
        </div>
        {isAdmin && events.some((e) => e.approval === 'pending') && (
          <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-950" role="status">
            {events.filter((e) => e.approval === 'pending').length} webinar(s) waiting for your approval.
          </p>
        )}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                {['Webinar', 'When', 'Status', ...(isAdmin ? ['Run by'] : []), ''].map((h) => (
                  <th key={h || 'x'} scope="col" className="px-4 py-3 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {events.length === 0 && (
                <tr><td colSpan={isAdmin ? 5 : 4} className="px-4 py-6 text-center text-slate-500">{isAdmin ? 'No webinars yet.' : 'You have no webinars yet. Press "New webinar" to start one.'}</td></tr>
              )}
              {events.map((e) => (
                <tr key={e.id} className={e.id === eventId && !isNewLocal ? 'bg-blue-50/60' : ''}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {e.title || e.id}
                    {featuredId === e.id && <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-gold-100 px-2 py-0.5 text-xs font-bold text-amber-900"><Star className="h-3 w-3" aria-hidden="true" /> Featured</span>}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{e.startsAt ? formatEventWhen(e.startsAt, e.timezone) : 'Date not set'}</td>
                  <td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${APPROVAL_STYLE[e.approval]}`}>{APPROVAL_LABEL[e.approval]}</span></td>
                  {isAdmin && <td className="px-4 py-3 text-slate-700">{e.ownerName || e.hostName || 'Admin'}</td>}
                  <td className="px-4 py-3 text-right"><Button variant="outline" size="sm" onClick={() => openEvent(e.id)} className="rounded-lg">Open</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {isAdmin && (
          <div className="flex flex-wrap items-end gap-3 pt-1">
            <div className="min-w-[16rem] flex-1">
              <label htmlFor="wa-eventId" className={label}>Open a webinar by ID</label>
              <input id="wa-eventId" className={field} value={eventId} onChange={(e) => { setIsNewLocal(false); setEventId(e.target.value.toLowerCase()); }} />
            </div>
            <Button variant="outline" onClick={load} disabled={loading} className="rounded-xl">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Load
            </Button>
          </div>
        )}
      </section>

      {isAdmin && <InviteInstructor />}

      {!eventId && <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">Open a webinar above, or press <strong>New webinar</strong>.</p>}
      {eventId && <>

      {notice && (
        <div role="status" className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${notice.type === 'success' ? 'border-green-200 bg-green-50 text-green-900' : 'border-red-200 bg-red-50 text-red-900'}`}>
          {notice.type === 'success' ? <CheckCircle2 className="h-5 w-5 shrink-0" /> : <AlertCircle className="h-5 w-5 shrink-0" />}
          <p>{notice.text}</p>
        </div>
      )}
      {busy && progress && <p className="text-sm text-slate-600">Working… {progress}</p>}
      {!exists && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          {isNewLocal
            ? <>This webinar is not saved yet. Fill in the details below and press <strong>Save event</strong>.</>
            : <>This event doesn't exist yet. Fill in the details below and press <strong>Save event</strong> to create it. Until it exists, the public page shows "Registration isn't open yet".</>}
        </p>
      )}

      {/* Approval and the public link */}
      {exists && (
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5" aria-labelledby="wa-approval" data-testid="approval-panel">
          <h3 id="wa-approval" className="text-lg font-bold text-slate-900">
            Status: <span className={`ml-1 rounded-full px-2.5 py-1 text-sm ${APPROVAL_STYLE[approval]}`}>{APPROVAL_LABEL[approval]}</span>
          </h3>
          {approval === 'approved' ? (
            <p className="text-sm text-slate-700">
              Public page: <a className="font-semibold text-blue-900 underline" href={`/webinar/${eventId}`} target="_blank" rel="noreferrer">{window.location.origin}/webinar/{eventId}</a>
            </p>
          ) : (
            <p className="text-sm text-slate-700">{isAdmin ? 'Only you and the instructor can see this webinar.' : 'Only you and the academy admin can see this webinar.'} It has no public page yet.</p>
          )}
          {approval === 'declined' && reviewNote && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-900"><strong>Changes requested:</strong> {reviewNote}</p>}
          {problems.length > 0 && (
            <ul className="list-disc rounded-xl bg-amber-50 p-3 pl-8 text-sm text-amber-950">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          )}

          {!isAdmin && (approval === 'draft' || approval === 'declined') && (
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={submit} disabled={!!busy || dirty} className="rounded-xl bg-green-700 hover:bg-green-800">
                {busy === 'submit' && <Loader2 className="h-4 w-4 animate-spin" />} Send for approval
              </Button>
              {dirty && <span className="text-sm text-slate-600">Save your changes first.</span>}
            </div>
          )}
          {!isAdmin && approval === 'pending' && <p className="text-sm font-semibold text-amber-900">Sent. The academy will review it. Editing it now takes it back to draft.</p>}

          {isAdmin && approval === 'pending' && (
            <div className="space-y-3 rounded-xl bg-amber-50 p-4">
              <p className="text-sm font-semibold text-amber-950">Review this webinar, then approve it or send it back with a note.</p>
              <div>
                <label htmlFor="wa-decline" className={label}>Note to the instructor (required to decline)</label>
                <textarea id="wa-decline" rows={2} maxLength={500} className={field} value={declineNote} onChange={(e) => setDeclineNote(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-3">
                <Button onClick={() => review('approve')} disabled={!!busy} className="rounded-xl bg-green-700 hover:bg-green-800">
                  {busy === 'review' && <Loader2 className="h-4 w-4 animate-spin" />} Approve and publish
                </Button>
                <Button variant="outline" onClick={() => review('decline')} disabled={!!busy} className="rounded-xl">Decline with note</Button>
              </div>
            </div>
          )}

          {isAdmin && approval === 'approved' && (
            <div className="flex flex-wrap items-center gap-3">
              {featuredId === eventId ? (
                <>
                  <span className="inline-flex items-center gap-1 text-sm font-bold text-amber-900"><Star className="h-4 w-4" aria-hidden="true" /> This is the featured webinar</span>
                  <Button variant="outline" size="sm" onClick={() => feature(null)} disabled={!!busy} className="rounded-lg">Go back to the default</Button>
                </>
              ) : (
                <Button variant="outline" onClick={() => feature(eventId)} disabled={!!busy || isNewLocal} className="rounded-xl">
                  <Star className="h-4 w-4" aria-hidden="true" /> Feature on the site
                </Button>
              )}
              <p className="text-xs text-slate-500">The featured webinar is the one on the /webinar page and in the announcement bar at the top of the site.</p>
            </div>
          )}
        </section>
      )}

      {/* Event settings */}
      <section className="space-y-5" aria-labelledby="wa-settings">
        <h3 id="wa-settings" className="text-xl font-bold text-slate-900">Event settings</h3>
        <div className="grid gap-5 md:grid-cols-2">
          <div className="md:col-span-2">
            <label htmlFor="wa-title" className={label}>Title</label>
            <input id="wa-title" className={field} value={f.title} onChange={(e) => update({ title: e.target.value })} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="wa-subtitle" className={label}>Subtitle</label>
            <input id="wa-subtitle" className={field} value={f.subtitle} onChange={(e) => update({ subtitle: e.target.value })} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="wa-about" className={label}>About this session{isAdmin ? ' (used on instructor pages; leave empty for the original webinar)' : ''}</label>
            <textarea id="wa-about" rows={5} maxLength={1500} className={field} value={f.about} onChange={(e) => update({ about: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">What the session is about and who it is for. A blank line starts a new paragraph. {f.about.length}/1500</p>
          </div>
          <div className="md:col-span-2">
            <label htmlFor="wa-outcomes" className={label}>What attendees take away (one per line, up to 6)</label>
            <textarea id="wa-outcomes" rows={4} className={field} value={f.outcomesText} onChange={(e) => update({ outcomesText: e.target.value })} />
          </div>
          <fieldset className="grid gap-5 rounded-xl border border-slate-200 p-4 md:col-span-2 md:grid-cols-2">
            <legend className="px-2 text-sm font-bold text-slate-900">Host (shown on the page and used to sign emails)</legend>
            <div>
              <label htmlFor="wa-host-name" className={label}>Host name</label>
              <input id="wa-host-name" className={field} maxLength={80} value={f.hostName} onChange={(e) => update({ hostName: e.target.value })} />
            </div>
            <div>
              <label htmlFor="wa-host-title" className={label}>Title / role</label>
              <input id="wa-host-title" className={field} maxLength={120} value={f.hostTitle} onChange={(e) => update({ hostTitle: e.target.value })} />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="wa-host-bio" className={label}>Short bio</label>
              <textarea id="wa-host-bio" rows={4} maxLength={1200} className={field} value={f.hostBio} onChange={(e) => update({ hostBio: e.target.value })} />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="wa-host-photo" className={label}>Photo link (optional, https://)</label>
              <input id="wa-host-photo" className={field} maxLength={500} placeholder="https://…" value={f.hostPhoto} onChange={(e) => update({ hostPhoto: e.target.value })} />
              <p className="mt-1 text-xs text-slate-500">Without a photo, the page shows the host's initials.</p>
            </div>
          </fieldset>
          <div>
            <label htmlFor="wa-start" className={label}>Start (local time in the time zone →)</label>
            <input id="wa-start" type="datetime-local" className={field} value={f.localStart} onChange={(e) => update({ localStart: e.target.value })} />
          </div>
          <div>
            <label htmlFor="wa-tz" className={label}>Time zone (IANA)</label>
            <input id="wa-tz" list="wa-tzlist" className={field} value={f.timezone} onChange={(e) => update({ timezone: e.target.value })} />
            <datalist id="wa-tzlist">
              {(Intl as any).supportedValuesOf?.('timeZone')?.map((z: string) => <option key={z} value={z} />)}
            </datalist>
          </div>
          <p className="text-sm text-slate-600 md:col-span-2">
            {startsAtUtc
              ? <>Resolves to <strong>{formatEventWhen(startsAtUtc, f.timezone)}</strong> ({startsAtUtc} UTC). Check this reads as intended before saving.</>
              : 'No date set: the page shows a waitlist and no date is displayed.'}
          </p>
          <div>
            <label htmlFor="wa-duration" className={label}>Duration (minutes)</label>
            <input id="wa-duration" type="number" min={5} max={600} className={field} value={f.durationMinutes} onChange={(e) => update({ durationMinutes: Number(e.target.value) })} />
          </div>
          <div>
            <label htmlFor="wa-capacity" className={label}>Capacity (leave empty if no real limit)</label>
            <input id="wa-capacity" type="number" min={1} className={field} value={f.capacity} onChange={(e) => update({ capacity: e.target.value })} />
          </div>
          <div>
            <label htmlFor="wa-reg" className={label}>Registration</label>
            <select id="wa-reg" className={field} value={f.registrationStatus} onChange={(e) => update({ registrationStatus: e.target.value })}>
              <option value="open">Open (requires a date)</option>
              <option value="waitlist">Waitlist / interest only</option>
              <option value="closed">Closed</option>
            </select>
          </div>
          <div>
            <label htmlFor="wa-status" className={label}>Webinar status</label>
            <select id="wa-status" className={field} value={f.webinarStatus} onChange={(e) => update({ webinarStatus: e.target.value })}>
              <option value="scheduled">Scheduled</option>
              <option value="live">Live</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label htmlFor="wa-agenda" className={label}>Agenda (one per line: time | title)</label>
            <textarea id="wa-agenda" rows={5} className={field} value={f.agendaText} onChange={(e) => update({ agendaText: e.target.value })} />
          </div>
        </div>

        <h4 className="pt-2 text-sm font-bold text-slate-900">Private (never shown publicly or put in analytics)</h4>
        <div className="grid gap-5 md:grid-cols-2">
          <div className="md:col-span-2">
            <label htmlFor="wa-meet" className={label}>Google Meet joining URL</label>
            <input id="wa-meet" className={field} placeholder="https://meet.google.com/abc-defg-hij" value={f.meetUrl} onChange={(e) => update({ meetUrl: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">Only goes out in emails. Changing it doesn't update reminders already scheduled; use "Reschedule reminders" afterwards.</p>
          </div>
          <div className="md:col-span-2">
            <label htmlFor="wa-worksheet" className={label}>Worksheet link (optional)</label>
            <input id="wa-worksheet" className={field} placeholder="https://docs.google.com/document/d/…/copy" value={f.worksheetUrl} onChange={(e) => update({ worksheetUrl: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">
              Adds an "Open the worksheet" button to the confirmation, both reminders, "What we'll cover", "Updated details" and any custom message
              that includes the details. Use a link that opens without signing in (for a Google Doc, end it with <code>/copy</code> so people get their own copy).
              Reminders already scheduled don't change: press "Reschedule reminders" afterwards.
            </p>
          </div>
          <div>
            <label htmlFor="wa-cal" className={label}>Google Calendar event ID (optional, reference only)</label>
            <input id="wa-cal" className={field} value={f.calendarEventId} onChange={(e) => update({ calendarEventId: e.target.value })} />
          </div>
          <div>
            <label htmlFor="wa-replay" className={label}>Replay URL (optional)</label>
            <input id="wa-replay" className={field} value={f.replayUrl} onChange={(e) => update({ replayUrl: e.target.value })} />
            <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={f.replayAvailable} onChange={(e) => update({ replayAvailable: e.target.checked })} />
              Replay confirmed available (changes the public FAQ answer)
            </label>
          </div>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button onClick={save} disabled={!!busy} className="rounded-xl bg-blue-900">
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save event
          </Button>
          <Button variant="outline" onClick={reschedule} disabled={!!busy || !exists} className="rounded-xl">
            {busy === 'reschedule' && <Loader2 className="h-4 w-4 animate-spin" />} Reschedule reminders for registrants
          </Button>
        </div>
        <p className="text-xs text-slate-500">
          Rescheduling cancels each registrant's pending 24h/1h reminders and creates new ones from the saved date. It also upgrades
          waitlist sign-ups to registrations once the event has a date and registration is open. It does not email anyone about the change;
          use the "Updated details" message below for that.
        </p>
      </section>

      {/* Follow-up emails */}
      <section className="space-y-4" aria-labelledby="wa-broadcast">
        <h3 id="wa-broadcast" className="text-xl font-bold text-slate-900">Manual emails</h3>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="wa-template" className={label}>Message</label>
            <select id="wa-template" className={field} value={template} onChange={(e) => setTemplate(e.target.value)}>
              <option value="preview">Before the webinar: what we'll cover</option>
              <option value="update">Updated details (date, time or link changed)</option>
              <option value="followup-thanks">After the webinar: thank you (+ replay)</option>
              {isAdmin && <option value="followup-pathways">Follow-up: learning pathways (promotional, opted-in only)</option>}
              <option value="custom">Write your own message</option>
            </select>
          </div>
          {template === 'custom' && (
            <div className="space-y-4 md:col-span-2" data-testid="custom-message-form">
              <div>
                <label htmlFor="wa-c-subject" className={label}>Subject</label>
                <input id="wa-c-subject" className={field} maxLength={120} value={cSubject} onChange={(e) => setCSubject(e.target.value)} />
              </div>
              <div>
                <label htmlFor="wa-c-message" className={label}>Message</label>
                <textarea id="wa-c-message" rows={8} maxLength={5000} className={field} value={cMessage} onChange={(e) => setCMessage(e.target.value)} />
                <p className="mt-1 text-xs text-slate-500">
                  Each email starts "Hi [first name]," and ends with your name, so don't type those. A blank line starts a new paragraph, and
                  https:// links become clickable. {cMessage.length}/5000
                </p>
              </div>
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-1" checked={cDetails} onChange={(e) => setCDetails(e.target.checked)} />
                <span>Include the date, time and Google Meet join button (and the worksheet, if you added one)</span>
              </label>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="wa-c-btn" className={label}>Button text (optional)</label>
                  <input id="wa-c-btn" className={field} maxLength={40} placeholder="Answer in 10 seconds" value={cBtnLabel} onChange={(e) => setCBtnLabel(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="wa-c-url" className={label}>Button link (optional, https://)</label>
                  <input id="wa-c-url" className={field} placeholder="https://forms.gle/…" value={cBtnUrl} onChange={(e) => setCBtnUrl(e.target.value)} />
                </div>
              </div>
              <fieldset>
                <legend className={label}>Who receives it</legend>
                {([
                  ['registrants', 'Registered participants (event information)'],
                  ['registrants+waitlist', 'Registered participants and waitlist sign-ups (event information)'],
                  ['promotional', 'Opted-in registrants only (promotional: an unsubscribe link is added)'],
                ] as const).filter(([value]) => isAdmin || value !== 'promotional').map(([value, text]) => (
                  <label key={value} className="flex items-start gap-2 py-0.5 text-sm text-slate-700">
                    <input type="radio" name="wa-c-audience" className="mt-1" checked={cAudience === value} onChange={() => setCAudience(value)} />
                    <span>{text}</span>
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-wrap items-end gap-3 rounded-xl bg-slate-50 p-4">
                <div className="min-w-[16rem] flex-1">
                  <label htmlFor="wa-c-test" className={label}>Send a test copy to</label>
                  <input id="wa-c-test" type="email" className={field} value={cTestTo} onChange={(e) => setCTestTo(e.target.value)} />
                </div>
                <Button variant="outline" onClick={customTest} disabled={!!busy || !exists || !cTestTo.trim()} className="rounded-xl">
                  {busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" />} Send me a test
                </Button>
              </div>
              <p className="text-xs text-slate-500">
                Each person receives a given message once: pressing Send again, or sending after a partial failure, skips people who already have it. Change
                the wording and it counts as a new message.
              </p>
            </div>
          )}
          {template === 'followup-thanks' && (
            <div className="md:col-span-2">
              <label htmlFor="wa-recap" className={label}>Key takeaways (one per line; only what you actually covered)</label>
              <textarea id="wa-recap" rows={4} className={field} value={recap} onChange={(e) => setRecap(e.target.value)} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={broadcastPreview} disabled={!!busy || !exists || (template === 'custom' && (!cSubject.trim() || !cMessage.trim()))} className="rounded-xl">Preview recipients (sends nothing)</Button>
          <Button onClick={broadcastSend} disabled={!!busy || !exists || (template === 'custom' && (!cSubject.trim() || !cMessage.trim()))} className="rounded-xl bg-amber-600 hover:bg-amber-700">
            {busy === 'send' && <Loader2 className="h-4 w-4 animate-spin" />} Send…
          </Button>
        </div>
      </section>

      {/* Attendance */}
      <section className="space-y-3" aria-labelledby="wa-attendance">
        <h3 id="wa-attendance" className="text-xl font-bold text-slate-900">Attendance reconciliation</h3>
        <p className="text-sm text-slate-600">
          Registering or opening the link does not count as attending. After the session, paste the email addresses of people who actually
          joined (for example from the Google Meet attendance report, if your Workspace plan provides one, or your own notes).
        </p>
        <textarea aria-label="Attendee emails" rows={4} className={field} value={attendedText} onChange={(e) => setAttendedText(e.target.value)} />
        <Button variant="outline" onClick={markAttended} disabled={!!busy || !exists || !attendedText.trim()} className="rounded-xl">Mark as attended</Button>
      </section>

      {/* Registrants */}
      <section className="space-y-4" aria-labelledby="wa-registrants">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="wa-registrants" className="text-xl font-bold text-slate-900">
            Registrants ({counts.total}) <span className="text-sm font-normal text-slate-500">
              {counts.reg} registered · {counts.interest} waitlist · {counts.optIn} opted in · {counts.attended} attended
            </span>
          </h3>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={refreshDelivery} disabled={!!busy || !registrants.length} className="rounded-lg">
              {busy === 'delivery' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh delivery status
            </Button>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={!registrants.length} className="rounded-lg">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                {['Name', 'Email', 'Type', 'Sector', 'Marketing', 'Confirmation', '24h', '1h', 'Attended', 'Registered'].map((h) => (
                  <th key={h} scope="col" className="px-4 py-3 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {registrants.length === 0 && (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-500">No registrants yet.</td></tr>
              )}
              {registrants.map((r) => {
                const d = (k: string) => {
                  const s = r.delivery[k];
                  return s ? `${s.status}${s.lastEvent ? ` · ${s.lastEvent}` : ''}` : '—';
                };
                return (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{r.firstName} {r.lastName}</td>
                    <td className="px-4 py-3 text-slate-700">{r.email}</td>
                    <td className="px-4 py-3">{r.type === 'interest' ? 'waitlist' : 'registered'}</td>
                    <td className="px-4 py-3">{r.sector || '—'}</td>
                    <td className="px-4 py-3">{r.marketingOptIn ? 'opted in' : 'no'}</td>
                    <td className="px-4 py-3" title={r.delivery.confirmation?.error}>{d('confirmation')}</td>
                    <td className="px-4 py-3" title={r.delivery.reminder24?.error}>{d('reminder24')}</td>
                    <td className="px-4 py-3" title={r.delivery.reminder1?.error}>{d('reminder1')}</td>
                    <td className="px-4 py-3">{r.attended ? 'yes' : '—'}</td>
                    <td className="px-4 py-3 text-slate-600">{r.createdAt ? new Date(r.createdAt).toLocaleString() : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      </>}
    </div>
  );
};

/** Admin: invite someone to become an instructor. They get an email with a link to choose their own password. */
function InviteInstructor() {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const send = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api('invite-instructor', { method: 'POST', body: { email, displayName: name } });
      setMsg({
        type: 'success',
        text: `${r.created ? 'Account created' : 'Existing account found'} and set as an instructor${r.role === 'ADMIN' ? ' (they are already an admin, so that stays)' : ''}. ${r.emailed ? 'An invitation email was sent.' : 'The invitation email could not be sent: ask them to sign in at /instructor.'}`,
      });
      setEmail('');
      setName('');
    } catch (e: any) {
      setMsg({ type: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 p-5" aria-labelledby="wa-invite">
      <h3 id="wa-invite" className="flex items-center gap-2 text-lg font-bold text-slate-900"><UserPlus className="h-5 w-5" aria-hidden="true" /> Invite an instructor</h3>
      <p className="text-sm text-slate-600">
        They can create and run their own webinars and see who registers for them. Each webinar stays private until you approve it. They choose their own password from the email.
      </p>
      <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <div>
          <label htmlFor="wa-inv-name" className={label}>Name</label>
          <input id="wa-inv-name" className={field} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="wa-inv-email" className={label}>Email</label>
          <input id="wa-inv-email" type="email" className={field} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Button onClick={send} disabled={busy || !email.trim() || !name.trim()} className="rounded-xl bg-blue-900">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Send invitation
        </Button>
      </div>
      {msg && <p role="status" className={`text-sm ${msg.type === 'success' ? 'text-green-800' : 'text-red-800'}`}>{msg.text}</p>}
    </section>
  );
}
