import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { useI18n } from "../i18n";
import { PAYMENT_MESSAGE } from "../paymentFrame";
import { Button } from "./ui";

type Stage = "paying" | "confirming" | "paid" | "unconfirmed" | "failed";

// The provider's hosted card form, framed inside the site. "Paid" is only ever
// taken from our server; the frame's return message just says when to hurry up.
export default function PaymentCheckout({
  url,
  bookingId,
  title,
  details,
  amount,
  onClose,
}: {
  url: string;
  bookingId: string;
  title: string;
  details: string;
  amount: number;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [stage, setStage] = useState<Stage>("paying");
  const [leaving, setLeaving] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type !== PAYMENT_MESSAGE) return;
      setLeaving(false);
      setStage(event.data.result === "success" ? "confirming" : "failed");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Also runs while paying, in case the payment was finished in another window.
  const polling = stage === "paying" || stage === "confirming" || stage === "unconfirmed";
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer = 0;
    const check = async () => {
      const paid = await api
        .get<{ paid: boolean }>(`/api/payments/status/${encodeURIComponent(bookingId)}`)
        .then((d) => d.paid)
        .catch(() => false);
      if (stopped) return;
      if (paid) return setStage("paid");
      timer = window.setTimeout(check, 3000);
    };
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [polling, bookingId]);

  useEffect(() => {
    if (stage !== "confirming") return;
    const timer = window.setTimeout(() => setStage("unconfirmed"), 30_000);
    return () => window.clearTimeout(timer);
  }, [stage]);

  const abandon = () => {
    void api.post(`/api/payments/abandon/${encodeURIComponent(bookingId)}`).catch(() => {}).finally(onClose);
  };
  const requestClose = () => {
    if (stage === "paying") return setLeaving(true);
    if (stage === "failed") return abandon();
    onClose();
  };

  const message = {
    confirming: t("paymentChecking"),
    paid: t("paymentSuccess"),
    unconfirmed: t("paymentUnconfirmed"),
    failed: t("paymentCancelled"),
  };

  return createPortal(
    <div className="modal-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-ink/50 backdrop-blur-[2px] sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkout-title"
        className="modal-panel-in relative flex h-dvh w-full flex-col overflow-hidden bg-paper sm:h-[min(90dvh,780px)] sm:max-w-lg sm:rounded-2xl sm:shadow-[0_28px_80px_rgba(33,29,25,0.18)]"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stone-200/70 px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-4">
          <div className="min-w-0">
            <h2 id="checkout-title" className="font-display text-xl font-semibold leading-snug text-ink">
              {title}
            </h2>
            <p className="mt-0.5 text-sm font-light text-stone-500">
              {details} · <span className="font-semibold text-ink">₪{amount}</span>
            </p>
          </div>
          {stage !== "confirming" && (
            <button
              type="button"
              onClick={requestClose}
              aria-label={t("checkoutClose")}
              className="-me-1 shrink-0 rounded-full p-2 text-stone-400 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
        </div>

        {stage === "paying" ? (
          <>
            <iframe
              ref={frame}
              src={url}
              title={t("checkoutFrameTitle")}
              allow="payment"
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
            <p className="shrink-0 border-t border-stone-200/70 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center text-xs font-light text-stone-500">
              {t("checkoutSecure")}{" "}
              <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-ink">
                {t("checkoutNewWindow")}
              </a>
            </p>
          </>
        ) : (
          <div role="status" className="flex flex-1 flex-col items-center justify-center gap-6 px-8 text-center">
            {stage === "confirming" ? (
              <span className="h-12 w-12 animate-spin rounded-full border-2 border-stone-200 border-t-clay-600" />
            ) : (
              <span
                className={`flex h-16 w-16 items-center justify-center rounded-full text-3xl ${
                  stage === "paid" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"
                }`}
                aria-hidden
              >
                {stage === "paid" ? "✓" : "!"}
              </span>
            )}
            <p className="max-w-xs leading-relaxed text-stone-700">{message[stage]}</p>
            {stage !== "confirming" && (
              <Button type="button" onClick={requestClose}>
                {t("checkoutClose")}
              </Button>
            )}
          </div>
        )}

        {leaving && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-ink/40 p-6">
            <div role="alertdialog" className="w-full max-w-sm rounded-2xl bg-paper p-6 text-center">
              <h3 className="font-display text-xl font-semibold text-ink">{t("checkoutLeaveTitle")}</h3>
              <p className="mt-2 text-sm font-light leading-relaxed text-stone-600">{t("checkoutLeaveText")}</p>
              <div className="mt-6 flex flex-col gap-2">
                <Button type="button" onClick={() => setLeaving(false)}>
                  {t("checkoutStay")}
                </Button>
                <Button type="button" variant="ghost" onClick={abandon}>
                  {t("checkoutLeave")}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
