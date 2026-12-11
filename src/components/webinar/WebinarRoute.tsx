import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { SITE_CONTACT_EMAIL, hasOwnHost } from '../../config/webinar';
import { useFeaturedEventId } from '../../hooks/useFeaturedWebinar';
import { useWebinarConfig } from '../../hooks/useWebinarConfig';
import { usePageMeta } from '../../hooks/usePageMeta';
import { WebinarPage } from './WebinarPage';
import { WebinarEventPage } from './WebinarEventPage';

const ID_RE = /^[a-z0-9-]{1,80}$/;

/**
 * /webinar          -> the featured webinar (set in Admin → Webinars)
 * /webinar/:eventId -> that webinar
 * A webinar with its own host (run by an instructor) gets the general-purpose page. The original webinar, which has
 * no host recorded, keeps its dedicated page. A webinar that is not approved looks the same as one that does not exist.
 */
export const WebinarRoute = () => {
  const { eventId: fromUrl } = useParams<{ eventId?: string }>();
  const featured = useFeaturedEventId();
  const eventId = fromUrl ?? featured;
  const valid = !eventId || ID_RE.test(eventId);
  const state = useWebinarConfig(valid ? eventId : null);

  if (!valid || state.status === 'missing' || state.status === 'error') {
    // The original page already explains "registration isn't open yet" for the featured webinar.
    if (valid && !fromUrl) return <WebinarPage eventId={eventId!} />;
    return <NotFound />;
  }
  if (state.status === 'loading' || !eventId) {
    return (
      <main id="main" className="flex min-h-screen items-center justify-center bg-white">
        <p className="flex items-center gap-2 text-slate-700" role="status">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading…
        </p>
      </main>
    );
  }
  return hasOwnHost(state.config) ? <WebinarEventPage config={state.config} /> : <WebinarPage eventId={eventId} />;
};

const NotFound = () => {
  usePageMeta({ title: 'Webinar not found | MyLearningLaunchpad', description: 'This webinar could not be found.', path: '/webinar', noindex: true });
  return (
    <main id="main" className="flex min-h-screen items-center justify-center bg-cream px-6 py-32">
      <div className="max-w-md text-center">
        <h1 className="text-3xl font-bold text-navy-950">We couldn't find that webinar</h1>
        <p className="mt-3 text-slate-700">
          The link may be incomplete, or the session may not be open yet. Write to{' '}
          <a href={`mailto:${SITE_CONTACT_EMAIL}`} className="font-semibold text-navy-900 underline underline-offset-2">{SITE_CONTACT_EMAIL}</a> if you need help.
        </p>
        <Link to="/" className="mt-6 inline-block font-semibold text-navy-900 underline underline-offset-2">Back to MyLearningLaunchpad</Link>
      </div>
    </main>
  );
};
