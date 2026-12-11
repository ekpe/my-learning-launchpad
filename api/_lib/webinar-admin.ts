import { FieldPath } from "firebase-admin/firestore";
import { FieldValue } from "./firebase-admin.js";
import {
  REGISTRATIONS,
  getDb,
  getResend,
  loadEvent,
  registrationDocId,
  renderCustom,
  renderEmail,
  reminderTimes,
  scheduleReminders,
  sendRendered,
  sleep,
  unsubscribeUrl,
  type DeliveryState,
  type EmailContext,
  type EmailKind,
} from "./webinar.js";
import { createHash } from "node:crypto";
import { EMAIL_RE } from "./webinar-shared.js";
import {
  ADMIN_ACTOR,
  INSTRUCTOR_TEMPLATES,
  approvalOf,
  canManage,
  cleanHostFields,
  submissionProblems,
  type Actor,
} from "./webinar-access.js";

/**
 * Bulk admin operations for webinar registrants. Resend allows ~2 requests per
 * second by default, so each call works within a time budget and returns a
 * cursor; the admin UI keeps calling until `nextCursor` is null.
 */

const BUDGET_MS = 7_000;
const PACE_MS = Number(process.env.WEBINAR_PACE_MS ?? 550);

type Result = { status: number; body: Record<string, unknown> };
const fail = (status: number, error: string): Result => ({ status, body: { error } });

async function page(eventId: string, cursor: string | null, limit = 50) {
  let q: FirebaseFirestore.Query = getDb()
    .collection(REGISTRATIONS)
    .where("eventId", "==", eventId)
    .orderBy(FieldPath.documentId())
    .limit(limit);
  if (cursor) q = q.startAfter(cursor);
  return q.get();
}

function validEventId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9-]{1,80}$/.test(id);
}

const REG_STATUSES = ["open", "closed", "waitlist"];
const WEBINAR_STATUSES = ["scheduled", "live", "completed", "cancelled"];

function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const iso = (v: any): string | null => (v && typeof v.toDate === "function" ? v.toDate().toISOString() : null);

/**
 * Instructors may only act on their own webinars. Returns an error result to send back, or null when allowed.
 * A webinar that is not theirs is reported as "not found" so its existence is not revealed.
 */
async function denyUnlessOwner(actor: Actor, eventId: string): Promise<Result | null> {
  if (actor.role === "ADMIN") return null;
  const snap = await getDb().collection("webinars").doc(eventId).get();
  if (!snap.exists || !canManage(actor, snap.data())) return fail(404, "Webinar not found");
  return null;
}

const FEATURED_DOC = ["siteSettings", "webinar"] as const;

/** The webinars this person manages (all of them for an admin), newest first, for the picker. */
export async function listWebinars(_body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  let q: FirebaseFirestore.Query = getDb().collection("webinars");
  if (actor.role !== "ADMIN") q = q.where("ownerId", "==", actor.uid);
  const snap = await q.limit(200).get();
  const featured = (await getDb().collection(FEATURED_DOC[0]).doc(FEATURED_DOC[1]).get()).data()?.featuredEventId ?? null;
  const events = snap.docs
    .map((d) => {
      const p: any = d.data();
      return {
        id: d.id,
        title: p.title ?? "",
        startsAt: p.startsAt ?? null,
        timezone: p.timezone ?? "UTC",
        registrationStatus: p.registrationStatus ?? "waitlist",
        webinarStatus: p.webinarStatus ?? "scheduled",
        approval: approvalOf(p),
        reviewNote: p.reviewNote ?? "",
        ownerId: p.ownerId ?? null,
        ownerName: p.ownerName ?? "",
        hostName: p.hostName ?? "",
      };
    })
    .sort((a, b) => String(b.startsAt ?? "9999").localeCompare(String(a.startsAt ?? "9999")));
  return { status: 200, body: { events, featuredEventId: featured } };
}

