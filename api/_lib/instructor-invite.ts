import { EMAIL_RE } from "./webinar-shared.js";

type Db = any;
interface AuthLike {
  getUserByEmail(email: string): Promise<{ uid: string; displayName?: string | null }>;
  createUser(props: { email: string; displayName: string; password?: string }): Promise<{ uid: string }>;
  generatePasswordResetLink(email: string, settings?: { url: string }): Promise<string>;
}

export interface InviteDeps {
  auth: AuthLike;
  db: Db;
  /** Sends one email; true when it was accepted for delivery. */
  send: (to: string, subject: string, text: string, html: string) => Promise<boolean>;
  siteUrl: string;
  stamp: () => unknown;
}

type Out = { status: number; body: Record<string, unknown> };
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Onboards an instructor: finds or creates their account, gives it the INSTRUCTOR role (never lowering an admin),
 * and emails them how to get started. A new account gets a link to choose its own password; nobody ever sees or
 * sets another person's password.
 */
export async function inviteInstructor(deps: InviteDeps, body: { email?: unknown; displayName?: unknown }): Promise<Out> {
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const displayName = typeof body?.displayName === "string" ? body.displayName.trim().slice(0, 80) : "";
  if (!EMAIL_RE.test(email)) return { status: 400, body: { error: "Enter a valid email address." } };
  if (!displayName) return { status: 400, body: { error: "Enter the instructor's name." } };

  let uid: string;
  let created = false;
  let name = displayName;
  try {
    const u = await deps.auth.getUserByEmail(email);
    uid = u.uid;
    name = u.displayName || displayName;
  } catch (e: any) {
    if (e?.code !== "auth/user-not-found") return { status: 500, body: { error: e?.message ?? "Could not look up that account." } };
    const u = await deps.auth.createUser({ email, displayName });
    uid = u.uid;
    created = true;
  }

  const ref = deps.db.collection("users").doc(uid);
  const snap = await ref.get();
  let role = "INSTRUCTOR";
  if (snap.exists) {
    const current = snap.data()?.role;
    if (current === "ADMIN") role = "ADMIN"; // never lower an admin
    else await ref.update({ role: "INSTRUCTOR" });
  } else {
    await ref.set({ uid, email, displayName: name, role: "INSTRUCTOR", createdAt: deps.stamp() });
  }

  let setupLink: string | null = null;
  if (created) {
    try {
      setupLink = await deps.auth.generatePasswordResetLink(email, { url: `${deps.siteUrl}/instructor` });
    } catch {
      setupLink = null;
    }
  }

  const signIn = `${deps.siteUrl}/instructor`;
  const text =
    `Hi ${name},\n\nYou've been invited to run webinars on MyLearningLaunchpad.\n\n` +
    (setupLink ? `1. Choose your password: ${setupLink}\n2. Then open your instructor page: ${signIn}\n` : `Sign in and open your instructor page: ${signIn}\n`) +
    `\nHow it works:\n- Create your webinar and fill in your details, description and date.\n- Send it for approval. It stays private until the academy approves it.\n- Once approved it gets its own page you can share, and you can see who registers and email them.\n\nQuestions? Just reply to this email.`;
  const button = (href: string, label: string) =>
    `<p><a href="${escapeHtml(href)}" style="display:inline-block;background:#1e3a8a;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${escapeHtml(label)}</a></p>`;
  const html =
    `<p>Hi ${escapeHtml(name)},</p><p>You've been invited to run webinars on MyLearningLaunchpad.</p>` +
    (setupLink ? `<p>First, choose your password:</p>${button(setupLink, "Set my password")}<p>Then open your instructor page:</p>${button(signIn, "Open my instructor page")}` : button(signIn, "Open my instructor page")) +
    `<p><strong>How it works</strong></p><ul><li>Create your webinar and fill in your details, description and date.</li><li>Send it for approval. It stays private until the academy approves it.</li><li>Once approved it gets its own page you can share, and you can see who registers and email them.</li></ul><p>Questions? Just reply to this email.</p>`;
  const emailed = await deps.send(email, "You're invited to run webinars on MyLearningLaunchpad", text, html).catch(() => false);

  return { status: 200, body: { success: true, uid, created, role, emailed } };
}
