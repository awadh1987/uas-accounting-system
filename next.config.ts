import type { NextConfig } from "next";

const isCapacitorExport = process.env.CAPACITOR_EXPORT === "1";

const nextConfig: NextConfig = {
  ...(isCapacitorExport ? { output: "export" } : { output: "standalone" }),
  outputFileTracingExcludes: {
    "*": [
      "./android/**",
      "./ios/**",
      "./release/**",
      "./tests/**",
      "./docs/**",
      "./out/**",
    ],
  },
  productionBrowserSourceMaps: false,
  images: {
    unoptimized: true,
  },
  ...(!isCapacitorExport
    ? {
        async headers() {
          return [
            {
              source: "/(.*)",
              headers: [
                {
                  key: "X-Content-Type-Options",
                  value: "nosniff",
                },
                {
                  key: "X-Frame-Options",
                  value: "DENY",
                },
                {
                  key: "Referrer-Policy",
                  value: "strict-origin-when-cross-origin",
                },
                {
                  key: "Permissions-Policy",
                  value: "camera=(self), microphone=(self), geolocation=(), payment=()",
                },
                {
                  key: "Strict-Transport-Security",
                  value: "max-age=63072000; includeSubDomains",
                },
                {
                  key: "Content-Security-Policy",
                  value:
                    "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data: blob: https:; font-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' https://qat.world https://*.qat.world wss://qat.world wss://*.qat.world;",
                },
              ],
            },
            {
              source: "/downloads/:path*.apk",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/vnd.android.package-archive",
                },
                {
                  key: "Content-Disposition",
                  value: 'attachment; filename="UAS-Accounting.apk"',
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
            {
              source: "/downloads/:path*.exe",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/vnd.microsoft.portable-executable",
                },
                {
                  key: "Content-Disposition",
                  value: 'attachment; filename="UAS-Setup-Win64.exe"',
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
            {
              source: "/downloads/version.json",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/json",
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
          ];
        },
      }
    : {}),
};

export default nextConfig;
