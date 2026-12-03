// Plan knowledge fallback: resolves catalog dp JSONs (Revit-truth specs) by
// handle or slug. Priority in index.js: dp context first (Revit truth),
// Shopify product body second (store plans / legacy), generic last.
// CATALOG_DATA_URL should be repointed when the catalog moves to prod.

const CATALOG_DATA_URL = process.env.CATALOG_DATA_URL || "https://dev.barnhaussteelbuilders.com/data";
const FETCH_TIMEOUT_MS = 4000;
const INDEX_TTL_MS = 10 * 60 * 1000;

let indexCache = { at: 0, map: null };

async function fetchPlanIndex() {
  if (indexCache.map && Date.now() - indexCache.at < INDEX_TTL_MS) return indexCache.map;
  const res = await fetch(`${CATALOG_DATA_URL}/plan-index.json`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`plan-index fetch failed: ${res.status}`);
  const map = await res.json();
  indexCache = { at: Date.now(), map };
  return map;
}

function parseBaths(pc = {}) {
  const disp = String(pc.bathrooms_display || "");
  const m = disp.match(/(\d+)\s*Full\s*\+\s*(\d+)\s*Half/);
  if (m) return Number(m[1]) + Number(m[2]) / 2;
  if (pc.full_bathrooms != null) return pc.full_bathrooms + (pc.half_bathrooms || 0) / 2;
  const f = disp.match(/(\d+(?:\.\d+)?)/);
  return f ? Number(f[1]) : null;
}

function humanize(k) {
  return k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function heroFrom(dp) {
  const ma = dp.media_assets || {};
  if (ma.hero) return typeof ma.hero === "string" ? ma.hero : ma.hero.url;
  const enh = ma.enhanced_standalone_money_shots;
  if (Array.isArray(enh) && enh.length) return typeof enh[0] === "string" ? enh[0] : enh[0].url;
  return null;
}

// Build a Shopify-shaped product context from a catalog dp JSON.
// Returns null for store-schema dp files (no Revit sqft_breakdown) — those
// keep their verified Shopify product body via the normal lookup.
function buildProductFromDp(dp) {
  const sb = dp.sqft_breakdown || {};
  const living = sb.living_sqft_total;
  if (living == null) return null;

  const patio = sb.porch_and_deck_sqft ?? sb.porch_and_portecochere_sqft ?? 0;
  const garage = sb.garage_enclosed_sqft || 0;
  const pc = dp.program_counts || {};
  const beds = pc.bedrooms;
  const baths = parseBaths(pc);

  const variants = Array.isArray(dp.variants) ? dp.variants : [];
  const study = variants.find((v) => /study/i.test(v.title || ""));
  const price = study ? String(Number(study.price)) : "99";

  const feats = Object.entries(dp.architectural_features || {})
    .filter(([, v]) => v === true)
    .map(([k]) => humanize(k))
    .slice(0, 4);

  const parts = [
    `${living.toLocaleString()} SF Living`,
    garage > 0 ? `${garage.toLocaleString()} SF Shop/Garage` : null,
    patio > 0 ? `${patio.toLocaleString()} SF Porches & Covered Outdoor` : null,
    beds != null ? `${beds} Bed` : null,
    baths != null ? `${baths} Bath` : null,
  ].filter(Boolean);

  const title = dp.plan_name || "This Plan";
  const body =
    `<p>${title} — ${dp.archetype || "Custom steel-frame home plan"}.</p>` +
    `<p>${parts.join(" | ")}</p>` +
    `<p>Signature features: ${feats.join("; ") || "custom steel-frame design"}.</p>`;

  const hero = heroFrom(dp);
  return {
    title,
    body_html: body,
    price,
    images: hero ? [{ src: hero }] : [],
    tags: [dp.filter_style, dp.archetype].filter(Boolean).join(", "),
    source: "catalog-dp",
  };
}

export async function resolvePlanContext(handle) {
  if (!handle) return null;
  try {
    const idx = await fetchPlanIndex();
    const slug = idx[handle] || idx[String(handle).toLowerCase()];
    if (!slug) return null;
    const res = await fetch(`${CATALOG_DATA_URL}/${slug}.json`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const dp = await res.json();
    return buildProductFromDp(dp);
  } catch (err) {
    console.error("dp fallback failed:", err.message);
    return null;
  }
}