/** Event config (public + private) and its registrants, for the admin tab. */
export async function getWebinar(query: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  const eventId = query.eventId;
  if (!validEventId(eventId)) return fail(400, "eventId is required");
  const denied = await denyUnlessOwner(actor, eventId);
  if (denied) return denied;
  const [pub, priv] = await Promise.all([
    getDb().collection("webinars").doc(eventId).get(),
    getDb().collection("webinarPrivate").doc(eventId).get(),
  ]);
  const snap = await getDb().collection(REGISTRATIONS).where("eventId", "==", eventId).orderBy(FieldPath.documentId()).limit(2000).get();
  const registrations = snap.docs.map((d) => {
    const r = d.data();
    return {
      id: d.id,
      type: r.type,
      firstName: r.firstName,
      lastName: r.lastName,
      email: r.email,
      organization: r.organization,
      role: r.role,
      sector: r.sector,
      country: r.country,
      marketingOptIn: !!r.marketingOptIn,
      attended: !!r.attended,
      attribution: r.attribution ?? {},
      delivery: r.delivery ?? {},
      createdAt: iso(r.createdAt),
    };
  });
  return {
    status: 200,
    body: { exists: pub.exists, public: pub.exists ? pub.data() : null, private: priv.exists ? priv.data() : null, registrations },
  };
}

