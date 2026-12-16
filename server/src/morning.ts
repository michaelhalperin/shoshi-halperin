import type { Request } from "express";
import { readUser } from "./auth.js";

// morning (Green Invoice) hosted payment form. Card clearing runs through the
// account's Grow "digital payments" plugin, and morning issues the document.
// Docs: https://developers.morning.co/api

// Digital payments requires one payment method per form: 100 is credit card.
const CREDIT_CARD_GROUP = 100;
// Document issued after payment: 400 = receipt, 320 = tax invoice and receipt.
const RECEIPT = 400;

// MORNING_SANDBOX has to be spelled out, so a forgotten variable never means real charges.
export function morningConfigured() {
  return Boolean(
    process.env.MORNING_API_KEY_ID &&
      process.env.MORNING_API_SECRET &&
      ["true", "false"].includes(process.env.MORNING_SANDBOX ?? ""),
  );
}

export function morningSandbox() {
  return process.env.MORNING_SANDBOX === "true";
}

// Sandbox cards are public, so while in sandbox only the admin may pay online.
export function onlinePaymentFor(req: Request) {
  if (!morningConfigured()) return false;
  return !morningSandbox() || readUser(req)?.role === "admin";
}

function endpoints() {
  return process.env.MORNING_SANDBOX === "true"
    ? {
        token: "https://api.sandbox.morning.dev/idp/v1/oauth/token",
        api: "https://sandbox.d.greeninvoice.co.il/api/v1",
      }
    : {
        token: "https://api.morning.co/idp/v1/oauth/token",
        api: "https://api.greeninvoice.co.il/api/v1",
      };
}

async function postJson(url: string, body: unknown, token?: string) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ok: res.ok, json };
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken() {
  // Tokens last an hour; renew a minute early.
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) return cachedToken.value;
  const { status, ok, json } = await postJson(endpoints().token, {
    grant_type: "client_credentials",
    client_id: process.env.MORNING_API_KEY_ID,
    client_secret: process.env.MORNING_API_SECRET,
  });
  if (!ok || typeof json?.accessToken !== "string") {
    throw new Error(`morning sign-in failed (${status}): ${String(json?.error ?? "no token")}`);
  }
  cachedToken = { value: json.accessToken, expiresAt: Number(json.expiresAt) * 1000 };
  return cachedToken.value;
}

export async function createMorningPayment(input: {
  bookingId: string;
  amount: number;
  description: string;
  lang: "he" | "en";
  fullName: string;
  phone: string;
  email: string;
  successUrl: string;
  failureUrl: string;
  notifyUrl: string;
}) {
  const { status, json } = await postJson(
    `${endpoints().api}/payments/form`,
    {
      description: input.description,
      type: Number(process.env.MORNING_DOCUMENT_TYPE) || RECEIPT,
      amount: Math.round(input.amount * 100) / 100,
      currency: "ILS",
      vatType: 0,
      lang: input.lang,
      maxPayments: 1,
      group: CREDIT_CARD_GROUP,
      ...(process.env.MORNING_PLUGIN_ID ? { pluginId: process.env.MORNING_PLUGIN_ID } : {}),
      client: { name: input.fullName, emails: [input.email], phone: input.phone, add: false },
      successUrl: input.successUrl,
      failureUrl: input.failureUrl,
      notifyUrl: input.notifyUrl,
      custom: input.bookingId,
    },
    await accessToken(),
  );
  if (status === 401) cachedToken = null;
  if (json?.errorCode !== 0 || typeof json.url !== "string") {
    throw new Error(
      `morning payment form failed (${status}): ${String(json?.errorCode)} ${String(json?.errorDescription ?? json?.errorMessage ?? "")}`,
    );
  }
  return { url: json.url };
}
