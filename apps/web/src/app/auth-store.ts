import { create } from "zustand";

const accessTokenKey = "lector.accessToken";
const refreshTokenKey = "lector.refreshToken";
const offlineAccountKey = "lector.offlineAccount";

export type UserRole = "ADMIN" | "EDITOR";

export type UserAiCredentialSummary = {
  awsRegion: string | null;
  deepgramTtsModel: string;
  deepgramTtsModelIt?: string;
  hasAwsAccessKeyId: boolean;
  hasAwsCredentials: boolean;
  hasAwsSecretAccessKey: boolean;
  hasDeepgramApiKey: boolean;
  hasOpencodeApiKey?: boolean;
  hasGeminiApiKey?: boolean;
  opencodeOcrModel?: string | null;
  opencodeSummaryModel?: string | null;
  opencodeOcrVisibleModels?: string[];
  opencodeSummaryVisibleModels?: string[];
  shareAws?: boolean;
  shareOpencode?: boolean;
  shareGoogle?: boolean;
  shareDeepgram?: boolean;
  shareOpencodeOcr?: boolean;
  shareOpencodeSummary?: boolean;
  usingSharedAws?: boolean;
  usingSharedOpencode?: boolean;
  usingSharedOpencodeOcr?: boolean;
  usingSharedOpencodeSummary?: boolean;
  usingSharedGoogle?: boolean;
  usingSharedDeepgram?: boolean;
  sharedAwsBy?: string | null;
  sharedOpencodeBy?: string | null;
  sharedOpencodeOcrBy?: string | null;
  sharedOpencodeSummaryBy?: string | null;
  sharedGoogleBy?: string | null;
  sharedDeepgramBy?: string | null;
  hasEffectiveAws?: boolean;
  hasEffectiveOpencode?: boolean;
  hasEffectiveOpencodeOcr?: boolean;
  hasEffectiveOpencodeSummary?: boolean;
  hasEffectiveGoogle?: boolean;
  hasEffectiveDeepgram?: boolean;
};

import type { ThemeMode, ThemePalette } from "./api";

export type SessionUser = {
  aiCredentials?: UserAiCredentialSummary;
  displayName: string | null;
  email: string;
  role: UserRole;
  themeMode?: ThemeMode;
  themePalette?: ThemePalette;
  userId: string;
  username: string;
};

export type OfflineAccount = { userId: string; name: string };

function rememberOfflineAccount(user: SessionUser): OfflineAccount {
  const account = { userId: user.userId, name: user.displayName || user.username };
  localStorage.setItem(offlineAccountKey, JSON.stringify(account));
  return account;
}

function readOfflineAccount(): OfflineAccount | null {
  try {
    const account = JSON.parse(localStorage.getItem(offlineAccountKey) ?? "null") as Partial<OfflineAccount> | null;
    return typeof account?.userId === "string" && account.userId && typeof account.name === "string"
      ? { userId: account.userId, name: account.name }
      : null;
  } catch {
    return null;
  }
}

type AuthState = {
  accessToken: string | null;
  isHydrated: boolean;
  refreshToken: string | null;
  user: SessionUser | null;
  offlineAccount: OfflineAccount | null;
  clearSession: () => void;
  hydrateFromStorage: () => void;
  confirmUser: (accessToken: string, user: SessionUser) => void;
  setSession: (session: { accessToken: string; refreshToken: string; user: SessionUser }) => void;
};

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  isHydrated: false,
  refreshToken: null,
  user: null,
  offlineAccount: null,
  clearSession: () => {
    localStorage.removeItem(accessTokenKey);
    localStorage.removeItem(refreshTokenKey);
    localStorage.removeItem(offlineAccountKey);
    set({ accessToken: null, isHydrated: true, refreshToken: null, user: null, offlineAccount: null });
  },
  hydrateFromStorage: () => {
    const accessToken = localStorage.getItem(accessTokenKey);
    const refreshToken = localStorage.getItem(refreshTokenKey);

    if (!accessToken || !refreshToken) {
      set({ accessToken: null, refreshToken: null, user: null, offlineAccount: null, isHydrated: true });
      return;
    }

    set((state) => ({
      accessToken, isHydrated: true, refreshToken, offlineAccount: readOfflineAccount(),
      user: state.accessToken === accessToken ? state.user : null
    }));
  },
  confirmUser: (accessToken, user) => {
    set((state) => state.accessToken === accessToken ? { user, offlineAccount: rememberOfflineAccount(user) } : state);
  },
  setSession: ({ accessToken, refreshToken, user }) => {
    localStorage.setItem(accessTokenKey, accessToken);
    localStorage.setItem(refreshTokenKey, refreshToken);
    set({ accessToken, isHydrated: true, refreshToken, user, offlineAccount: rememberOfflineAccount(user) });
  }
}));
