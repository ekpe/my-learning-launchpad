import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFakeDb, installResendMock, mockReq, mockRes, type FakeDb } from "./helpers/fake-firestore.ts";

process.env.FIREBASE_PROJECT_ID = "test-project";
process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM_EMAIL = "info@example.test";
process.env.WEBINAR_TOKEN_SECRET = "test-secret";
process.env.WEBINAR_PACE_MS = "0";
process.env.SITE_URL = "https://www.mylearninglaunchpad.com";
process.env.ADMIN_EMAIL = "boss@example.test";

const { default: handler } = await import("../api/webinar.ts");
const lib = await import("../api/_lib/webinar.ts");
const admin = await import("../api/_lib/webinar-admin.ts");
const access = await import("../api/_lib/webinar-access.ts");
const { staffActor } = await import("../api/_lib/with-staff.ts");
const { inviteInstructor } = await import("../api/_lib/instructor-invite.ts");

const ADMIN = access.ADMIN_ACTOR;
const INES = { uid: "ines", role: "INSTRUCTOR" as const, email: "ines@example.test", name: "Ines Instructor" };
const IVAN = { uid: "ivan", role: "INSTRUCTOR" as const, email: "ivan@example.test", name: "Ivan Instructor" };
const DAY = 86_400_000;
const MEET = "https://meet.google.com/abc-defg-hij";

let db: FakeDb;
let mail: ReturnType<typeof installResendMock>;

beforeEach(() => {
  db = createFakeDb();
  lib.__setDbForTests(db);
  mail = installResendMock();
});
afterEach(() => mail.restore());

const pub = (over: Record<string, unknown> = {}) => ({
  title: "Prompting for managers",
  subtitle: "A practical hour",
  startsAt: new Date(Date.now() + 10 * DAY).toISOString(),
  timezone: "America/New_York",
  durationMinutes: 60,
  registrationStatus: "open",
  webinarStatus: "scheduled",
  capacity: null,
  agenda: [],
  hostName: "Ines Instructor",
  hostTitle: "Coach",
  hostBio: "Ines coaches managers on AI.",
  about: "How to get useful answers from AI tools.",
  outcomes: ["Write a clear prompt"],
  ...over,
});
const save = (actor: any, eventId: string, over: Record<string, unknown> = {}, priv: Record<string, unknown> = { meetUrl: MEET }) =>
  admin.saveWebinar({ eventId, public: pub(over), private: priv }, actor);
const stored = (id: string) => db.raw("webinars", id) as any;

const registerBody = (eventId: string) => ({
  eventId,
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  organization: "Org",
  sector: "University / Academia",
  country: "UK",
  marketingOptIn: false,
  formStartedAt: Date.now() - 10_000,
  website: "",
  attribution: {},
});
async function register(eventId: string) {
  const res = mockRes();
  await handler(mockReq({ method: "POST", query: { action: "register" }, body: registerBody(eventId) }), res);
  return res;
}

// ── ownership ────────────────────────────────────────────────────────────────

test("an instructor's new webinar is a private draft that they own", async () => {
  const r = await save(INES, "prompting-abcd");
  assert.equal(r.status, 200);
  const doc = stored("prompting-abcd");
  assert.equal(doc.ownerId, "ines");
  assert.equal(doc.approval, "draft");
  assert.equal(doc.hostName, "Ines Instructor");
  assert.equal((db.raw("webinarPrivate", "prompting-abcd") as any).ownerEmail, "ines@example.test");
});

test("an instructor cannot hand themselves approval or someone else's ownership", async () => {
  await admin.saveWebinar(
    { eventId: "sneaky-1", public: { ...pub(), approval: "approved", ownerId: "ivan" }, private: { meetUrl: MEET, ownerEmail: "ivan@example.test" } },
    INES
  );
  const doc = stored("sneaky-1");
  assert.equal(doc.approval, "draft");
  assert.equal(doc.ownerId, "ines");
  assert.equal((db.raw("webinarPrivate", "sneaky-1") as any).ownerEmail, "ines@example.test");
});

