import { Router, type Request, type RequestHandler } from "express";
import rateLimit, { ipKeyGenerator, type Options } from "express-rate-limit";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// Live requests arrive through Vercel's proxy, so req.ip can be a proxy address
// shared by every visitor. The forwarded headers carry the visitor's own address.
function visitorKey(req: Request) {
  const forwarded = req.get("x-vercel-forwarded-for") ?? req.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || req.ip || "unknown";
  return ipKeyGenerator(ip);
}

// Two limits per form: one per visitor, and a site-wide ceiling, because anyone
// calling the API directly can fake the forwarded address. Counts are kept in
// memory, so they reset when the server restarts.
function limits(
  windowMs: number,
  perVisitor: number,
  siteWide: number,
  extra: Partial<Options> = {},
): RequestHandler {
  const shared: Partial<Options> = {
    windowMs,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Please try again later.", code: "RATE_LIMITED" },
    ...extra,
  };
  const chain = Router();
  chain.use(
    rateLimit({ ...shared, identifier: "visitor", limit: perVisitor, keyGenerator: visitorKey }),
    rateLimit({
      ...shared,
      identifier: "site",
      requestPropertyName: "siteRateLimit",
      limit: siteWide,
      keyGenerator: () => "site",
    }),
  );
  return chain;
}

// Only failed sign-ins count.
export const loginLimit = limits(15 * MINUTE, 10, 100, { skipSuccessfulRequests: true });
export const forgotPasswordLimit = limits(HOUR, 5, 20);
export const resetPasswordLimit = limits(15 * MINUTE, 10, 100);
export const contactLimit = limits(HOUR, 5, 40);
export const bookingLimit = limits(HOUR, 10, 100);
export const couponLimit = limits(15 * MINUTE, 20, 200);
