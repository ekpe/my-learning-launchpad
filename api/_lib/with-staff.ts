import type { VercelRequest, VercelResponse } from "@vercel/node";
import { auth, db, adminInitError } from "./firebase-admin.js";
import type { Actor } from "./webinar-access.js";

/**
 * Like withAdmin, but also lets INSTRUCTORS through, telling the handler who they are. The handler MUST then limit
 * instructors to INSTRUCTOR_RESOURCES (see webinar-access.ts); api/admin.ts does that before routing anything.
 */
export type StaffHandler = (req: VercelRequest, res: VercelResponse, actor: Actor) => Promise<void | VercelResponse>;

/** Decides the caller's staff role from a verified token and the user's stored role. Null = not staff. */
export function staffActor(
  decoded: { uid: string; email?: string; name?: string },
  storedRole: unknown,
  storedName: unknown,
  adminEmail: string | undefined = process.env.ADMIN_EMAIL
): Actor | null {
  const name = (typeof storedName === "string" && storedName) || decoded.name || undefined;
  if (adminEmail && decoded.email === adminEmail) return { uid: decoded.uid, role: "ADMIN", email: decoded.email, name };
  if (storedRole === "ADMIN" || storedRole === "INSTRUCTOR") return { uid: decoded.uid, role: storedRole, email: decoded.email, name };
  return null;
}

export function withStaff(handler: StaffHandler) {
  return async (req: VercelRequest, res: VercelResponse) => {
    if (adminInitError) {
      return res.status(503).json({
        error: "Server configuration error",
        details: adminInitError,
        hint: "Set FIREBASE_SERVICE_ACCOUNT_KEY in Vercel → Project Settings → Environment Variables",
      });
    }
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) return res.status(401).json({ error: "Unauthorized: missing Bearer token" });

    let decoded: Awaited<ReturnType<typeof auth.verifyIdToken>>;
    try {
      decoded = await auth.verifyIdToken(authHeader.split("Bearer ")[1]);
    } catch (err: any) {
      return res.status(401).json({ error: `Invalid token: ${err.message}` });
    }

    try {
      const adminEmail = process.env.ADMIN_EMAIL;
      const fast = adminEmail && decoded.email === adminEmail;
      const userDoc = fast ? null : await db.collection("users").doc(decoded.uid).get();
      const actor = staffActor(decoded, userDoc?.data()?.role, userDoc?.data()?.displayName);
      if (!actor) return res.status(403).json({ error: "Forbidden: Admin access required" });
      return handler(req, res, actor);
    } catch (err: any) {
      return res.status(500).json({ error: `DB error: ${err.message}` });
    }
  };
}
