/**
 * Public verification of a certificate. The certificates collection is private (owner and instructors only), so
 * verification goes through the server, which returns ONLY what a verifier needs: the holder's name, the course,
 * the issue date and the certificate id. It never returns the user id, email or any other field.
 */

/** Certificate ids look like CERT_<uid>_<courseId>. Anything else is rejected before the database is touched. */
export const CERT_ID_RE = /^CERT_[A-Za-z0-9_-]{1,200}$/;

export interface PublicCertificate {
  certificateId: string;
  name: string;
  courseTitle: string;
  /** ISO timestamp, or null if the record has none. */
  issuedAt: string | null;
}

type Db = any;

export function publicCertificate(id: string, data: any): PublicCertificate {
  const issued = data?.issuedAt && typeof data.issuedAt.toDate === "function" ? data.issuedAt.toDate() : null;
  return {
    certificateId: id,
    name: typeof data?.userName === "string" ? data.userName : "",
    courseTitle: typeof data?.courseTitle === "string" ? data.courseTitle : "",
    issuedAt: issued && !Number.isNaN(issued.getTime()) ? issued.toISOString() : null,
  };
}

export async function lookupCertificate(db: Db, rawId: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!CERT_ID_RE.test(id)) return { status: 400, body: { valid: false, error: "Invalid certificate id." } };
  const snap = await db.collection("certificates").doc(id).get();
  if (!snap.exists) return { status: 404, body: { valid: false } };
  const cert = publicCertificate(id, snap.data());
  if (!cert.name || !cert.courseTitle) return { status: 404, body: { valid: false } };
  return { status: 200, body: { valid: true, ...cert } };
}
