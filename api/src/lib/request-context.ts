import { AsyncLocalStorage } from "node:async_hooks";

export interface CookieToSet {
  name: string;
  value: string;
  options?: {
    domain?: string;
    expires?: Date;
    httpOnly?: boolean;
    maxAge?: number;
    path?: string;
    sameSite?: "lax" | "strict" | "none" | boolean;
    secure?: boolean;
  };
}

export interface RequestContextStore {
  authorization: string | null;
  cookieHeader: string | null;
  setCookies: CookieToSet[];
}

export const requestContextStorage =
  new AsyncLocalStorage<RequestContextStore>();
