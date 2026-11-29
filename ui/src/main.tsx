import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import activeMessages from "@app-messages";
import "./index.css";
import App from "./App";
import { ThemeProvider } from "@/hooks/use-theme";
import { ThemedToaster } from "@/components/themed-toaster";
import { installApiFetchInterceptor } from "@/lib/api-fetch";

installApiFetchInterceptor();

const SUPPORTED_LOCALES = ["en", "pt", "es", "ko"] as const;
const requestedLocale = import.meta.env.VITE_APP_LOCALE ?? "";
const locale = (SUPPORTED_LOCALES as readonly string[]).includes(requestedLocale)
  ? requestedLocale
  : "en";

document.documentElement.lang = locale;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <IntlProvider
      locale={locale}
      messages={activeMessages as Record<string, unknown>}
    >
      <ThemeProvider>
        <App />
        <ThemedToaster />
      </ThemeProvider>
    </IntlProvider>
  </StrictMode>
);
