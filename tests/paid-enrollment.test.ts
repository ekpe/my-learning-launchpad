import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFakeDb } from "./helpers/fake-firestore.ts";

process.env.FIREBASE_PROJECT_ID = "test-project";

const { grantPaidEnrollment, planCheckout, isSafeId } = await import("../api/_lib/paid-enrollment.ts");

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const ts = (iso: string) => ({ toDate: () => new Date(iso) });

const PAID = "ai-strategy-intensive";
const withCourses = () => {
  const db = createFakeDb();
  db.seed("courses", PAID, { title: "AI Strategy Intensive", price: 199, isFree: false });
  db.seed("courses", "free-one", { title: "Free", isFree: true });
  db.seed("courses", "no-price", { title: "Broken", isFree: false });
  return db;
};

// ── the success page can be opened again without wiping progress ─────────────

test("first payment creates the enrolment with a fresh starting state and the payment id", async () => {
  const db = withCourses();
  const out = await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" });
  assert.deepEqual(out, { created: true });
  const e = db.raw("enrollments", `u1_${PAID}`)!;
  assert.equal(e.status, "ENROLLED");
  assert.equal(e.progress, 0);
  assert.equal(e.paymentId, "cs_1");
  assert.equal(e.userId, "u1");
  assert.equal(e.courseId, PAID);
  assert.ok(e.enrolledAt, "has an enrolment time");
});

test("running it again for a learner part-way through leaves their progress and status alone", async () => {
  const db = withCourses();
  db.seed("enrollments", `u1_${PAID}`, {
    userId: "u1", courseId: PAID, status: "ENROLLED", progress: 60, completedLessons: ["0_0", "0_1", "1_0"],
    enrolledAt: ts("2026-10-01T00:00:00Z"), paymentId: "cs_1",
  });
  const out = await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" });
  assert.deepEqual(out, { created: false });
  const e = db.raw("enrollments", `u1_${PAID}`)!;
  assert.equal(e.progress, 60);
  assert.deepEqual(e.completedLessons, ["0_0", "0_1", "1_0"]);
  assert.equal(e.enrolledAt.toDate().toISOString(), "2026-10-01T00:00:00.000Z");
});

test("a learner who has COMPLETED the course stays completed when the success link is reopened", async () => {
  const db = withCourses();
  db.seed("enrollments", `u1_${PAID}`, { userId: "u1", courseId: PAID, status: "COMPLETED", progress: 100, completedLessons: ["0_0"], paymentId: "cs_1" });
  await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" });
  await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" });
  const e = db.raw("enrollments", `u1_${PAID}`)!;
  assert.equal(e.status, "COMPLETED");
  assert.equal(e.progress, 100);
});

test("the webhook and the success page both running does not reset the learner after they have started", async () => {
  const db = withCourses();
  await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" }); // webhook
  db.patch("enrollments", `u1_${PAID}`, { progress: 25, completedLessons: ["0_0"] }); // learner starts
  const late = await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" }); // success page, later
  assert.equal(late.created, false);
  assert.equal(db.raw("enrollments", `u1_${PAID}`)!.progress, 25);
});

test("an existing enrolment without a payment id gets the id recorded, nothing else changes", async () => {
  const db = withCourses();
  db.seed("enrollments", `u1_${PAID}`, { userId: "u1", courseId: PAID, status: "ENROLLED", progress: 10 });
  await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_9" });
  const e = db.raw("enrollments", `u1_${PAID}`)!;
  assert.equal(e.paymentId, "cs_9");
  assert.equal(e.progress, 10);
});

test("a different learner's enrolment is never touched", async () => {
  const db = withCourses();
  db.seed("enrollments", `u2_${PAID}`, { userId: "u2", courseId: PAID, status: "COMPLETED", progress: 100 });
  await grantPaidEnrollment(db, { userId: "u1", courseId: PAID, sessionId: "cs_1" });
  assert.equal(db.raw("enrollments", `u2_${PAID}`)!.status, "COMPLETED");
  assert.ok(db.raw("enrollments", `u1_${PAID}`));
});

// ── no paying twice ──────────────────────────────────────────────────────────

test("checkout for a paid course uses the price and title from the database, in cents", async () => {
  const plan = await planCheckout(withCourses(), PAID, "u1");
  assert.deepEqual(plan, { ok: true, title: "AI Strategy Intensive", unitAmount: 19900 });
});

test("an already-enrolled learner is refused before Stripe, with a code the page can act on", async () => {
  const db = withCourses();
  db.seed("enrollments", `u1_${PAID}`, { userId: "u1", courseId: PAID, status: "ENROLLED", progress: 0 });
  const plan = await planCheckout(db, PAID, "u1");
  assert.equal(plan.ok, false);
  if (!plan.ok) {
    assert.equal(plan.status, 409);
    assert.equal(plan.body.code, "ALREADY_ENROLLED");
  }
});

test("an enrolment of someone else, or in another course, does not block checkout", async () => {
  const db = withCourses();
  db.seed("enrollments", `u2_${PAID}`, { userId: "u2", courseId: PAID, status: "ENROLLED" });
  db.seed("enrollments", "u1_other-course", { userId: "u1", courseId: "other-course", status: "ENROLLED" });
  assert.equal((await planCheckout(db, PAID, "u1")).ok, true);
});

test("checkout refuses free courses, missing courses, bad prices and bad input", async () => {
  const db = withCourses();
  assert.equal((await planCheckout(db, "free-one", "u1") as any).status, 400);
  assert.equal((await planCheckout(db, "ghost", "u1") as any).status, 404);
  assert.equal((await planCheckout(db, "no-price", "u1") as any).status, 500);
  assert.equal((await planCheckout(db, undefined, "u1") as any).status, 400);
  assert.equal((await planCheckout(db, PAID, undefined) as any).status, 400);
  for (const bad of ["a/b", "../x", "x y", "", 5, {}, "x".repeat(200)]) {
    const p = await planCheckout(db, bad, "u1");
    assert.equal(p.ok, false, `course ${String(bad)}`);
    const q = await planCheckout(db, PAID, bad);
    assert.equal(q.ok, false, `user ${String(bad)}`);
  }
});

test("ids that could break out of a document path are rejected", () => {
  assert.equal(isSafeId("abc_DEF-123"), true);
  for (const bad of ["a/b", "..", "a b", "", "x".repeat(129), 1, null, undefined]) assert.equal(isSafeId(bad as any), false);
});

// ── wiring guards ────────────────────────────────────────────────────────────

test("both payment paths go through the shared safe enrolment, and the page handles 'already enrolled'", () => {
  for (const file of ["../api/stripe-webhook.ts", "../api/verify-enrollment.ts"]) {
    const src = read(file);
    assert.match(src, /grantPaidEnrollment/);
    assert.doesNotMatch(src, /progress:\s*0/, `${file} must not write a starting state itself`);
  }
  assert.match(read("../api/create-checkout-session.ts"), /planCheckout/);
  assert.match(read("../src/components/CourseDetail.tsx"), /ALREADY_ENROLLED/);
});
