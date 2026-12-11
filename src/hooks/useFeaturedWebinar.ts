import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { DEFAULT_EVENT_ID } from '../config/webinar';
import { useWebinarConfig, type WebinarConfigState } from './useWebinarConfig';

const ID_RE = /^[a-z0-9-]{1,80}$/;

/**
 * Which webinar the site features (the /webinar page and the announcement bar).
 * Set from Admin → Webinars (Firestore `siteSettings/webinar`). With nothing set, or if the setting can't be read,
 * it falls back to the build-time default so the site never shows nothing by mistake.
 * `eventId` is null only while the setting is still loading.
 */
export function useFeaturedEventId(): string | null {
  const [eventId, setEventId] = useState<string | null>(null);
  useEffect(() => {
    return onSnapshot(
      doc(db, 'siteSettings', 'webinar'),
      (snap) => {
        const v = snap.exists() ? snap.data()?.featuredEventId : null;
        setEventId(typeof v === 'string' && ID_RE.test(v) ? v : DEFAULT_EVENT_ID);
      },
      () => setEventId(DEFAULT_EVENT_ID)
    );
  }, []);
  return eventId;
}

/** The featured webinar's live configuration. */
export function useFeaturedWebinar(): { eventId: string | null; state: WebinarConfigState } {
  const eventId = useFeaturedEventId();
  const state = useWebinarConfig(eventId);
  return { eventId, state };
}
