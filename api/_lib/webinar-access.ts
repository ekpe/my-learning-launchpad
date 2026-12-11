/**
 * Who may do what with a webinar. Pure and dependency-free so the admin API, the screens and the tests all apply
 * exactly the same rules.
 *
 *  - ADMIN: everything, on every webinar.
 *  - INSTRUCTOR: create webinars; edit, email and read registrants of THEIR OWN webinars only. A new webinar is a
 *    draft nobody else can see until an admin approves it. Instructors cannot send promotional mail, approve
 *    webinars, change which webinar the site features, or touch anything outside the webinar tools.
 *
 * Webinars created before instructors existed have no `approval` field and count as approved, so they stay public.
 */

export type Role = "ADMIN" | "INSTRUCTOR";
export interface Actor {
  uid: string;
  role: Role;
  email?: string;
  name?: string;
}
export const ADMIN_ACTOR: Actor = { uid: "admin", role: "ADMIN" };

export type Approval = "draft" | "pending" | "approved" | "declined";
const APPROVALS: Approval[] = ["draft", "pending", "approved", "declined"];

/** Missing or unrecognised means a pre-existing (admin-created) webinar: approved. */
export const approvalOf = (pub: { approval?: unknown } | null | undefined): Approval =>
  APPROVALS.includes(pub?.approval as Approval) ? (pub!.approval as Approval) : "approved";

export const isPubliclyVisible = (pub: { approval?: unknown } | null | undefined) => approvalOf(pub) === "approved";

export const canManage = (actor: Actor, pub: { ownerId?: unknown } | null | undefined): boolean =>
  actor.role === "ADMIN" || (!!pub && typeof pub.ownerId === "string" && pub.ownerId === actor.uid);

/** Admin API resources an instructor may call. Everything else (users, courses, uploads, sync, ...) is admin-only. */
export const INSTRUCTOR_RESOURCES: ReadonlySet<string> = new Set([
  "webinar-list",
  "webinar-get",
  "webinar-save",
  "webinar-submit",
  "webinar-reschedule",
  "webinar-broadcast",
  "webinar-custom",
  "webinar-refresh-delivery",
  "webinar-mark-attended",
]);

/** Manual emails an instructor may send. The pathways message promotes courses and goes only to opted-in people. */
export const INSTRUCTOR_TEMPLATES: readonly string[] = ["preview", "update", "followup-thanks"];

// ── host / description fields ────────────────────────────────────────────────

export const HOST_LIMITS = { hostName: 80, hostTitle: 120, hostBio: 1200, hostPhoto: 500, about: 1500, outcomes: 6, outcome: 140 } as const;

export interface HostFields {
  hostName: string;
  hostTitle: string;
  hostBio: string;
  hostPhoto: string;
  about: string;
  outcomes: string[];
}

const https = (v: string) => {
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
};

/** Validates whichever host fields are present. Absent fields are left out so a partial save never blanks the rest. */
export function cleanHostFields(input: any): { ok: true; fields: Partial<HostFields> } | { ok: false; error: string } {
  const out: Partial<HostFields> = {};
  const src = input && typeof input === "object" ? input : {};
  const text = (key: "hostName" | "hostTitle" | "hostBio" | "hostPhoto" | "about", label: string): string | null => {
    if (!(key in src)) return null;
    const v = typeof src[key] === "string" ? (src[key] as string).replace(/\r\n/g, "\n").trim() : null;
    if (v === null) return `${label} must be text.`;
    if (v.length > HOST_LIMITS[key]) return `${label} must be at most ${HOST_LIMITS[key]} characters.`;
    if (key === "hostPhoto" && v && !https(v)) return "The photo link must start with https://.";
    out[key] = v;
    return null;
  };
  for (const [k, l] of [["hostName", "Host name"], ["hostTitle", "Host title"], ["hostBio", "Host bio"], ["hostPhoto", "Host photo"], ["about", "Description"]] as const) {
    const e = text(k, l);
    if (e) return { ok: false, error: e };
  }
  if ("outcomes" in src) {
    if (!Array.isArray(src.outcomes) || src.outcomes.some((x: unknown) => typeof x !== "string")) return { ok: false, error: "Outcomes must be a list of text lines." };
    const items = (src.outcomes as string[]).map((x) => x.trim()).filter(Boolean);
    if (items.length > HOST_LIMITS.outcomes) return { ok: false, error: `Use at most ${HOST_LIMITS.outcomes} outcomes.` };
    if (items.some((x) => x.length > HOST_LIMITS.outcome)) return { ok: false, error: `Keep each outcome under ${HOST_LIMITS.outcome} characters.` };
    out.outcomes = items;
  }
  return { ok: true, fields: out };
}

/** What must be filled in before an instructor can send a webinar for approval. */
export function submissionProblems(pub: Record<string, any> | null | undefined): string[] {
  const p: string[] = [];
  if (!pub) return ["Save the webinar first."];
  if (!String(pub.title ?? "").trim()) p.push("Add a title.");
  if (!pub.startsAt) p.push("Set the date and time.");
  if (!String(pub.hostName ?? "").trim()) p.push("Add the host's name.");
  if (!String(pub.hostBio ?? "").trim()) p.push("Add a short host bio.");
  if (!String(pub.about ?? "").trim()) p.push("Add a description of the session.");
  return p;
}
