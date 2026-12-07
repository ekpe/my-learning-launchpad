import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFakeDb } from "./helpers/fake-firestore.ts";

process.env.FIREBASE_PROJECT_ID = "test-project";

const { isOpenForEnrolment } = await import("../api/_lib/course-sales.ts");
const { planCheckout } = await import("../api/_lib/paid-enrollment.ts");
const { handleCourseAdminOp, syncCourseList } = await import("../api/_lib/course-admin.ts");
const { courses } = await import("../src/data/courses.ts");

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const stamp = () => "now";
const paid = courses.filter((c) => !c.isFree);
const seeded = () => {
  const db = createFakeDb();
  for (const c of courses) db.seed("courses", c.id, JSON.parse(JSON.stringify(c)));
  return db;
};
const setSales = (db: any, body: unknown) => handleCourseAdminOp(db, { method: "POST", resource: "course-sales-save", body }, stamp);

test("with nothing recorded, only the $199 course is open; the other paid courses are coming soon; free is open", () => {
  assert.deepEqual(paid.filter(isOpenForEnrolment).map((c) => c.id), ["ai-strategy-intensive"]);
  assert.equal(paid.length, 4);
  for (const c of courses.filter((c) => c.isFree)) assert.equal(isOpenForEnrolment(c), true, c.id);
  assert.equal(isOpenForEnrolment({ id: "brand-new-paid-course", isFree: false }), false, "new paid courses start closed");
});

test("the recorded switch always wins, in both directions", () => {
  assert.equal(isOpenForEnrolment({ id: "leading-agentic-ai", salesOpen: true }), true);
  assert.equal(isOpenForEnrolment({ id: "ai-strategy-intensive", salesOpen: false }), false);
  assert.equal(isOpenForEnrolment({ id: "leading-agentic-ai", salesOpen: "true" }), false, "only a real boolean counts");
});

test("checkout is refused for a coming-soon course and allowed for the open one", async () => {
  const db = seeded();
  assert.equal((await planCheckout(db, "ai-strategy-intensive", "u1")).ok, true);
  for (const id of ["ai-strategy-certification", "enterprise-ai-implementation", "leading-agentic-ai"]) {
    const plan = (await planCheckout(db, id, "u1")) as any;
    assert.equal(plan.ok, false, id);
    assert.equal(plan.status, 409);
    assert.equal(plan.body.code, "COMING_SOON");
  }
});

test("a learner already enrolled in a closed course is told they are enrolled, not to wait", async () => {
  const db = seeded();
  db.seed("enrollments", "u1_leading-agentic-ai", { userId: "u1", courseId: "leading-agentic-ai", status: "ENROLLED" });
  const plan = (await planCheckout(db, "leading-agentic-ai", "u1")) as any;
  assert.equal(plan.body.code, "ALREADY_ENROLLED");
});

test("the admin switch opens and closes sales and changes nothing else on the course", async () => {
  const db = seeded();
  const before = db.raw("courses", "leading-agentic-ai")!;
  assert.equal((await setSales(db, { courseId: "leading-agentic-ai", open: true }))!.status, 200);
  assert.equal((await planCheckout(db, "leading-agentic-ai", "u1")).ok, true);
  const after = db.raw("courses", "leading-agentic-ai")!;
  assert.deepEqual({ ...after, salesOpen: undefined, updatedAt: undefined }, { ...before, salesOpen: undefined, updatedAt: undefined });

  await setSales(db, { courseId: "ai-strategy-intensive", open: false });
  assert.equal(((await planCheckout(db, "ai-strategy-intensive", "u1")) as any).body.code, "COMING_SOON");
});

test("the admin switch rejects bad input, unknown courses and free courses", async () => {
  const db = seeded();
  assert.equal((await setSales(db, { courseId: "leading-agentic-ai", open: "yes" }))!.status, 400);
  assert.equal((await setSales(db, { open: true }))!.status, 400);
  assert.equal((await setSales(db, { courseId: "a/b", open: true }))!.status, 400);
  assert.equal((await setSales(db, { courseId: "ghost", open: true }))!.status, 404);
  assert.equal((await setSales(db, { courseId: "ai-strategy-leaders", open: false }))!.status, 400);
  assert.equal(db.raw("courses", "ghost"), undefined, "never creates a course");
});

test("Sync Static Data does not undo the admin's choice", async () => {
  const db = seeded();
  await setSales(db, { courseId: "leading-agentic-ai", open: true });
  await setSales(db, { courseId: "ai-strategy-intensive", open: false });
  await syncCourseList(db, JSON.parse(JSON.stringify(paid)), stamp);
  assert.equal(db.raw("courses", "leading-agentic-ai")!.salesOpen, true);
  assert.equal(db.raw("courses", "ai-strategy-intensive")!.salesOpen, false);
});

test("the card, course page and admin screen all use the same rule", () => {
  for (const f of ["../src/components/Courses.tsx", "../src/components/CourseDetail.tsx", "../src/components/AdminDashboard.tsx"]) {
    assert.match(read(f), /isOpenForEnrolment/, f);
  }
});
