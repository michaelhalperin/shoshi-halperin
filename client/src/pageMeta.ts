import { useEffect } from "react";
import { useI18n, type TKey } from "./i18n";

const SITE_URL = "https://www.shoshihalperin.com";

// Pages whose title is known from the address alone. Course and recipe pages set
// their own once loaded.
export const staticPageTitles: Record<string, TKey | null> = {
  "/": null,
  "/recipes": "recipes",
  "/shop": "shop",
  "/gallery": "gallery",
  "/testimonials": "testimonials",
  "/about": "about",
  "/contact": "contactTitle",
  "/terms": "termsTitle",
};

function setHeadTag(tag: "meta" | "link", key: string, name: string, attr: string, value: string) {
  let el = document.head.querySelector(`${tag}[${key}="${name}"]`);
  if (!el) {
    el = document.head.appendChild(document.createElement(tag));
    el.setAttribute(key, name);
  }
  el.setAttribute(attr, value);
}

/** Sets the tab title, description and canonical address. Pass `false` to leave them alone. */
export function usePageMeta(
  page: { title?: string; description?: string; path: string } | false,
) {
  const { t } = useI18n();
  const skip = page === false;
  const title = page ? page.title : undefined;
  const description = page ? page.description : undefined;
  const path = page ? page.path : "";

  useEffect(() => {
    if (skip) return;
    const fullTitle = title ? `${title} | ${t("appName")}` : t("homePageTitle");
    const summary = (description ?? t("siteDescription")).replace(/\s+/g, " ").trim();
    const shortSummary = summary.length > 160 ? `${summary.slice(0, 157).trimEnd()}…` : summary;
    const url = `${SITE_URL}${path}`;

    document.title = fullTitle;
    setHeadTag("meta", "name", "description", "content", shortSummary);
    setHeadTag("meta", "property", "og:title", "content", fullTitle);
    setHeadTag("meta", "property", "og:description", "content", shortSummary);
    setHeadTag("meta", "property", "og:url", "content", url);
    setHeadTag("link", "rel", "canonical", "href", url);
  }, [skip, title, description, path, t]);
}