/** Validates and saves the public + private halves of an event. */
export async function saveWebinar(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId must be lowercase letters, numbers and hyphens");
  const p = body.public ?? {};
  const q = body.private ?? {};

  const existing = await getDb().collection("webinars").doc(body.eventId).get();
  const isNew = !existing.exists;
  if (actor.role !== "ADMIN" && !isNew && !canManage(actor, existing.data())) return fail(404, "Webinar not found");

  const host = cleanHostFields(p);
  if (host.ok === false) return fail(400, host.error);

  const startsAt = p.startsAt ? String(p.startsAt) : null;
  if (startsAt && Number.isNaN(new Date(startsAt).getTime())) return fail(400, "startsAt is not a valid date");
  if (!validTimeZone(p.timezone)) return fail(400, "timezone must be a valid IANA time zone, e.g. America/New_York");
  if (!REG_STATUSES.includes(p.registrationStatus)) return fail(400, "registrationStatus is invalid");
  if (!WEBINAR_STATUSES.includes(p.webinarStatus)) return fail(400, "webinarStatus is invalid");
  const duration = Number(p.durationMinutes);
  if (!(duration >= 5 && duration <= 600)) return fail(400, "durationMinutes must be between 5 and 600");
  const capacity = p.capacity === null || p.capacity === "" || p.capacity === undefined ? null : Number(p.capacity);
  if (capacity !== null && !(Number.isInteger(capacity) && capacity > 0)) return fail(400, "capacity must be a positive whole number or empty");
  if (p.registrationStatus === "open" && !startsAt) return fail(400, "Set a date and time before opening registration (use 'waitlist' until then).");

  for (const key of ["meetUrl", "replayUrl", "worksheetUrl"] as const) {
    const v = q[key];
    if (v) {
      try {
        if (new URL(String(v)).protocol !== "https:") throw new Error();
      } catch {
        return fail(400, `${key} must be a valid https:// URL`);
      }
    }
  }

  const agenda = Array.isArray(p.agenda)
    ? p.agenda
        .filter((a: any) => a && typeof a.time === "string" && typeof a.title === "string" && a.time.trim() && a.title.trim())
        .slice(0, 12)
        .map((a: any) => ({ time: a.time.trim().slice(0, 40), title: a.title.trim().slice(0, 120) }))
    : [];

  await getDb().collection("webinars").doc(body.eventId).set(
    {
      title: String(p.title ?? "").trim().slice(0, 200),
      subtitle: String(p.subtitle ?? "").trim().slice(0, 300),
      startsAt,
      timezone: p.timezone,
      durationMinutes: duration,
      registrationStatus: p.registrationStatus,
      webinarStatus: p.webinarStatus,
      replayAvailable: p.replayAvailable === true,
      capacity,
      platform: "Google Meet",
      agenda,
      ...host.fields,
      // An instructor's webinar starts as a private draft they own. Admin-created webinars keep today's behaviour
      // (no approval field = public). Nobody can change ownership or approval through this call.
      ...(isNew && actor.role === "INSTRUCTOR"
        ? { ownerId: actor.uid, ownerName: actor.name ?? "", approval: "draft", createdAt: FieldValue.serverTimestamp() }
        : {}),
      // Editing a webinar that is waiting for review takes it back to draft, so what was reviewed is what goes live.
      ...(actor.role === "INSTRUCTOR" && !isNew && approvalOf(existing.data()) === "pending" ? { approval: "draft" } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  await getDb().collection("webinarPrivate").doc(body.eventId).set(
    {
      meetUrl: q.meetUrl ? String(q.meetUrl) : "",
      replayUrl: q.replayUrl ? String(q.replayUrl) : "",
      worksheetUrl: q.worksheetUrl ? String(q.worksheetUrl) : "",
      calendarEventId: String(q.calendarEventId ?? "").trim().slice(0, 200),
      ...(isNew && actor.role === "INSTRUCTOR" && actor.email ? { ownerEmail: actor.email } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return { status: 200, body: { success: true, approval: approvalOf((await getDb().collection("webinars").doc(body.eventId).get()).data()) } };
}

const SITE_ORIGIN = () => (process.env.SITE_URL || process.env.APP_URL || "https://www.mylearninglaunchpad.com").replace(/\/$/, "");

/** Best-effort notice by email; never blocks or fails the action it follows. */
async function notify(to: string | undefined, subject: string, text: string): Promise<boolean> {
  if (!to) return false;
  try {
    const resend = await getResend();
    if (!resend) return false;
    const r = await sendRendered(resend, to, { subject, text, html: `<p>${escapeHtmlLite(text).replace(/\n/g, "<br/>")}</p>` });
    return !!r.id;
  } catch {
    return false;
  }
}
const escapeHtmlLite = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Instructor sends a finished draft for review. */
export async function submitWebinar(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  const denied = await denyUnlessOwner(actor, body.eventId);
  if (denied) return denied;
  const ref = getDb().collection("webinars").doc(body.eventId);
  const snap = await ref.get();
  if (!snap.exists) return fail(404, "Webinar not found");
  const pub: any = snap.data();
  const state = approvalOf(pub);
  if (state === "approved") return fail(409, "This webinar is already approved and live.");
  if (state === "pending") return fail(409, "This webinar is already waiting for approval.");
  const problems = submissionProblems(pub);
  if (problems.length) return { status: 400, body: { error: "Finish these before sending it for approval.", problems } };
  await ref.set({ approval: "pending", submittedAt: FieldValue.serverTimestamp(), reviewNote: "", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await notify(
    process.env.ADMIN_EMAIL,
    `Webinar waiting for approval: ${pub.title}`,
    `${pub.ownerName || "An instructor"} has sent a webinar for approval.\n\n${pub.title}\n\nReview it in Admin → Webinars: ${SITE_ORIGIN()}/admin`
  );
  return { status: 200, body: { success: true, approval: "pending" } };
}

/** Admin approves (publishes) or declines a submitted webinar. */
export async function reviewWebinar(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (actor.role !== "ADMIN") return fail(403, "Only an admin can approve webinars.");
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  if (body.decision !== "approve" && body.decision !== "decline") return fail(400, 'decision must be "approve" or "decline"');
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  if (body.decision === "decline" && !note) return fail(400, "Tell the instructor what to change (a short note is required when declining).");
  const ref = getDb().collection("webinars").doc(body.eventId);
  const snap = await ref.get();
  if (!snap.exists) return fail(404, "Webinar not found");
  const pub: any = snap.data();
  if (approvalOf(pub) !== "pending") return fail(409, "Only a webinar that is waiting for approval can be reviewed.");
  const approved = body.decision === "approve";
  await ref.set(
    { approval: approved ? "approved" : "declined", reviewNote: approved ? "" : note, reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
  const owner = (await getDb().collection("webinarPrivate").doc(body.eventId).get()).data()?.ownerEmail as string | undefined;
  await notify(
    owner,
    approved ? `Your webinar is approved: ${pub.title}` : `Changes needed for your webinar: ${pub.title}`,
    approved
      ? `Your webinar "${pub.title}" is approved. Its page is live at ${SITE_ORIGIN()}/webinar/${body.eventId}\n\nOpen registration and share the link when you are ready.`
      : `Your webinar "${pub.title}" needs changes before it can go live.\n\n${note}\n\nUpdate it and send it for approval again: ${SITE_ORIGIN()}/instructor`
  );
  return { status: 200, body: { success: true, approval: approved ? "approved" : "declined" } };
}

/** Admin chooses which webinar the site's /webinar page and announcement bar show. null restores the default. */
export async function saveFeatured(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (actor.role !== "ADMIN") return fail(403, "Only an admin can choose the featured webinar.");
  const id = body.eventId;
  if (id !== null && !validEventId(id)) return fail(400, "eventId must be a webinar id, or null for the default");
  if (id !== null) {
    const snap = await getDb().collection("webinars").doc(id).get();
    if (!snap.exists) return fail(404, "Webinar not found");
    if (approvalOf(snap.data()) !== "approved") return fail(409, "Only an approved webinar can be featured.");
  }
  await getDb().collection(FEATURED_DOC[0]).doc(FEATURED_DOC[1]).set({ featuredEventId: id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { status: 200, body: { success: true, featuredEventId: id } };
}

/** Cancel old reminders and schedule new ones using the event's current date. */
export async function rescheduleReminders(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  const denied = await denyUnlessOwner(actor, body.eventId);
  if (denied) return denied;
  const event = await loadEvent(body.eventId);
  if (!event) return fail(404, "Webinar not found");
  const resend = await getResend();
  if (!resend) return fail(503, "Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");

  const started = Date.now();
  const snap = await page(event.id, body.cursor ?? null);
  let processed = 0;
  let failed = 0;
  let last: string | null = null;
  let exhausted = snap.size < 50;

  for (const doc of snap.docs) {
    if (Date.now() - started > BUDGET_MS) {
      exhausted = false;
      break;
    }
    const d = doc.data();
    last = doc.id;
    const ready = !!event.startsAt && event.registrationStatus !== "waitlist" && event.webinarStatus !== "cancelled";
    const update: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };

    for (const kind of ["reminder24", "reminder1"] as const) {
      const prev: DeliveryState | undefined = d.delivery?.[kind];
      if (prev?.status === "scheduled" && prev.id) {
        await resend.emails.cancel(prev.id).catch(() => undefined);
        await sleep(PACE_MS);
        update[`delivery.${kind}`] = { status: "cancelled" } satisfies DeliveryState;
      }
    }

    if (ready) {
      update.type = "registration";
      const out = await scheduleReminders(resend, event, { email: d.email, firstName: d.firstName, marketingOptIn: !!d.marketingOptIn }, doc.id);
      if (out.reminder24) update["delivery.reminder24"] = out.reminder24;
      if (out.reminder1) update["delivery.reminder1"] = out.reminder1;
      if (out.reminder24?.status === "failed" || out.reminder1?.status === "failed") failed++;
      await sleep(PACE_MS);
    }
    await doc.ref.update(update);
    processed++;
  }

  const nextCursor = exhausted ? null : last;
  return { status: 200, body: { processed, failed, nextCursor, times: event.startsAt ? reminderTimes(event.startsAt) : {} } };
}

const TEMPLATE_KINDS: EmailKind[] = ["preview", "update", "followup-thanks", "followup-pathways"];
const PROMOTIONAL: EmailKind[] = ["followup-pathways"];

/** Sends (or counts, when dryRun) one of the manual follow-up templates. */
export async function broadcast(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  const template = body.template as EmailKind;
  if (!TEMPLATE_KINDS.includes(template)) return fail(400, `template must be one of ${TEMPLATE_KINDS.join(", ")}`);
  const denied = await denyUnlessOwner(actor, body.eventId);
  if (denied) return denied;
  if (actor.role !== "ADMIN" && !INSTRUCTOR_TEMPLATES.includes(template)) return fail(403, "Only an admin can send this message.");
  const event = await loadEvent(body.eventId);
  if (!event) return fail(404, "Webinar not found");

  const promo = PROMOTIONAL.includes(template);
  const includeInterest = template === "update" || promo;
  const dryRun = body.dryRun !== false;
  const recap: string[] = Array.isArray(body.recap)
    ? body.recap.filter((r: unknown) => typeof r === "string").map((r: string) => r.trim().slice(0, 300)).filter(Boolean).slice(0, 8)
    : [];

  const eligible = (d: FirebaseFirestore.DocumentData) =>
    (d.type === "registration" || (includeInterest && d.type === "interest")) && (!promo || d.marketingOptIn === true);

  if (dryRun) {
    let total = 0;
    let alreadySent = 0;
    let cursor: string | null = null;
    for (;;) {
      const snap = await page(event.id, cursor, 300);
      for (const doc of snap.docs) {
        const d = doc.data();
        if (!eligible(d)) continue;
        total++;
        if (d.delivery?.[`broadcast_${template}`]?.status === "sent") alreadySent++;
      }
      if (snap.size < 300) break;
      cursor = snap.docs[snap.docs.length - 1].id;
    }
    return { status: 200, body: { dryRun: true, template, promotional: promo, recipients: total, alreadySent, toSend: total - alreadySent } };
  }

  if (body.confirm !== true) return fail(400, "Set confirm: true to send.");
  if (promo && !unsubscribeUrl("0".repeat(32))) return fail(503, "WEBINAR_TOKEN_SECRET is not set, so promotional emails (which require an unsubscribe link) are disabled.");
  const resend = await getResend();
  if (!resend) return fail(503, "Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");

  const started = Date.now();
  const snap = await page(event.id, body.cursor ?? null);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let last: string | null = null;
  let exhausted = snap.size < 50;

  for (const doc of snap.docs) {
    if (Date.now() - started > BUDGET_MS) {
      exhausted = false;
      break;
    }
    last = doc.id;
    const d = doc.data();
    if (!eligible(d) || d.delivery?.[`broadcast_${template}`]?.status === "sent") {
      skipped++;
      continue;
    }
    const ctx: EmailContext = { firstName: d.firstName, event, marketingOptIn: !!d.marketingOptIn, unsubscribeUrl: unsubscribeUrl(doc.id), recap };
    const r = await sendRendered(resend, d.email, renderEmail(template, ctx));
    await doc.ref.update({
      [`delivery.broadcast_${template}`]: r.id
        ? ({ status: "sent", id: r.id, at: new Date().toISOString() } satisfies DeliveryState)
        : ({ status: "failed", error: r.error } satisfies DeliveryState),
      updatedAt: FieldValue.serverTimestamp(),
    });
    r.id ? sent++ : failed++;
    await sleep(PACE_MS);
  }
  return { status: 200, body: { dryRun: false, template, sent, failed, skipped, nextCursor: exhausted ? null : last } };
}

const AUDIENCES = ["registrants", "registrants+waitlist", "promotional"] as const;
type Audience = (typeof AUDIENCES)[number];

const httpsUrl = (v: unknown): v is string => {
  try {
    return typeof v === "string" && new URL(v).protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * Sends an admin-written message. Three modes, always in this order of caution:
 *   test:true      one copy to testTo (subject prefixed [TEST]); records nothing
 *   dryRun (default) counts recipients; sends nothing
 *   dryRun:false + confirm:true   sends in resumable batches; each person gets a given message at most once
 * "Once" is keyed on a hash of the message content, so re-running never double-sends but an edited message is a new message.
 */
export async function sendCustom(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  const denied = await denyUnlessOwner(actor, body.eventId);
  if (denied) return denied;
  if (actor.role !== "ADMIN" && body.audience === "promotional") return fail(403, "Only an admin can send promotional messages.");
  const subject = typeof body.subject === "string" ? body.subject.replace(/[\r\n]+/g, " ").trim() : "";
  const message = typeof body.message === "string" ? body.message.replace(/\r\n/g, "\n").trim() : "";
  if (!subject || subject.length > 120) return fail(400, "Subject is required (up to 120 characters).");
  if (!message || message.length > 5000) return fail(400, "Message is required (up to 5000 characters).");
  const buttonLabel = typeof body.buttonLabel === "string" ? body.buttonLabel.trim() : "";
  const buttonUrl = typeof body.buttonUrl === "string" ? body.buttonUrl.trim() : "";
  if (buttonLabel || buttonUrl) {
    if (!buttonLabel || buttonLabel.length > 40) return fail(400, "Button text is required with a link (up to 40 characters).");
    if (!httpsUrl(buttonUrl)) return fail(400, "The button link must be a valid https:// URL.");
  }
  const audience: Audience = AUDIENCES.includes(body.audience) ? body.audience : "registrants";
  const promotional = audience === "promotional";
  const includeDetails = body.includeDetails === true;

  const event = await loadEvent(body.eventId);
  if (!event) return fail(404, "Webinar not found");
  if (includeDetails && !event.startsAt) return fail(400, "Set the webinar date before including date, time and join details.");

  const msg = { subject, message, includeDetails, buttonLabel: buttonLabel || undefined, buttonUrl: buttonUrl || undefined, promotional };
  const key = `broadcast_custom_${createHash("sha256").update(JSON.stringify([subject, message, includeDetails, buttonLabel, buttonUrl, audience])).digest("hex").slice(0, 12)}`;

  // 1) test copy
  if (body.test === true) {
    if (!EMAIL_RE.test(String(body.testTo ?? "").trim().toLowerCase())) return fail(400, "Enter a valid email address for the test.");
    const resend = await getResend();
    if (!resend) return fail(503, "Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");
    const ctx: EmailContext = { firstName: "Test", event, marketingOptIn: promotional, unsubscribeUrl: promotional ? unsubscribeUrl("0".repeat(32)) : null };
    const r = await sendRendered(resend, String(body.testTo).trim().toLowerCase(), { ...renderCustom(ctx, msg), subject: `[TEST] ${subject}` });
    return r.id ? { status: 200, body: { test: true, sent: 1 } } : fail(502, r.error ?? "The test email could not be sent.");
  }

  const eligible = (d: FirebaseFirestore.DocumentData) => {
    if (promotional) return d.type === "registration" && d.marketingOptIn === true;
    return d.type === "registration" || (audience === "registrants+waitlist" && d.type === "interest");
  };

  // 2) dry run
  if (body.dryRun !== false) {
    let total = 0;
    let alreadySent = 0;
    let cursor: string | null = null;
    for (;;) {
      const snap = await page(event.id, cursor, 300);
      for (const doc of snap.docs) {
        const d = doc.data();
        if (!eligible(d)) continue;
        total++;
        if (d.delivery?.[key]?.status === "sent") alreadySent++;
      }
      if (snap.size < 300) break;
      cursor = snap.docs[snap.docs.length - 1].id;
    }
    return { status: 200, body: { dryRun: true, audience, promotional, recipients: total, alreadySent, toSend: total - alreadySent } };
  }

  // 3) send
  if (body.confirm !== true) return fail(400, "Set confirm: true to send.");
  if (promotional && !unsubscribeUrl("0".repeat(32))) return fail(503, "WEBINAR_TOKEN_SECRET is not set, so promotional emails (which require an unsubscribe link) are disabled.");
  const resend = await getResend();
  if (!resend) return fail(503, "Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");

  const started = Date.now();
  const snap = await page(event.id, body.cursor ?? null);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let last: string | null = null;
  let exhausted = snap.size < 50;

  for (const doc of snap.docs) {
    if (Date.now() - started > BUDGET_MS) {
      exhausted = false;
      break;
    }
    last = doc.id;
    const d = doc.data();
    if (!eligible(d) || d.delivery?.[key]?.status === "sent") {
      skipped++;
      continue;
    }
    const ctx: EmailContext = { firstName: d.firstName, event, marketingOptIn: !!d.marketingOptIn, unsubscribeUrl: unsubscribeUrl(doc.id) };
    const r = await sendRendered(resend, d.email, renderCustom(ctx, msg));
    await doc.ref.update({
      [`delivery.${key}`]: r.id ? ({ status: "sent", id: r.id, at: new Date().toISOString() } satisfies DeliveryState) : ({ status: "failed", error: r.error } satisfies DeliveryState),
      updatedAt: FieldValue.serverTimestamp(),
    });
    r.id ? sent++ : failed++;
    await sleep(PACE_MS);
  }
  return { status: 200, body: { dryRun: false, audience, sent, failed, skipped, nextCursor: exhausted ? null : last } };
}

/** Pulls the latest delivery event for each stored Resend email id. */
export async function refreshDelivery(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  const denied = await denyUnlessOwner(actor, body.eventId);
  if (denied) return denied;
  const resend = await getResend();
  if (!resend) return fail(503, "Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");

  const started = Date.now();
  const snap = await page(body.eventId, body.cursor ?? null);
  let checked = 0;
  let last: string | null = null;
  let exhausted = snap.size < 50;

  for (const doc of snap.docs) {
    if (Date.now() - started > BUDGET_MS) {
      exhausted = false;
      break;
    }
    last = doc.id;
    const delivery = doc.data().delivery ?? {};
    const update: Record<string, unknown> = {};
    for (const [key, state] of Object.entries<DeliveryState>(delivery)) {
      if (!state?.id || state.status === "cancelled") continue;
      const { data, error } = await resend.emails.get(state.id);
      await sleep(PACE_MS);
      if (!error && data) update[`delivery.${key}.lastEvent`] = (data as any).last_event ?? "unknown";
    }
    if (Object.keys(update).length) await doc.ref.update(update);
    checked++;
  }
  return { status: 200, body: { checked, nextCursor: exhausted ? null : last } };
}

/** Marks registrants as attended from a pasted list of emails (e.g. a Meet attendance report). */
export async function markAttended(body: any, actor: Actor = ADMIN_ACTOR): Promise<Result> {
  if (!validEventId(body.eventId)) return fail(400, "eventId is required");
  const denied = await denyUnlessOwner(actor, body.eventId);
  if (denied) return denied;
  const raw: unknown[] = Array.isArray(body.emails) ? body.emails : [];
  const emails = [...new Set(raw.filter((e): e is string => typeof e === "string").map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 2000);
  if (!emails.length) return fail(400, "emails is required");

  let matched = 0;
  const unmatched: string[] = [];
  for (const email of emails) {
    const ref = getDb().collection(REGISTRATIONS).doc(registrationDocId(body.eventId, email));
    const snap = await ref.get();
    if (snap.exists) {
      await ref.update({ attended: true, attendedMarkedAt: FieldValue.serverTimestamp() });
      matched++;
    } else {
      unmatched.push(email);
    }
  }
  return { status: 200, body: { matched, unmatched: unmatched.slice(0, 100), unmatchedCount: unmatched.length } };
}
