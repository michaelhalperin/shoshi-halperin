import crypto from "node:crypto";
import { Router } from "express";
import { bookingLimit } from "../rateLimit.js";
import { z } from "zod";
import { requireAdmin } from "../auth.js";
import {
  couponErrorMessages,
  normalizeCouponCode,
  validateCouponForCourse,
} from "../coupons.js";
import {
  sendAdminNewBookingEmail,
  sendBookingCancellationEmail,
  sendBookingConfirmationEmail,
  sendBookingRequestEmail,
} from "../mail.js";
import { buildIcs } from "../calendar.js";
import { createMorningPayment, morningSandbox, onlinePaymentFor } from "../morning.js";
import { clientBaseUrl } from "../mail.js";
import { prisma } from "../prisma.js";

export const bookingsRouter = Router();

const createSchema = z.object({
  slotId: z.string(),
  name: z.string().min(1),
  phone: z.string().min(5),
  email: z.string().email(),
  couponCode: z.string().optional().or(z.literal("")),
  lang: z.enum(["en", "he"]).optional(),
  acceptTerms: z.literal(true),
});

// Drops an unpaid booking and gives its coupon use back.
export async function releaseBooking(id: string) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findUnique({ where: { id } });
    if (!existing || existing.paymentStatus === "paid" || existing.status === "cancelled") return;
    // Conditional, so a payment confirmation landing at the same moment wins.
    const { count } = await tx.booking.updateMany({
      where: { id, paymentStatus: { not: "paid" }, status: { not: "cancelled" } },
      data: { status: "cancelled" },
    });
    if (count === 0) return;
    if (existing.couponId) {
      await tx.coupon.update({ where: { id: existing.couponId }, data: { usedCount: { decrement: 1 } } });
    }
  });
}