test("an instructor cannot read, change or email another person's webinar, and it looks like it does not exist", async () => {
  await save(IVAN, "ivans-webinar");
  for (const call of [
    () => admin.getWebinar({ eventId: "ivans-webinar" }, INES),
    () => save(INES, "ivans-webinar", { title: "Hijacked" }),
    () => admin.submitWebinar({ eventId: "ivans-webinar" }, INES),
    () => admin.rescheduleReminders({ eventId: "ivans-webinar" }, INES),
    () => admin.broadcast({ eventId: "ivans-webinar", template: "preview", dryRun: true }, INES),
    () => admin.sendCustom({ eventId: "ivans-webinar", subject: "Hi", message: "Hi", audience: "registrants", dryRun: true }, INES),
    () => admin.refreshDelivery({ eventId: "ivans-webinar" }, INES),
    () => admin.markAttended({ eventId: "ivans-webinar", emails: ["ada@example.com"] }, INES),
  ]) {
    assert.equal((await call()).status, 404);
  }
  assert.equal(stored("ivans-webinar").title, "Prompting for managers");
});

test("an instructor cannot touch a webinar that predates instructors (no owner)", async () => {
  db.seed("webinars", "original", { title: "Original", startsAt: null, timezone: "UTC", registrationStatus: "waitlist", webinarStatus: "scheduled" });
  assert.equal((await admin.getWebinar({ eventId: "original" }, INES)).status, 404);
  assert.equal((await save(INES, "original")).status, 404);
});

test("the list shows an instructor only their own webinars, and an admin everything", async () => {
  await save(INES, "ines-one");
  await save(IVAN, "ivan-one");
  db.seed("webinars", "original", { title: "Original", startsAt: null, timezone: "UTC" });
  const mine = (await admin.listWebinars({}, INES)).body.events as any[];
  assert.deepEqual(mine.map((e) => e.id), ["ines-one"]);
  const all = (await admin.listWebinars({}, ADMIN)).body.events as any[];
  assert.deepEqual(all.map((e) => e.id).sort(), ["ines-one", "ivan-one", "original"]);
  assert.equal(all.find((e) => e.id === "original").approval, "approved");
});

// ── approval ─────────────────────────────────────────────────────────────────

test("submitting needs a complete webinar, then waits for approval and tells the admin", async () => {
  await save(INES, "incomplete", { hostBio: "", about: "" });
  const bad = await admin.submitWebinar({ eventId: "incomplete" }, INES);
  assert.equal(bad.status, 400);
  assert.ok((bad.body.problems as string[]).length >= 2);
  assert.equal(stored("incomplete").approval, "draft");

  await save(INES, "ready");
  const ok = await admin.submitWebinar({ eventId: "ready" }, INES);
  assert.equal(ok.status, 200);
  assert.equal(stored("ready").approval, "pending");
  assert.ok(mail.sends().some((s) => [].concat(s.body.to).includes("boss@example.test")));
  assert.equal((await admin.submitWebinar({ eventId: "ready" }, INES)).status, 409);
});

test("editing a webinar that is waiting for approval sends it back to draft", async () => {
  await save(INES, "ready");
  await admin.submitWebinar({ eventId: "ready" }, INES);
  await save(INES, "ready", { about: "Changed after submitting." });
  assert.equal(stored("ready").approval, "draft");
});

