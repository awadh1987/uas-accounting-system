import type { CapacitorConfig } from "@capacitor/cli";

const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim();

const config: CapacitorConfig = {
  appId: "com.uas.accounting",
  appName: "UAS Accounting",
  webDir: "out",
  backgroundColor: "#f8fafc",
  server: {
    ...(serverUrl ? { url: serverUrl } : {}),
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


