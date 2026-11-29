import { createTranslator } from "use-intl/core";
import enMessages from "../../../messages/en.json";
import ptMessages from "../../../messages/pt.json";
import esMessages from "../../../messages/es.json";
import koMessages from "../../../messages/ko.json";

type Catalogue = Record<string, unknown>;

const CATALOGUES: Record<string, Catalogue> = {
  en: enMessages as Catalogue,
  pt: ptMessages as Catalogue,
  es: esMessages as Catalogue,
  ko: koMessages as Catalogue,
};

function loadCatalogue(): { locale: string; messages: Catalogue } {
  const env =
    process.env.APP_LOCALE ?? process.env.NEXT_PUBLIC_APP_LOCALE ?? "";
  const locale = Object.prototype.hasOwnProperty.call(CATALOGUES, env)
    ? env
    : "en";
  return { locale, messages: CATALOGUES[locale] };
}

let cached: { locale: string; messages: Catalogue } | null = null;

export type TranslateValues = Record<string, string | number | Date>;
export type Translate = (key: string, values?: TranslateValues) => string;

export function getT(namespace: string): Translate {
  cached ??= loadCatalogue();
  const t = createTranslator({
    locale: cached.locale,
    messages: cached.messages,
    namespace: namespace as never,
  }) as unknown as (key: string, values?: TranslateValues) => string;
  return (key, values) => t(key, values);
}