test("only an admin can approve or decline, and a decline needs a note", async () => {
  await save(INES, "ready");
  await admin.submitWebinar({ eventId: "ready" }, INES);
  assert.equal((await admin.reviewWebinar({ eventId: "ready", decision: "approve" }, INES)).status, 403);
  assert.equal(stored("ready").approval, "pending");
  assert.equal((await admin.reviewWebinar({ eventId: "ready", decision: "decline", note: "" }, ADMIN)).status, 400);

  const declined = await admin.reviewWebinar({ eventId: "ready", decision: "decline", note: "Add a clearer description" }, ADMIN);
  assert.equal(declined.status, 200);
  assert.equal(stored("ready").approval, "declined");
  assert.equal(stored("ready").reviewNote, "Add a clearer description");
  assert.ok(mail.sends().some((s) => [].concat(s.body.to).includes("ines@example.test") && /Add a clearer description/.test(s.body.text)));

  // fix and resubmit, then approve
  assert.equal((await admin.submitWebinar({ eventId: "ready" }, INES)).status, 200);
  assert.equal((await admin.reviewWebinar({ eventId: "ready", decision: "approve" }, ADMIN)).status, 200);
  assert.equal(stored("ready").approval, "approved");
  assert.equal(stored("ready").reviewNote, "");
});

test("review only applies to a webinar that is waiting", async () => {
  await save(INES, "draft-one");
  assert.equal((await admin.reviewWebinar({ eventId: "draft-one", decision: "approve" }, ADMIN)).status, 409);
});

// ── registration is private until approved ───────────────────────────────────

test("nobody can register for a draft, pending or declined webinar; approval opens it", async () => {
  await save(INES, "ready");
  assert.equal((await register("ready")).statusCode, 404);
  await admin.submitWebinar({ eventId: "ready" }, INES);
  assert.equal((await register("ready")).statusCode, 404);
  await admin.reviewWebinar({ eventId: "ready", decision: "decline", note: "Fix it" }, ADMIN);
  assert.equal((await register("ready")).statusCode, 404);
  await admin.submitWebinar({ eventId: "ready" }, INES);
  await admin.reviewWebinar({ eventId: "ready", decision: "approve" }, ADMIN);
  assert.equal((await register("ready")).statusCode, 200);
});

test("webinars that predate instructors (no approval field) still take registrations", async () => {
  db.seed("webinars", "original", { title: "Original", startsAt: new Date(Date.now() + 10 * DAY).toISOString(), timezone: "UTC", durationMinutes: 60, registrationStatus: "open", webinarStatus: "scheduled", capacity: null });
  db.seed("webinarPrivate", "original", { meetUrl: MEET });
  assert.equal((await register("original")).statusCode, 200);
});

// ── instructors see their own registrants only ───────────────────────────────

test("an instructor sees the registrants of their own webinar", async () => {
  await save(INES, "ready");
  await admin.submitWebinar({ eventId: "ready" }, INES);
  await admin.reviewWebinar({ eventId: "ready", decision: "approve" }, ADMIN);
  await register("ready");
  const r = await admin.getWebinar({ eventId: "ready" }, INES);
  assert.equal(r.status, 200);
  assert.equal((r.body.registrations as any[]).length, 1);
});

// ── instructor email limits, host sign-off and reply-to ──────────────────────

test("instructors cannot send the promotional follow-up or promotional custom emails", async () => {
  await save(INES, "ines-one");
  assert.equal((await admin.broadcast({ eventId: "ines-one", template: "followup-pathways", dryRun: true }, INES)).status, 403);
  assert.equal((await admin.sendCustom({ eventId: "ines-one", subject: "Hi", message: "Hello", audience: "promotional", dryRun: true }, INES)).status, 403);
  assert.equal((await admin.broadcast({ eventId: "ines-one", template: "preview", dryRun: true }, INES)).status, 200);
});

test("emails for an instructor's webinar are signed by the host and replies go to the host", async () => {
  await save(INES, "ready");
  await admin.submitWebinar({ eventId: "ready" }, INES);
  await admin.reviewWebinar({ eventId: "ready", decision: "approve" }, ADMIN);
  await register("ready");
  const confirmation = mail.sends().find((s) => s.body.to && [].concat(s.body.to).includes("ada@example.com"));
  assert.ok(confirmation, "a confirmation email was sent");
  assert.match(confirmation!.body.text, /Ines Instructor/);
  assert.doesNotMatch(confirmation!.body.text, /Ekpe Okorafor/);
  assert.equal(confirmation!.body.reply_to ?? confirmation!.body.replyTo, "ines@example.test");
});

