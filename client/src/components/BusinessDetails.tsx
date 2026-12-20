import { useI18n } from "../i18n";
import { siteConfig } from "../site";

// The business's legal details. The payment provider requires a visible address and phone.
export default function BusinessDetails({ className = "" }: { className?: string }) {
  const { t, lang } = useI18n();
  const { name, nameEn, licensedDealerNumber } = siteConfig.business;
  const address: string = siteConfig.business.address;
  const phone: string = siteConfig.business.phone;
  const parts = [
    lang === "he" ? name : nameEn,
    `${t("licensedDealer")} ${licensedDealerNumber}`,
    address && `${t("businessAddress")}: ${address}`,
  ].filter(Boolean);

  return (
    <p className={className}>
      {parts.join(" · ")}
      {phone && (
        <>
          {" · "}
          {t("businessPhone")}:{" "}
          <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} dir="ltr" className="underline decoration-stone-300 underline-offset-2 hover:text-ink">
            {phone}
          </a>
        </>
      )}
    </p>
  );
}
