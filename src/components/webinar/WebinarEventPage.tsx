import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CalendarClock, Check, Clock, Video } from 'lucide-react';
import { ctaLabelFor, formModeFor, type WebinarConfig } from '../../config/webinar';
import { formatEventWhen } from '../../../api/_lib/webinar-shared';
import { usePageMeta } from '../../hooks/usePageMeta';
import { captureAttribution } from '../../services/attribution';
import { trackWebinar } from '../../services/webinarAnalytics';
import { RegistrationForm } from './RegistrationForm';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');

const paragraphs = (text: string) => text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

/**
 * The public page for a webinar run by an instructor. Everything on it comes from that webinar's own details (title,
 * description, outcomes, host), so it never shows another person's name or claims. Registration is the same form and
 * server rules as every other webinar.
 */
export const WebinarEventPage = ({ config }: { config: WebinarConfig }) => {
  const mode = formModeFor(config);
  const cta = ctaLabelFor(mode);

  usePageMeta({
    title: `${config.title} | MyLearningLaunchpad`,
    description: (config.about || config.subtitle || config.title).slice(0, 200),
    path: `/webinar/${config.id}`,
  });

  useEffect(() => {
    captureAttribution();
    trackWebinar('webinar_page_view', { event_id: config.id }, config.id);
  }, [config.id]);

  const when = config.startsAt ? formatEventWhen(config.startsAt, config.timezone) : null;
  const visitorZone = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';
  const visitorLocal = config.startsAt && visitorZone && visitorZone !== config.timezone ? formatEventWhen(config.startsAt, visitorZone) : null;
  const ended = config.webinarStatus === 'completed' || config.webinarStatus === 'cancelled';

  return (
    <main id="main" data-testid="webinar-event-page">
      {/* Hero */}
      <section className="bg-navy-950 px-6 pb-16 pt-32 text-white sm:pb-20" aria-labelledby="ev-title">
        <div className="mx-auto max-w-4xl">
          <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-gold-400">Free live webinar</p>
          <h1 id="ev-title" className="mt-4 text-balance text-4xl font-extrabold leading-tight tracking-tight sm:text-5xl">
            {config.title}
          </h1>
          {config.subtitle && <p className="mt-4 max-w-2xl text-lg font-semibold leading-snug text-slate-100">{config.subtitle}</p>}

          <ul className="mt-8 grid gap-3 text-slate-100 sm:grid-cols-3">
            <li className="flex items-start gap-3 rounded-xl bg-white/5 p-4">
              <CalendarClock className="mt-0.5 h-5 w-5 shrink-0 text-gold-400" aria-hidden="true" />
              <span>
                {when ?? 'Date and time to be announced'}
                {visitorLocal && <span className="block text-sm text-slate-300">{visitorLocal} your time</span>}
              </span>
            </li>
            <li className="flex items-start gap-3 rounded-xl bg-white/5 p-4">
              <Clock className="mt-0.5 h-5 w-5 shrink-0 text-gold-400" aria-hidden="true" />
              <span>{config.durationMinutes} minutes</span>
            </li>
            <li className="flex items-start gap-3 rounded-xl bg-white/5 p-4">
              <Video className="mt-0.5 h-5 w-5 shrink-0 text-gold-400" aria-hidden="true" />
              <span>Live online on Google Meet. The link is emailed to you.</span>
            </li>
          </ul>

          {ended ? (
            <p className="mt-8 rounded-xl bg-white/10 p-4 font-semibold" role="status">
              {config.webinarStatus === 'cancelled' ? 'This session has been cancelled.' : 'This session has finished.'}
            </p>
          ) : (
            <a
              href="#register"
              className="mt-8 inline-flex items-center gap-3 rounded-full bg-gold-500 px-8 py-4 text-lg font-extrabold text-navy-950 transition-colors hover:bg-gold-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {cta}
              <ArrowRight className="h-5 w-5" aria-hidden="true" />
            </a>
          )}
        </div>
      </section>

      {/* About + outcomes */}
      {(config.about || config.outcomes.length > 0) && (
        <section className="bg-cream px-6 py-16" aria-labelledby="ev-about">
          <div className="mx-auto grid max-w-4xl gap-12 md:grid-cols-2">
            {config.about && (
              <div>
                <h2 id="ev-about" className="text-2xl font-bold text-navy-950">About this session</h2>
                <div className="mt-4 space-y-4 text-lg leading-relaxed text-slate-700">
                  {paragraphs(config.about).map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </div>
              </div>
            )}
            {config.outcomes.length > 0 && (
              <div>
                <h2 className="text-2xl font-bold text-navy-950">What you'll take away</h2>
                <ul className="mt-4 space-y-3 text-lg text-slate-800">
                  {config.outcomes.map((o) => (
                    <li key={o} className="flex items-start gap-3">
                      <Check className="mt-1 h-5 w-5 shrink-0 text-gold-600" aria-hidden="true" />
                      {o}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Agenda: only when this webinar has its own */}
      {config.agendaIsCustom && (
        <section className="bg-white px-6 py-16" aria-labelledby="ev-agenda">
          <div className="mx-auto max-w-4xl">
            <h2 id="ev-agenda" className="text-2xl font-bold text-navy-950">Agenda</h2>
            <ol className="mt-6 divide-y divide-slate-200 rounded-2xl border border-slate-200">
              {config.agenda.map((a) => (
                <li key={`${a.time}-${a.title}`} className="flex gap-4 px-5 py-4">
                  <span className="w-28 shrink-0 text-sm font-bold text-amber-800">{a.time}</span>
                  <span className="text-slate-800">{a.title}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>
      )}

      {/* Host */}
      <section className="bg-cream px-6 py-16" aria-labelledby="ev-host">
        <div className="mx-auto flex max-w-4xl flex-col items-center gap-8 text-center sm:flex-row sm:text-left">
          {config.hostPhoto ? (
            <img src={config.hostPhoto} alt={config.hostName} width={160} height={160} loading="lazy" referrerPolicy="no-referrer" className="h-40 w-40 shrink-0 rounded-full object-cover shadow-lg" />
          ) : (
            <span aria-hidden="true" className="flex h-40 w-40 shrink-0 items-center justify-center rounded-full bg-navy-900 text-5xl font-bold text-gold-400 shadow-lg">
              {initials(config.hostName)}
            </span>
          )}
          <div>
            <h2 id="ev-host" className="text-xs font-bold uppercase tracking-[0.2em] text-amber-800">Your host</h2>
            <p className="mt-1 text-2xl font-bold text-navy-950">{config.hostName}</p>
            {config.hostTitle && <p className="text-slate-700">{config.hostTitle}</p>}
            {config.hostBio && <p className="mt-3 whitespace-pre-line text-lg leading-relaxed text-slate-700">{config.hostBio}</p>}
          </div>
        </div>
      </section>

      {/* Registration */}
      <section id="register" className="bg-white px-6 py-16" aria-labelledby="ev-register">
        <div className="mx-auto max-w-2xl">
          <h2 id="ev-register" className="mb-8 text-center text-3xl font-bold text-navy-950">
            {mode === 'registration' ? 'Reserve your free seat' : mode === 'interest' ? 'Get notified when the date is set' : 'Registration'}
          </h2>
          {(mode === 'registration' || mode === 'interest') && <RegistrationForm config={config} mode={mode} />}
          {mode === 'closed' && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-8 text-center" role="status">
              <p className="text-lg font-semibold text-slate-900">Registration for this session is closed.</p>
              <p className="mt-2 text-slate-700">
                <Link to="/" className="font-semibold text-navy-900 underline underline-offset-2">Explore MyLearningLaunchpad</Link>
              </p>
            </div>
          )}
        </div>
      </section>
    </main>
  );
};