test("the original webinar's emails are still signed by Prof. Ekpe Okorafor", async () => {
  db.seed("webinars", "original", { title: "Original", startsAt: new Date(Date.now() + 10 * DAY).toISOString(), timezone: "UTC", durationMinutes: 60, registrationStatus: "open", webinarStatus: "scheduled", capacity: null });
  db.seed("webinarPrivate", "original", { meetUrl: MEET });
  await register("original");
  const confirmation = mail.sends().find((s) => [].concat(s.body.to).includes("ada@example.com"));
  assert.match(confirmation!.body.text, /Prof\. Ekpe Okorafor/);
});

// ── featured webinar ─────────────────────────────────────────────────────────

test("only an admin can feature a webinar, and only an approved one", async () => {
  await save(INES, "ready");
  assert.equal((await admin.saveFeatured({ eventId: "ready" }, INES)).status, 403);
  assert.equal((await admin.saveFeatured({ eventId: "ready" }, ADMIN)).status, 409);
  assert.equal((await admin.saveFeatured({ eventId: "missing-one" }, ADMIN)).status, 404);
  await admin.submitWebinar({ eventId: "ready" }, INES);
  await admin.reviewWebinar({ eventId: "ready", decision: "approve" }, ADMIN);
  assert.equal((await admin.saveFeatured({ eventId: "ready" }, ADMIN)).status, 200);
  assert.equal((db.raw("siteSettings", "webinar") as any).featuredEventId, "ready");
  assert.equal((await admin.listWebinars({}, ADMIN)).body.featuredEventId, "ready");
  assert.equal((await admin.saveFeatured({ eventId: null }, ADMIN)).status, 200);
  assert.equal((db.raw("siteSettings", "webinar") as any).featuredEventId, null);
  assert.equal((await admin.saveFeatured({ eventId: "Bad Id!" }, ADMIN)).status, 400);
});

// ── host field validation ────────────────────────────────────────────────────

test("host photo must be https, and over-long or malformed host fields are rejected", async () => {
  assert.equal((await save(INES, "bad-photo", { hostPhoto: "http://example.test/a.jpg" })).status, 400);
  assert.equal((await save(INES, "long-bio", { hostBio: "x".repeat(1300) })).status, 400);
  assert.equal((await save(INES, "many", { outcomes: Array.from({ length: 8 }, (_, i) => `o${i}`) })).status, 400);
  assert.equal((await save(INES, "good-photo", { hostPhoto: "https://example.test/a.jpg" })).status, 200);
});

// ── who counts as staff, and what instructors may call ───────────────────────

test("staffActor: admin email and ADMIN role are admins, INSTRUCTOR is an instructor, everyone else is out", () => {
  assert.equal(staffActor({ uid: "a", email: "boss@example.test" }, undefined, undefined, "boss@example.test")?.role, "ADMIN");
  assert.equal(staffActor({ uid: "b", email: "b@x.test" }, "ADMIN", "B", "boss@example.test")?.role, "ADMIN");
  assert.equal(staffActor({ uid: "c", email: "c@x.test" }, "INSTRUCTOR", "C", "boss@example.test")?.role, "INSTRUCTOR");
  assert.equal(staffActor({ uid: "d", email: "d@x.test" }, "STUDENT", "D", "boss@example.test"), null);
  assert.equal(staffActor({ uid: "e", email: "e@x.test" }, undefined, undefined, "boss@example.test"), null);
  // an unset ADMIN_EMAIL must never match a missing email
  assert.equal(staffActor({ uid: "f" }, undefined, undefined, undefined), null);
});

