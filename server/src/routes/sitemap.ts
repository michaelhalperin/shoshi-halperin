import { Router } from "express";
import { clientBaseUrl } from "../mail.js";
import { prisma } from "../prisma.js";
import { publicCache } from "../publicCache.js";

export const sitemapRouter = Router();

const STATIC_PATHS = [
  "/",
  "/recipes",
  "/shop",
  "/gallery",
  "/testimonials",
  "/about",
  "/contact",
  "/terms",
];

// Served as /sitemap.xml on the site (see client/vercel.json).
sitemapRouter.get("/", publicCache(60 * 60), async (_req, res) => {
  const [courses, recipes] = await Promise.all([
    prisma.course.findMany({ where: { active: true }, select: { id: true } }),
    prisma.recipe.findMany({ where: { active: true }, select: { id: true } }),
  ]);
  const base = clientBaseUrl();
  const paths = [
    ...STATIC_PATHS,
    ...courses.map((c) => `/courses/${c.id}`),
    ...recipes.map((r) => `/recipes/${r.id}`),
  ];
  const urls = paths.map((path) => `  <url><loc>${base}${path}</loc></url>`).join("\n");
  res
    .type("application/xml")
    .send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    );
});
