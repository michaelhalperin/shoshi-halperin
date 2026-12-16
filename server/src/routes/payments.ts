import crypto from "node:crypto";
import express, { Router } from "express";
import { morningSandbox, onlinePaymentFor } from "../morning.js";
import { sendAdminNewBookingEmail, sendBookingConfirmationEmail } from "../mail.js";
import { prisma } from "../prisma.js";
import { releaseBooking } from "./bookings.js";

export const paymentsRouter = Router();

// Tells the booking form whether this visitor will be sent to pay, and whether it's a test.
paymentsRouter.get("/config", (req, res) => {
  const online = onlinePaymentFor(req);
  res.set("Cache-Control", "no-store").json({ online, sandbox: online && morningSandbox() });
});

// The page the payer returns to asks this, because the return address proves nothing.
paymentsRouter.get("/status/:id", async (req, res) => {
  const booking = await prisma.booking
    .findUnique({ where: { id: req.params.id }, select: { paymentStatus: true } })
    .catch(() => null);
  if (!booking) return res.status(404).json({ error: "Not found" });
  res.set("Cache-Control", "no-store").json({ paid: booking.paymentStatus === "paid" });
});

// The payer closed the payment form: free the seat now instead of after the hold expires.
// If a payment still lands, the notification below confirms the booking again.
paymentsRouter.post("/abandon/:id", async (req, res) => {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: req.params.id },
      select: { paymentStatus: true },
    });
    if (booking?.paymentStatus === "unpaid") await releaseBooking(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error("Releasing an abandoned booking failed:", err);
    res.status(500).json({ error: "Server error" });
  }
});

function sameSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// morning calls this once a payment succeeds and its document is created. The body
// format isn't documented, so trust rests on the secret in the address; the amount
// was fixed by us when the payment form was created.
paymentsRouter.post("/morning/notify", express.urlencoded({ extended: true }), async (req, res) => {
  const bookingId = typeof req.query.booking === "string" ? req.query.booking : "";
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const body = (req.body ?? {}) as Record<string, unknown>;

  try {
    const booking = bookingId
      ? await prisma.booking.findUnique({
          where: { id: bookingId },
          include: { slot: { include: { course: true } } },
        })
      : null;
    // A test booking can only be paid in sandbox mode, and a real one only outside it.
    if (
      !booking?.paymentProcessToken ||
      !sameSecret(token, booking.paymentProcessToken) ||
      booking.testPayment !== morningSandbox()
    ) {
      console.error("morning notification rejected for booking", bookingId || "(none)");
      return res.status(403).json({ error: "Forbidden" });
    }
    if (booking.paymentStatus === "paid") return res.status(200).json({ ok: true });

    // Field names only (no customer details), to confirm the real format in the sandbox.
    console.log("morning notification fields:", Object.keys(body).sort().join(", ") || "(empty)");

    const expected = booking.finalPrice ?? booking.slot.course.price;
    const paid = await prisma.booking.updateMany({
      where: { id: booking.id, paymentStatus: { not: "paid" } },
      data: {
        paymentStatus: "paid",
        paymentTransactionId: typeof body.id === "string" ? body.id : null,
        paidAmount: expected,
        paidAt: new Date(),
        // A paid booking is confirmed; one that expired while paying is revived.
        status: "confirmed",
      },
    });
    // Saved before answering, so a failure here is reported to morning as a failure.
    res.status(200).json({ ok: true });
    if (paid.count === 0) return;

    const details = {
      bookingId: booking.id,
      name: booking.name,
      courseTitleEn: booking.slot.course.titleEn,
      courseTitleHe: booking.slot.course.titleHe,
      startsAt: booking.slot.startsAt,
      endsAt: booking.slot.endsAt,
    };
    if (booking.email) {
      void sendBookingConfirmationEmail({
        ...details,
        to: booking.email,
        price: booking.slot.course.price,
        customPrice: booking.slot.course.customPrice,
        originalPrice: booking.originalPrice,
        finalPrice: booking.finalPrice,
        discountAmount: booking.discountAmount,
        couponCode: booking.couponCode,
        lang: booking.lang === "en" ? "en" : "he",
      });
    }
    const taken = await prisma.booking.count({
      where: { slotId: booking.slotId, status: { in: ["pending", "confirmed"] } },
    });
    await sendAdminNewBookingEmail({
      // A test booking's alert goes to the tester, not to the business.
      to: booking.testPayment ? (booking.email ?? undefined) : undefined,
      name: booking.name,
      phone: booking.phone,
      email: booking.email,
      courseTitleHe: booking.slot.course.titleHe,
      startsAt: booking.slot.startsAt,
      endsAt: booking.slot.endsAt,
      spotsLeft: booking.slot.course.maxParticipants - taken,
    });
  } catch (err) {
    console.error("morning notification failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Server error" });
  }
});