test("instructors may call only the webinar resources, never admin ones", () => {
  const src = readFileSync(new URL("../api/admin.ts", import.meta.url), "utf8");
  const resources = new Set([...src.matchAll(/resource === "([a-z-]+)"/g)].map((m) => m[1]));
  for (const key of [...src.matchAll(/^\s*"([a-z-]+)":\s*[a-zA-Z]+,?$/gm)].map((m) => m[1])) resources.add(key);
  for (const r of ["create-user", "update-user-role", "delete-user", "invite-instructor", "webinar-review", "webinar-featured-save", "course-publish", "course-sales-save"]) {
    assert.ok(!access.INSTRUCTOR_RESOURCES.has(r), `${r} must stay admin-only`);
  }
  for (const r of access.INSTRUCTOR_RESOURCES) assert.match(r, /^webinar-/, `${r} is a webinar resource`);
  assert.ok(src.includes("INSTRUCTOR_RESOURCES.has(resource)"), "admin.ts must enforce the allowlist");
  assert.ok(resources.size > 5);
});

// ── database rules ───────────────────────────────────────────────────────────

test("firestore rules keep unapproved webinars private and site settings read-only", () => {
  const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  assert.match(rules, /match \/webinars\/\{eventId\}\s*\{\s*allow read: if resource\.data\.get\('approval', 'approved'\) == 'approved';\s*allow write: if false;/);
  assert.match(rules, /match \/siteSettings\/\{docId\}\s*\{\s*allow read: if true;\s*allow write: if false;/);
});

// ── inviting an instructor ───────────────────────────────────────────────────

function inviteHarness(existing?: { uid: string; role?: string }) {
  const sent: any[] = [];
  const created: any[] = [];
  const users = new Map<string, any>(existing ? [[existing.uid, { role: existing.role }]] : []);
  const deps: any = {
    auth: {
      getUserByEmail: async (email: string) => {
        if (existing && email === "ines@example.test") return { uid: existing.uid, displayName: "Ines" };
        throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      },
      createUser: async (p: any) => {
        created.push(p);
        return { uid: "new-uid" };
      },
      generatePasswordResetLink: async () => "https://example.test/reset?x=1",
    },
    db: {
      collection: () => ({
        doc: (id: string) => ({
          get: async () => ({ exists: users.has(id), data: () => users.get(id) }),
          set: async (d: any) => void users.set(id, d),
          update: async (d: any) => void users.set(id, { ...users.get(id), ...d }),
        }),
      }),
    },
    send: async (to: string, subject: string, text: string, html: string) => (sent.push({ to, subject, text, html }), true),
    siteUrl: "https://www.mylearninglaunchpad.com",
    stamp: () => "ts",
  };
  return { deps, sent, created, users };
}

test("inviting a new person creates an account without a password and emails a setup link", async () => {
  const h = inviteHarness();
  const r = await inviteInstructor(h.deps, { email: " Ines@Example.test ", displayName: "Ines" });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, true);
  assert.equal(h.users.get("new-uid").role, "INSTRUCTOR");
  assert.equal(h.created[0].password, undefined);
  assert.match(h.sent[0].text, /reset\?x=1/);
});

test("inviting an existing learner upgrades them; an existing admin is never lowered", async () => {
  const student = inviteHarness({ uid: "u1", role: "STUDENT" });
  assert.equal((await inviteInstructor(student.deps, { email: "ines@example.test", displayName: "Ines" })).body.role, "INSTRUCTOR");
  assert.equal(student.users.get("u1").role, "INSTRUCTOR");
  assert.equal(student.created.length, 0);

  const boss = inviteHarness({ uid: "u2", role: "ADMIN" });
  assert.equal((await inviteInstructor(boss.deps, { email: "ines@example.test", displayName: "Ines" })).body.role, "ADMIN");
  assert.equal(boss.users.get("u2").role, "ADMIN");
});

test("inviting rejects a bad email or missing name", async () => {
  const h = inviteHarness();
  assert.equal((await inviteInstructor(h.deps, { email: "nope", displayName: "X" })).status, 400);
  assert.equal((await inviteInstructor(h.deps, { email: "a@b.test", displayName: "  " })).status, 400);
  assert.equal(h.sent.length, 0);
});
