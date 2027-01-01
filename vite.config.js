import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  if (command === "build" && process.env.CI) {
    const required = ["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY", "VITE_GOOGLE_CLIENT_ID", "VITE_VAPID_PUBLIC_KEY"];
    const missing = required.filter((key) => {
      const value = process.env[key] || env[key];
      return !value || value.includes("YOUR_");
    });
    if (missing.length) throw new Error(`Missing deployment configuration: ${missing.join(", ")}`);
  }
  return { base: process.env.VITE_BASE_PATH || env.VITE_BASE_PATH || "/" };
});
