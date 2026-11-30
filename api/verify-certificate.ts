import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db, adminInitError } from "./_lib/firebase-admin.js";
import { handleOptions } from "./_lib/cors.js";
import { lookupCertificate } from "./_lib/certificate.js";

/**
 * GET /api/verify-certificate?id=CERT_...
 * Public. Confirms a certificate exists and returns the holder's name, course and issue date only.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res)) return;
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (adminInitError) return res.status(503).json({ error: "Server configuration error" });

  try {
    const out = await lookupCertificate(db, req.query.id);
    // A valid certificate does not change, so allow short caching; failures are never cached.
    res.setHeader("Cache-Control", out.status === 200 ? "public, max-age=300" : "no-store");
    return res.status(out.status).json(out.body);
  } catch (err: any) {
    console.error("[verify-certificate]", err.message);
    res.setHeader("Cache-Control", "no-store");
    return res.status(500).json({ error: "Could not verify right now. Please try again." });
  }
}
