import type { CapacitorConfig } from "@capacitor/cli";

const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim() || "https://qat.world";

const config: CapacitorConfig = {
  appId: "com.uas.accounting.qat",
  appName: "UAS Agri",
  webDir: "out",
  backgroundColor: "#14532d",
  server: {
    url: serverUrl,
    androidScheme: "https",
    iosScheme: "capacitor",
    cleartext: false,
    allowNavigation: [
      "qat.world",
      "*.qat.world",
    ],
  },
  android: {
    allowMixedContent: false,
    buildOptions: {
      releaseType: "APK",
    },
  },
  ios: {
    contentInset: "automatic",
  },
};

export default config;


