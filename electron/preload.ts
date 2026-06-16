import { contextBridge, ipcRenderer } from "electron";

export type Settings = {
  autoLockMinutes: number;
  theme: "dark" | "light";
  defaultExcelMode: "safe" | "full";
  clearClipboardSeconds: number | null;
};

export type VaultData = {
  entries: unknown[];
  categories: unknown[];
  updatedAt: string;
};

const api = {
  platform: process.platform,
  vaultExists: () => ipcRenderer.invoke("vault:exists") as Promise<boolean>,
  createVault: (masterPassword: string, initial: VaultData) =>
    ipcRenderer.invoke("vault:create", masterPassword, initial) as Promise<{
      success: boolean;
      error?: string;
    }>,
  unlockVault: (masterPassword: string) =>
    ipcRenderer.invoke("vault:unlock", masterPassword) as Promise<{
      success: boolean;
      data?: VaultData;
      error?: string;
    }>,
  saveVault: (masterPassword: string, payload: VaultData) =>
    ipcRenderer.invoke("vault:save", masterPassword, payload) as Promise<{
      success: boolean;
      error?: string;
    }>,
  exportEncryptedBackup: () =>
    ipcRenderer.invoke("backup:export") as Promise<{
      success: boolean;
      cancelled?: boolean;
      error?: string;
      data?: { filePath: string };
    }>,
  importEncryptedBackup: (masterPassword: string) =>
    ipcRenderer.invoke("backup:import", masterPassword) as Promise<{
      success: boolean;
      cancelled?: boolean;
      error?: string;
      data?: VaultData;
    }>,
  exportExcel: (opts: { entries: unknown[]; mode: "safe" | "full" }) =>
    ipcRenderer.invoke("export:excel", opts) as Promise<{
      success: boolean;
      cancelled?: boolean;
      error?: string;
      filePath?: string;
    }>,
  getSettings: () =>
    ipcRenderer.invoke("settings:get") as Promise<{
      success: boolean;
      data?: Settings;
      usedDefaults?: boolean;
    }>,
  saveSettings: (s: Settings) =>
    ipcRenderer.invoke("settings:save", s) as Promise<{
      success: boolean;
      data?: Settings;
      error?: string;
    }>,
  openExternalUrl: (url: string) =>
    ipcRenderer.invoke("external:open-url", url) as Promise<{
      success: boolean;
      error?: string;
    }>,
};

contextBridge.exposeInMainWorld("electronAPI", api);