// Public: guests book with their contact details, no account needed.
bookingsRouter.post("/", bookingLimit, async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const { slotId, name, phone, email, couponCode: rawCouponCode, lang } = parsed.data;
  const couponCode = rawCouponCode ? normalizeCouponCode(rawCouponCode) : null;

  try {
    const booking = await prisma.$transaction(async (tx) => {
      const slot = await tx.timeSlot.findUnique({
        where: { id: slotId },
        include: {
          course: true,
          _count: { select: { bookings: { where: { status: { in: ["pending", "confirmed"] } } } } },
        },
      });
      if (!slot) throw new Error("SLOT_NOT_FOUND");
      if (slot.startsAt <= new Date()) throw new Error("SLOT_IN_PAST");
      if (slot._count.bookings >= slot.course.maxParticipants) throw new Error("SLOT_FULL");

      const duplicate = await tx.booking.findFirst({
        where: { slotId, phone, status: { in: ["pending", "confirmed"] } },
      });
      if (duplicate) throw new Error("ALREADY_BOOKED");

      let couponId: string | null = null;
      let originalPrice: number | null = null;
      let finalPrice: number | null = null;
      let discountAmount: number | null = null;
      let appliedCouponCode: string | null = null;

      if (couponCode) {
        const coupon = await tx.coupon.findUnique({ where: { code: couponCode } });
        if (!coupon) throw new Error("COUPON_NOT_FOUND");

        const result = validateCouponForCourse(
          coupon,
          slot.course.id,
          slot.course.price,
          slot.course.customPrice
        );
        if (typeof result === "string") throw new Error(result);

        couponId = coupon.id;
        appliedCouponCode = coupon.code;
        originalPrice = slot.course.price;
        discountAmount = result.discountAmount;
        finalPrice = result.finalPrice;

        await tx.coupon.update({
          where: { id: coupon.id },
          data: { usedCount: { increment: 1 } },
        });
      }

      // Price on request and free workshops skip online payment and wait for approval.
      const amount = slot.course.customPrice ? 0 : (finalPrice ?? slot.course.price);
      const payOnline = onlinePaymentFor(req) && amount > 0;

      return tx.booking.create({
        data: {
          paymentStatus: payOnline ? "unpaid" : "none",
          testPayment: payOnline && morningSandbox(),
          slotId,
          name,
          phone,
          email,
          couponId,
          couponCode: appliedCouponCode,
          originalPrice,
          finalPrice,
          discountAmount,
          lang: lang ?? "he",
        },
        include: { slot: { include: { course: true } } },
      });
    });

    if (booking.paymentStatus === "unpaid") {
      // Held for a short while; confirmed by morning's notification once the payment goes through.
      const amount = booking.finalPrice ?? booking.slot.course.price;
      const site = clientBaseUrl();
      try {
        // morning's notification carries no documented signature, so a per-booking secret
        // goes in the notify address only. It must never reach the visitor's browser.
        const notifyToken = crypto.randomBytes(24).toString("hex");
        await prisma.booking.update({
          where: { id: booking.id },
          data: { paymentProcessToken: notifyToken },
        });
        const payment = await createMorningPayment({
          bookingId: booking.id,
          amount,
          description: booking.lang === "en" ? booking.slot.course.titleEn : booking.slot.course.titleHe,
          lang: booking.lang === "en" ? "en" : "he",
          fullName: booking.name,
          phone: booking.phone,
          email,
          successUrl: `${site}/courses/${booking.slot.course.id}?payment=success&booking=${booking.id}`,
          failureUrl: `${site}/courses/${booking.slot.course.id}?payment=cancelled`,
          notifyUrl: `${site}/api/payments/morning/notify?booking=${booking.id}&token=${notifyToken}`,
        });
        return res.status(201).json({ booking, paymentUrl: payment.url });
      } catch (err) {
        console.error(err);
        await releaseBooking(booking.id);
        return res.status(502).json({ error: "Payment could not be started", code: "PAYMENT_FAILED" });
      }
    }

    // The spot is only confirmed once the admin approves it.
    void sendBookingRequestEmail({
      bookingId: booking.id,
      to: email,
      name: booking.name,
      courseTitleEn: booking.slot.course.titleEn,
      courseTitleHe: booking.slot.course.titleHe,
      startsAt: booking.slot.startsAt,
      endsAt: booking.slot.endsAt,
      lang,
    });

    void (async () => {
      const taken = await prisma.booking.count({ where: { slotId, status: { in: ["pending", "confirmed"] } } });
      await sendAdminNewBookingEmail({
        name: booking.name,
        phone: booking.phone,
        email: booking.email,
        courseTitleHe: booking.slot.course.titleHe,
        startsAt: booking.slot.startsAt,
        endsAt: booking.slot.endsAt,
        spotsLeft: booking.slot.course.maxParticipants - taken,
      });
    })().catch((err) => console.error("Admin booking alert failed:", err));

    res.status(201).json({ booking });
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    // `code` lets the client show the message in the visitor's language.
    const map: Record<string, [number, string]> = {
      SLOT_NOT_FOUND: [404, "Time slot not found"],
      SLOT_IN_PAST: [400, "This time slot is in the past"],
      SLOT_FULL: [409, "This time slot is fully booked"],
      ALREADY_BOOKED: [409, "This phone number already has a booking for this time slot"],
      COUPON_NOT_FOUND: [400, couponErrorMessages.COUPON_NOT_FOUND],
      COUPON_INACTIVE: [400, couponErrorMessages.COUPON_INACTIVE],
      COUPON_EXPIRED: [400, couponErrorMessages.COUPON_EXPIRED],
      COUPON_EXHAUSTED: [400, couponErrorMessages.COUPON_EXHAUSTED],
      COUPON_WRONG_COURSE: [400, couponErrorMessages.COUPON_WRONG_COURSE],
      COUPON_CUSTOM_PRICE: [400, couponErrorMessages.COUPON_CUSTOM_PRICE],
    };
    const [status, message] = map[code] ?? [500, "Booking failed"];
    res.status(status).json({ error: message, code: map[code] ? code : "BOOKING_FAILED" });
  }
});

