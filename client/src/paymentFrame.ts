export const PAYMENT_MESSAGE = "payment-return";

// After paying, the provider sends the payment frame back to our site. Inside the
// frame there is no reason to load the app: hand the result to the page around it.
export function handOffPaymentReturn() {
  if (window.self === window.top) return false;
  const result = new URLSearchParams(window.location.search).get("payment");
  if (!result) return false;
  window.parent.postMessage({ type: PAYMENT_MESSAGE, result }, window.location.origin);
  return true;
}
