import type { UasEnterpriseProfile } from "@/types/uas";
import {
  DEFAULT_UAS_FAVICON_URL,
  DEFAULT_UAS_LOGO_URL,
  formatSlugAsEnglishTitle,
  isDefaultUasAssetUrl,
  isSafeBrandAssetUrl,
  resolveCustomFaviconUrl,
  resolveCustomLogoUrl,
} from "@/lib/branding";

export interface TenantBrandInput {
  slug?: string | null;
  companyName?: string | null;
  nameAr?: string | null;
  nameEn?: string | null;
  logoUrl?: string | null;
  brandColor?: string | null;
  taglineAr?: string | null;
  taglineEn?: string | null;
}

export interface ResolvedTenantBrand {
  tenantSlug: string;
  nameAr: string;
  nameEn: string;
  legalNameAr: string;
  legalNameEn: string;
  brandShortMark: string;
  uploadedLogoUrl: string | null;
  logoUrl: string;
  uploadedFaviconUrl: string | null;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  whiteLabelEnabled: boolean;
  taglineAr: string;
  taglineEn: string;
}

const DEFAULT_PRIMARY_COLOR = "#059669";
const DEFAULT_ACCENT_COLOR = "#047857";
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function normalizeHex(raw: string | null | undefined, fallback: string): string {
  const clean = String(raw || "").trim();
  return HEX_COLOR_RE.test(clean) ? clean.toLowerCase() : fallback;
}

function darkenHex(hex: string, factor = 0.85): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return DEFAULT_ACCENT_COLOR;
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function computeShortMark(nameEn: string, nameAr: string, slug: string): string {
  const en = nameEn.trim();
  if (en && /[A-Za-z]/.test(en)) {
    const words = en.split(/\s+/).filter(Boolean);
    if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
    return en.slice(0, 2).toUpperCase();
  }
  const ar = nameAr.trim();
  if (ar) return ar.slice(0, 2);
  return (slug || "QT").slice(0, 2).toUpperCase();
}

export function resolveTenantBrand(
  profile: Partial<UasEnterpriseProfile> | null | undefined,
  rawSlug: string | null | undefined,
  meta?: TenantBrandInput | null
): ResolvedTenantBrand {
  const slug = String(rawSlug || meta?.slug || "default").trim().toLowerCase() || "default";
  const isDefault = slug === "default";

  const legalNameAr = String(
    profile?.legalNameAr || meta?.nameAr || meta?.companyName || (isDefault ? "سوق قات وورلد الزراعي" : slug)
  ).trim();
  const legalNameEn = String(
    profile?.legalNameEn || meta?.nameEn || (isDefault ? "Qat World Agricultural Market" : formatSlugAsEnglishTitle(slug))
  ).trim();

  const nameAr = String(
    profile?.brandDisplayNameAr || legalNameAr
  ).trim();
  const nameEn = String(
    profile?.brandDisplayNameEn || legalNameEn
  ).trim();

  const primaryColor = normalizeHex(
    profile?.primaryColor || profile?.brandColor || meta?.brandColor,
    DEFAULT_PRIMARY_COLOR
  );
  const accentColor = normalizeHex(
    profile?.accentColor,
    darkenHex(primaryColor, 0.85)
  );

  const customLogoRaw =
    resolveCustomLogoUrl(profile) ||
    (profile?.logoLightUrl && isSafeBrandAssetUrl(profile.logoLightUrl) && !isDefaultUasAssetUrl(profile.logoLightUrl)
      ? profile.logoLightUrl
      : null) ||
    (meta?.logoUrl && isSafeBrandAssetUrl(meta.logoUrl) && !isDefaultUasAssetUrl(meta.logoUrl)
      ? meta.logoUrl
      : null);

  const uploadedLogoUrl = customLogoRaw || null;
  const logoUrl = uploadedLogoUrl
    ? uploadedLogoUrl.startsWith("data:")
      ? `/api/public/tenant/logo?slug=${encodeURIComponent(slug)}`
      : uploadedLogoUrl
    : DEFAULT_UAS_LOGO_URL;

  const customFaviconRaw = resolveCustomFaviconUrl(profile);
  const uploadedFaviconUrl = customFaviconRaw || null;
  const faviconUrl = uploadedFaviconUrl || (uploadedLogoUrl ? `/api/public/tenant/favicon?slug=${encodeURIComponent(slug)}` : DEFAULT_UAS_FAVICON_URL);

  const taglineAr = String(
    profile?.taglineAr ||
      meta?.taglineAr ||
      (isDefault
        ? "السوق الزراعي المفتوح للمزارع ووكالات القات المعتمدة — طلب مباشر وجملة وتجزئة"
        : "وكالة قات ومزرعة معتمدة — قطفات يومية طازجة وطلب مباشر")
  ).trim();
  const taglineEn = String(
    profile?.taglineEn ||
      meta?.taglineEn ||
      (isDefault
        ? "Open Agricultural Marketplace for Verified Farms & Qat Agencies"
        : "Verified Agricultural Farm & Qat Agency — Fresh Daily Harvests")
  ).trim();

  return {
    tenantSlug: slug,
    nameAr,
    nameEn,
    legalNameAr,
    legalNameEn,
    brandShortMark: computeShortMark(nameEn, nameAr, slug),
    uploadedLogoUrl,
    logoUrl,
    uploadedFaviconUrl,
    faviconUrl,
    primaryColor,
    accentColor,
    whiteLabelEnabled: Boolean(profile?.whiteLabelEnabled),
    taglineAr,
    taglineEn,
  };
}
