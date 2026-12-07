import { FieldValue } from "./firebase-admin.js";
import { isOpenForEnrolment } from "./course-sales.js";

/** Ids become Firestore document ids, so keep them to a plain, slash-free shape. */
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const isSafeId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);

interface DbLike {
  collection(name: string): { doc(id: string): any };
  runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T>;
}

export const enrollmentId = (userId: string, courseId: string) => `${userId}_${courseId}`;

/**
 * Records a paid enrolment, once.
 *
 * Both the Stripe webhook and the payment-success page call this, and the success page can be opened again at any
 * time (a browser tab, a bookmark, the link in a history list). Writing the starting state unconditionally would
 * put a learner who is part-way through, or finished, back to 0% and "enrolled". So an existing enrolment is never
 * touched, apart from recording the payment id on it if it has none.
 */
export async function grantPaidEnrollment(
  db: DbLike,
  input: { userId: string; courseId: string; sessionId: string }
): Promise<{ created: boolean }> {
  const ref = db.collection("enrollments").doc(enrollmentId(input.userId, input.courseId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      if (!snap.data()?.paymentId) tx.set(ref, { paymentId: input.sessionId }, { merge: true });
      return { created: false };
    }
    tx.set(ref, {
      userId: input.userId,
      courseId: input.courseId,
      status: "ENROLLED",
      enrolledAt: FieldValue.serverTimestamp(),
      progress: 0,
      paymentId: input.sessionId,
    });
    return { created: true };
  });
}

export type CheckoutPlan =
  | { ok: true; title: string; unitAmount: number }
  | { ok: false; status: number; body: { error: string; code?: string } };

/**
 * Decides whether a checkout may start, and for how much. The price and title come from the database, never from the
 * browser. A learner who is already enrolled is turned away before Stripe is involved, so they cannot pay twice.
 */
export async function planCheckout(db: DbLike, courseId: unknown, userId: unknown): Promise<CheckoutPlan> {
  if (!courseId || !userId) return { ok: false, status: 400, body: { error: "Missing required fields" } };
  if (!isSafeId(courseId) || !isSafeId(userId)) return { ok: false, status: 400, body: { error: "Invalid course or user" } };

  const courseSnap = await db.collection("courses").doc(courseId).get();
  if (!courseSnap.exists) return { ok: false, status: 404, body: { error: "Course not found" } };
  const course = courseSnap.data() as Record<string, any>;

  if (course.isFree) {
    return { ok: false, status: 400, body: { error: "This course is free — enroll directly, no checkout needed" } };
  }

  const price = Number(course.price);
  if (!Number.isFinite(price) || price <= 0) {
    return { ok: false, status: 500, body: { error: "Course does not have a valid price configured" } };
  }

  const existing = await db.collection("enrollments").doc(enrollmentId(userId, courseId)).get();
  if (existing.exists) {
    return {
      ok: false,
      status: 409,
      body: { error: "You are already enrolled in this course.", code: "ALREADY_ENROLLED" },
    };
  }

  // Checked after "already enrolled", so a learner who has the course is sent to it rather than told to wait.
  if (!isOpenForEnrolment({ ...course, id: courseId })) {
    return {
      ok: false,
      status: 409,
      body: { error: "This course is coming soon and cannot be purchased yet.", code: "COMING_SOON" },
    };
  }

  return { ok: true, title: course.title || "Course", unitAmount: Math.round(price * 100) };
}
