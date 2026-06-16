export type Category = {
  id: string;
  name: string;
  createdAt: string;
  isDefault?: boolean;
};

export type Entry = {
  id: string;
  title: string;
  url: string;
  username: string;
  password: string;
  category: string;
  note: string;
  createdAt: string;
  updatedAt: string;
};

export type VaultData = {
  entries: Entry[];
  categories: Category[];
  updatedAt: string;
};

export type AppSettings = {
  autoLockMinutes: number;
  theme: "dark" | "light";
  defaultExcelMode: "safe" | "full";
  clearClipboardSeconds: number | null;
};
