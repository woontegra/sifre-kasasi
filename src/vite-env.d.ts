import type { AppSettings, VaultData } from "./types";

export {};

declare global {
  interface Window {
    electronAPI: {
      platform: string;
      vaultExists: () => Promise<boolean>;
      createVault: (
        masterPassword: string,
        initial: VaultData
      ) => Promise<{ success: boolean; error?: string }>;
      unlockVault: (masterPassword: string) => Promise<{
        success: boolean;
        data?: VaultData;
        error?: string;
      }>;
      saveVault: (
        masterPassword: string,
        payload: VaultData
      ) => Promise<{ success: boolean; error?: string }>;
      exportEncryptedBackup: () => Promise<{
        success: boolean;
        cancelled?: boolean;
        error?: string;
        data?: { filePath: string };
      }>;
      importEncryptedBackup: (masterPassword: string) => Promise<{
        success: boolean;
        cancelled?: boolean;
        error?: string;
        data?: VaultData;
      }>;
      exportExcel: (opts: {
        entries: unknown[];
        mode: "safe" | "full";
      }) => Promise<{
        success: boolean;
        cancelled?: boolean;
        error?: string;
        filePath?: string;
      }>;
      getSettings: () => Promise<{
        success: boolean;
        data?: AppSettings;
        usedDefaults?: boolean;
      }>;
      saveSettings: (s: AppSettings) => Promise<{
        success: boolean;
        data?: AppSettings;
        error?: string;
      }>;
      openExternalUrl: (url: string) => Promise<{
        success: boolean;
        error?: string;
      }>;
    };
  }
}
