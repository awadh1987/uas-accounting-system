import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "out/**",
      "android/**",
      "ios/**",
      "node_modules/**",
      "public/**",
      "backups/**",
      "data/**",
      "release/**",
      "COMPREHENSIVE-SYSTEM-AUDIT/**",
      "issued/**",
      "keys/**",
      "scripts/**",
      "dist/**",
      "agriculture_py/**",
    ],
  },
  ...nextVitals,
  ...nextTs,
];

export default eslintConfig;
