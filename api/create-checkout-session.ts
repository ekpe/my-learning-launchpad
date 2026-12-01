import type { VercelRequest, VercelResponse } from "@vercel/node";
import Stripe from "stripe";
import { db, adminInitError } from "./_lib/firebase-admin.js";
import { handleOptions } from "./_lib/cors.js";
import { planCheckout } from "./_lib/paid-enrollment.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) return res.status(500).json({ error: "Stripe not configured" });
  if (adminInitError) {
    return res.status(503).json({ error: "Server configuration error", details: adminInitError });
  }

  const { courseId, userId } = req.body || {};

  try {
    // Price and title come from Firestore, never from the client — trusting a client-supplied price would let
    // anyone check out for any amount. A learner who is already enrolled is refused here, before any charge.
    const plan = await planCheckout(db, courseId, userId);
    if (plan.ok === false) return res.status(plan.status).json(plan.body);

    const stripe = new Stripe(secretKey);
    const origin = req.headers.origin || process.env.APP_URL || "";
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: { name: plan.title },
            unit_amount: plan.unitAmount,
          },
          quantity: 1,
        },
      ],
      mode: "payment",
      success_url: `${origin}/payment-success?session_id={CHECKOUT_SESSION_ID}&courseId=${courseId}`,
      cancel_url: `${origin}/course/${courseId}`,
      metadata: { courseId, userId },
    });

    res.json({ id: session.id, url: session.url });
  } catch (err: any) {
    console.error("[Stripe] create-checkout-session error:", err.message);
    res.status(500).json({ error: err.message });
  }
}