// Admin only: cancel a booking.
bookingsRouter.post("/:id/cancel", requireAdmin, async (req, res) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new Error("NOT_FOUND");

      const updated = await tx.booking.update({
        where: { id: req.params.id },
        data: { status: "cancelled" },
        include: { slot: { include: { course: true } } },
      });

      if (existing.status !== "cancelled" && existing.couponId) {
        await tx.coupon.update({
          where: { id: existing.couponId },
          data: { usedCount: { decrement: 1 } },
        });
      }

      return { updated, wasActive: existing.status !== "cancelled" };
    });

    if (result.wasActive && result.updated.email) {
      void sendBookingCancellationEmail({
        bookingId: result.updated.id,
        to: result.updated.email,
        name: result.updated.name,
        courseTitleEn: result.updated.slot.course.titleEn,
        courseTitleHe: result.updated.slot.course.titleHe,
        startsAt: result.updated.slot.startsAt,
        endsAt: result.updated.slot.endsAt,
        lang: result.updated.lang === "en" ? "en" : "he",
      });
    }

    res.json({ booking: result.updated });
  } catch (e) {
    const message = e instanceof Error && e.message === "NOT_FOUND" ? 404 : 500;
    res.status(message).json({ error: "Booking not found" });
  }
});

// Admin only: approve a pending booking request and confirm the spot to the visitor.
bookingsRouter.post("/:id/approve", requireAdmin, async (req, res) => {
  const existing = await prisma.booking.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Booking not found" });
  if (existing.status !== "pending") {
    return res.status(409).json({ error: "Only pending bookings can be approved" });
  }

  const booking = await prisma.booking.update({
    where: { id: req.params.id },
    data: { status: "confirmed" },
    include: { slot: { include: { course: true } } },
  });

  if (booking.email) {
    void sendBookingConfirmationEmail({
      bookingId: booking.id,
      to: booking.email,
      name: booking.name,
      courseTitleEn: booking.slot.course.titleEn,
      courseTitleHe: booking.slot.course.titleHe,
      startsAt: booking.slot.startsAt,
      endsAt: booking.slot.endsAt,
      price: booking.slot.course.price,
      customPrice: booking.slot.course.customPrice,
      originalPrice: booking.originalPrice,
      finalPrice: booking.finalPrice,
      discountAmount: booking.discountAmount,
      couponCode: booking.couponCode,
      lang: booking.lang === "en" ? "en" : "he",
    });
  }

  res.json({ booking });
});

// Public: the "add to calendar" link in emails. Opens in the native calendar app.
bookingsRouter.get("/:id/calendar.ics", async (req, res) => {
  const booking = await prisma.booking.findUnique({
    where: { id: req.params.id },
    include: { slot: { include: { course: true } } },
  });
  if (!booking || booking.status === "cancelled") return res.status(404).end();

  const course = booking.slot.course;
  const ics = buildIcs({
    bookingId: booking.id,
    title: booking.lang === "en" ? course.titleEn : course.titleHe,
    startsAt: booking.slot.startsAt,
    endsAt: booking.slot.endsAt,
  });
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", 'inline; filename="workshop.ics"');
  res.setHeader("Cache-Control", "no-store");
  res.send(ics);
});

// Admin only: permanently delete a booking record (any status).
bookingsRouter.delete("/:id", requireAdmin, async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new Error("NOT_FOUND");

      // A cancelled booking already gave its coupon use back.
      if (existing.status !== "cancelled" && existing.couponId) {
        await tx.coupon.update({
          where: { id: existing.couponId },
          data: { usedCount: { decrement: 1 } },
        });
      }
      await tx.booking.delete({ where: { id: existing.id } });
    });
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof Error && e.message === "NOT_FOUND") {
      return res.status(404).json({ error: "Booking not found" });
    }
    res.status(500).json({ error: "Delete failed" });
  }
});
