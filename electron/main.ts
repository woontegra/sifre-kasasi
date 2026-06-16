import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  type WebContents,
} from "electron";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import * as XLSX from "xlsx";

/** Eski uygulama ile aynı klasör: %APPDATA%\\woontegra-sifre-kasasi */
const LEGACY_USER_DATA_FOLDER = "woontegra-sifre-kasasi";
app.setPath("userData", path.join(app.getPath("appData"), LEGACY_USER_DATA_FOLDER));
const VAULT_FILENAME = "woontegra-password-vault.enc";
const SETTINGS_FILENAME = "woontegra-password-vault-settings.json";
/** Uygulama sürümü değişince ilk açılışta yedek tetiklemek için (vault değil). */
const LAST_LAUNCHED_APP_VERSION_FILE = "woontegra-last-launched-app-version.txt";
const ICON_NAME = "icon.ico";

/** Şifreleme biçimi değişirken geriye dönük uyumluluk için dikkatli yükseltin; mevcut sürümü kırmayın. */
const VAULT_VERSION = 1 as const;
/**
 * Gelecekte vault dosya biçimi değişirse sıra:
 * 1) Mevcut dosyayı backupVaultFileAutoIfExists() ile yedekle.
 * 2) Diskteki ham içeriği oku, migration'ı bellekte uygula.
 * 3) Yeni biçim başarıyla yazılmadan eski dosyayı silme veya boş içerikle üzerine yazma.
 * 4) Migration başarısızsa kullanıcıya hata göster; orijinal dosya ve yedekler yerinde kalsın.
 */
const KDF_NAME = "scrypt" as const;
const KEY_LEN = 32;
const SALT_LEN = 32;
const IV_LEN = 12;
const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
} as const;

const DEFAULT_CATEGORY_NAMES = [
  "Sunucu",
  "Domain",
  "Pazaryeri",
  "Ödeme",
  "Mail",
  "Proje",
  "Müşteri",
  "Diğer",
] as const;
const UNCATEGORIZED_LABEL = "Kategorisiz";

const DEFAULT_SETTINGS = {
  autoLockMinutes: 10,
  theme: "dark" as const,
  defaultExcelMode: "safe" as const,
  clearClipboardSeconds: 30 as const,
};

const AUTO_LOCK_OPTIONS = [5, 10, 15, 30, 60] as const;
const CLIPBOARD_CLEAR_OPTIONS = [15, 30, 60, null] as const;

const SAFE_EXCEL_HEADERS = [
  "Kategori",
  "Başlık",
  "URL",
  "Kullanıcı Adı",
  "Not",
  "Oluşturulma Tarihi",
  "Güncellenme Tarihi",
] as const;
const FULL_EXCEL_HEADERS = [
  "Kategori",
  "Başlık",
  "URL",
  "Kullanıcı Adı",
  "Şifre",
  "Not",
  "Oluşturulma Tarihi",
  "Güncellenme Tarihi",
] as const;

type VaultEnvelope = {
  version: number;
  kdf: string;
  salt: string;
  iv: string;
  authTag: string;
  data: string;
};

type Category = {
  id: string;
  name: string;
  createdAt: string;
  isDefault?: boolean;
};

type VaultPayload = {
  entries: unknown[];
  categories: Category[];
  updatedAt: string;
};

type Settings = {
  autoLockMinutes: number;
  theme: "dark" | "light";
  defaultExcelMode: "safe" | "full";
  clearClipboardSeconds: number | null;
};

function slugId(name: string): string {
  return `default-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

function defaultCategories(): Category[] {
  const createdAt = new Date().toISOString();
  return DEFAULT_CATEGORY_NAMES.map((name) => ({
    id: slugId(name),
    name,
    createdAt,
    isDefault: true,
  }));
}

function mergeLegacyCategories(
  categories: Category[],
  entries: { category?: string }[]
): Category[] {
  const out = [...categories];
  const seen = new Set(out.map((c) => c.name.toLowerCase()));
  for (const e of entries) {
    const raw = e.category?.trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    out.push({
      id: `legacy-${key.replace(/[^a-z0-9]+/g, "-")}-${out.length}`,
      name: raw,
      createdAt: new Date().toISOString(),
      isDefault: false,
    });
    seen.add(key);
  }
  return out;
}

function normalizeVaultPayload(raw: unknown): VaultPayload {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const entries = Array.isArray(o.entries) ? o.entries : [];
  const catsRaw = o.categories;
  const hasCats = Array.isArray(catsRaw);
  const filtered = hasCats
    ? (catsRaw as unknown[]).filter(
        (c): c is Category =>
          !!c &&
          typeof c === "object" &&
          typeof (c as Category).id === "string" &&
          typeof (c as Category).name === "string" &&
          typeof (c as Category).createdAt === "string"
      )
    : defaultCategories();
  const categories = mergeLegacyCategories(
    hasCats ? filtered : defaultCategories(),
    entries as { category?: string }[]
  );
  return {
    entries,
    categories,
    updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : new Date().toISOString(),
  };
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return crypto.scryptSync(password, salt, KEY_LEN, SCRYPT_PARAMS);
}

function encryptVault(password: string, payload: VaultPayload): VaultEnvelope {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plain = JSON.stringify(payload);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    version: VAULT_VERSION,
    kdf: KDF_NAME,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    data: enc.toString("base64"),
  };
}

function decryptVault(password: string, envelope: VaultEnvelope): VaultPayload {
  if (envelope.version !== VAULT_VERSION) {
    throw new Error("Desteklenmeyen vault sürümü.");
  }
  if (envelope.kdf !== KDF_NAME) {
    throw new Error("Desteklenmeyen anahtar türetme yöntemi.");
  }
  const salt = Buffer.from(envelope.salt, "base64");
  const iv = Buffer.from(envelope.iv, "base64");
  const authTag = Buffer.from(envelope.authTag, "base64");
  const data = Buffer.from(envelope.data, "base64");
  const key = deriveKey(password, salt);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const dec = Buffer.concat([decipher.update(data), decipher.final()]);
  const parsed = JSON.parse(dec.toString("utf8")) as unknown;
  const normalized = normalizeVaultPayload(parsed);
  if (!Array.isArray(normalized.entries)) {
    throw new Error("Vault verisi geçersiz.");
  }
  return normalized;
}

function vaultPath(): string {
  return path.join(app.getPath("userData"), VAULT_FILENAME);
}

function settingsPath(): string {
  return path.join(app.getPath("userData"), SETTINGS_FILENAME);
}

function backupsDir(): string {
  return path.join(app.getPath("userData"), "backups");
}

const AUTO_BACKUP_RE =
  /^woontegra-password-vault-\d{4}-\d{2}-\d{2}-\d{6}\.enc$/;

function backupTimestampName(): string {
  const d = new Date();
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  return `woontegra-password-vault-${y}-${mo}-${day}-${h}${mi}${s}.enc`;
}

function pruneAutoBackups(): void {
  const dir = backupsDir();
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter((f) => AUTO_BACKUP_RE.test(f))
    .map((f) => ({
      name: f,
      mtime: fs.statSync(path.join(dir, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);
  const toDelete = files.slice(10);
  for (const { name } of toDelete) {
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      /* ignore */
    }
  }
}

function lastLaunchedAppVersionPath(): string {
  return path.join(app.getPath("userData"), LAST_LAUNCHED_APP_VERSION_FILE);
}

/**
 * package.json sürümü değiştiğinde ilk açılışta vault varsa yedek alır; aynı sürümde tekrarlanmaz.
 * Yedek başarısızsa sürüm dosyası güncellenmez (bir sonraki açılışta yeniden dener).
 */
function maybeAutoBackupOnAppVersionChange(): void {
  const current = app.getVersion();
  let previous = "";
  try {
    const p = lastLaunchedAppVersionPath();
    if (fs.existsSync(p)) {
      previous = fs.readFileSync(p, "utf8").trim();
    }
  } catch {
    /* ignore */
  }
  if (previous === current) return;

  if (vaultExists()) {
    try {
      backupVaultFileAutoIfExists();
    } catch {
      return;
    }
  }

  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(lastLaunchedAppVersionPath(), current, "utf8");
  } catch {
    /* ignore */
  }
}

/** Mevcut vault dosyası varsa otomatik yedek (yazma / geri yükleme öncesi). */
function backupVaultFileAutoIfExists(): void {
  const vp = vaultPath();
  if (!fs.existsSync(vp)) return;
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, backupTimestampName());
  fs.copyFileSync(vp, dest);
  pruneAutoBackups();
}

function readVaultEnvelopeFromDisk():
  | { ok: true; envelope: VaultEnvelope }
  | { ok: false; error: string } {
  const vp = vaultPath();
  if (!fs.existsSync(vp)) {
    return { ok: false, error: "Vault dosyası bulunamadı." };
  }
  try {
    const raw = fs.readFileSync(vp, "utf8");
    const parsed = JSON.parse(raw) as VaultEnvelope;
    if (
      typeof parsed.version !== "number" ||
      parsed.kdf !== KDF_NAME ||
      typeof parsed.salt !== "string" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.authTag !== "string" ||
      typeof parsed.data !== "string"
    ) {
      return { ok: false, error: "Vault dosyası bozuk veya geçersiz." };
    }
    return { ok: true, envelope: parsed };
  } catch {
    return { ok: false, error: "Vault dosyası okunamadı veya bozuk." };
  }
}

function writeVaultEnvelope(envelope: VaultEnvelope): { success: boolean; error?: string } {
  try {
    fs.writeFileSync(vaultPath(), JSON.stringify(envelope, null, 2), "utf8");
    return { success: true };
  } catch {
    return { success: false, error: "Vault dosyası kaydedilemedi." };
  }
}

function vaultExists(): boolean {
  return fs.existsSync(vaultPath());
}

function parseBackupFileContent(content: string):
  | { ok: true; envelope: VaultEnvelope }
  | { ok: false; error: string } {
  try {
    const t = JSON.parse(content) as VaultEnvelope;
    if (
      typeof t.version !== "number" ||
      t.kdf !== KDF_NAME ||
      typeof t.salt !== "string" ||
      typeof t.iv !== "string" ||
      typeof t.authTag !== "string" ||
      typeof t.data !== "string"
    ) {
      return { ok: false, error: "Yedek dosyası bozuk veya geçersiz." };
    }
    return { ok: true, envelope: t };
  } catch {
    return { ok: false, error: "Yedek dosyası okunamadı veya bozuk." };
  }
}

function isValidSettingsShape(s: unknown): s is Settings {
  if (!s || typeof s !== "object") return false;
  const o = s as Record<string, unknown>;
  return (
    AUTO_LOCK_OPTIONS.includes(o.autoLockMinutes as (typeof AUTO_LOCK_OPTIONS)[number]) &&
    (o.theme === "dark" || o.theme === "light") &&
    (o.defaultExcelMode === "safe" || o.defaultExcelMode === "full") &&
    CLIPBOARD_CLEAR_OPTIONS.some((x) => x === (o.clearClipboardSeconds ?? null))
  );
}

function normalizeSettings(raw: unknown): Settings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    autoLockMinutes: AUTO_LOCK_OPTIONS.includes(
      Number(o.autoLockMinutes) as (typeof AUTO_LOCK_OPTIONS)[number]
    )
      ? Number(o.autoLockMinutes)
      : DEFAULT_SETTINGS.autoLockMinutes,
    theme: o.theme === "light" ? "light" : "dark",
    defaultExcelMode: o.defaultExcelMode === "full" ? "full" : "safe",
    clearClipboardSeconds: CLIPBOARD_CLEAR_OPTIONS.some((x) => x === (o.clearClipboardSeconds ?? null))
      ? (o.clearClipboardSeconds as number | null)
      : DEFAULT_SETTINGS.clearClipboardSeconds,
  };
}

function readSettings():
  | { success: true; data: Settings; usedDefaults: boolean }
  | { success: false } {
  const sp = settingsPath();
  if (!fs.existsSync(sp)) {
    return { success: true, data: { ...DEFAULT_SETTINGS }, usedDefaults: true };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(sp, "utf8")) as unknown;
    const data = normalizeSettings(raw);
    return { success: true, data, usedDefaults: !isValidSettingsShape(raw) };
  } catch {
    return { success: true, data: { ...DEFAULT_SETTINGS }, usedDefaults: true };
  }
}

function writeSettings(data: Settings): { success: boolean; error?: string; data?: Settings } {
  const normalized = normalizeSettings(data);
  try {
    fs.writeFileSync(settingsPath(), JSON.stringify(normalized, null, 2), "utf8");
    return { success: true, data: normalized };
  } catch {
    return { success: false, error: "Ayarlar kaydedilemedi." };
  }
}

function findIconPath(): string | undefined {
  const packaged = app.isPackaged
    ? [path.join(process.resourcesPath, ICON_NAME)]
    : [
        path.join(__dirname, "..", "build", ICON_NAME),
        path.join(process.cwd(), "build", ICON_NAME),
      ];
  return packaged.find((p) => fs.existsSync(p));
}

function attachContextMenu(wc: WebContents): void {
  wc.on("context-menu", (_e, params) => {
    if (!params.isEditable) return;
    const { editFlags } = params;
    const win = BrowserWindow.fromWebContents(wc);
    const template: Electron.MenuItemConstructorOptions[] = [
      { label: "Kes", role: "cut", enabled: editFlags.canCut },
      { label: "Kopyala", role: "copy", enabled: editFlags.canCopy },
      { label: "Yapıştır", role: "paste", enabled: editFlags.canPaste },
      { type: "separator" },
      { label: "Tümünü Seç", role: "selectAll", enabled: editFlags.canSelectAll },
    ];
    Menu.buildFromTemplate(template).popup({ window: win ?? undefined });
  });
}

function formatExcelDate(value: string): string {
  const t = new Date(value);
  if (Number.isNaN(t.getTime())) return value;
  return t.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function categoryLabel(cat: unknown): string {
  if (typeof cat === "string" && cat.trim()) return cat.trim();
  return UNCATEGORIZED_LABEL;
}

type EntryRow = {
  title: string;
  url: string;
  username: string;
  password: string;
  category: string;
  note: string;
  createdAt: string;
  updatedAt: string;
};

function rowFromEntry(e: unknown, mode: "safe" | "full"): Record<string, string> {
  const o = (e && typeof e === "object" ? e : {}) as Partial<EntryRow>;
  const kategori = categoryLabel(o.category);
  const başlık = String(o.title ?? "");
  const url = String(o.url ?? "");
  const kullanıcıAdı = String(o.username ?? "");
  const not = String(o.note ?? "");
  const oluşturulma = formatExcelDate(String(o.createdAt ?? ""));
  const güncellenme = formatExcelDate(String(o.updatedAt ?? ""));
  if (mode === "full") {
    return {
      Kategori: kategori,
      Başlık: başlık,
      URL: url,
      "Kullanıcı Adı": kullanıcıAdı,
      Şifre: String(o.password ?? ""),
      Not: not,
      "Oluşturulma Tarihi": oluşturulma,
      "Güncellenme Tarihi": güncellenme,
    };
  }
  return {
    Kategori: kategori,
    Başlık: başlık,
    URL: url,
    "Kullanıcı Adı": kullanıcıAdı,
    Not: not,
    "Oluşturulma Tarihi": oluşturulma,
    "Güncellenme Tarihi": güncellenme,
  };
}

function excelDefaultPath(mode: "safe" | "full"): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const stamp = `${y}-${m}-${day}`;
  return mode === "safe"
    ? `woontegra-sifre-kasasi-guvenli-${stamp}.xlsx`
    : `woontegra-sifre-kasasi-tam-${stamp}.xlsx`;
}

function buildWorkbook(
  entries: unknown[],
  mode: "safe" | "full"
): XLSX.WorkBook {
  const headers = mode === "safe" ? [...SAFE_EXCEL_HEADERS] : [...FULL_EXCEL_HEADERS];
  const rows = entries.map((e) => rowFromEntry(e, mode));
  const sheet = XLSX.utils.json_to_sheet(rows, { header: headers });
  sheet["!cols"] =
    mode === "safe"
      ? [
          { wch: 18 },
          { wch: 28 },
          { wch: 32 },
          { wch: 26 },
          { wch: 30 },
          { wch: 22 },
          { wch: 22 },
        ]
      : [
          { wch: 18 },
          { wch: 28 },
          { wch: 32 },
          { wch: 26 },
          { wch: 18 },
          { wch: 30 },
          { wch: 22 },
          { wch: 22 },
        ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, "Kayıtlar");
  return wb;
}

function senderWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

function registerIpc(): void {
  ipcMain.handle("vault:exists", () => vaultExists());

  ipcMain.handle(
    "vault:create",
    (_e, masterPassword: string, initialPayload: VaultPayload) => {
      if (vaultExists()) {
        return { success: false, error: "Vault zaten mevcut." };
      }
      if (!masterPassword) {
        return { success: false, error: "Ana şifre boş olamaz." };
      }
      try {
        const normalized = normalizeVaultPayload(initialPayload);
        const enc = encryptVault(masterPassword, normalized);
        return writeVaultEnvelope(enc);
      } catch {
        return { success: false, error: "Vault oluşturulamadı." };
      }
    }
  );

  ipcMain.handle("vault:unlock", (_e, masterPassword: string) => {
    if (!masterPassword) {
      return { success: false, error: "Ana şifre boş olamaz." };
    }
    const r = readVaultEnvelopeFromDisk();
    if (!r.ok) return { success: false, error: r.error };
    try {
      const data = decryptVault(masterPassword, r.envelope);
      return { success: true, data };
    } catch {
      return { success: false, error: "Ana şifre hatalı veya kasa açılamadı." };
    }
  });

  ipcMain.handle(
    "vault:save",
    (_e, masterPassword: string, payload: VaultPayload) => {
      if (!masterPassword) {
        return { success: false, error: "Ana şifre boş olamaz." };
      }
      if (!vaultExists()) {
        return { success: false, error: "Vault dosyası bulunamadı." };
      }
      try {
        backupVaultFileAutoIfExists();
        const normalized = normalizeVaultPayload(payload);
        const enc = encryptVault(masterPassword, normalized);
        return writeVaultEnvelope(enc);
      } catch {
        return { success: false, error: "Vault kaydedilemedi." };
      }
    }
  );

  ipcMain.handle("backup:export", async (event) => {
    if (!vaultExists()) {
      return { success: false, error: "Yedek alınacak vault dosyası bulunamadı." };
    }
    const win = senderWindow(event);
    const result = win
      ? await dialog.showSaveDialog(win, {
          title: "Şifreli Yedek Al",
          defaultPath: backupTimestampName(),
          filters: [{ name: "Şifreli Yedek", extensions: ["enc"] }],
        })
      : await dialog.showSaveDialog({
          title: "Şifreli Yedek Al",
          defaultPath: backupTimestampName(),
          filters: [{ name: "Şifreli Yedek", extensions: ["enc"] }],
        });
    if (result.canceled || !result.filePath) {
      return { success: false, cancelled: true };
    }
    try {
      fs.copyFileSync(vaultPath(), result.filePath);
      return { success: true, data: { filePath: result.filePath } };
    } catch {
      return { success: false, error: "Yedek dosyası kaydedilemedi." };
    }
  });

  ipcMain.handle("backup:import", async (event, masterPassword: string) => {
    if (!masterPassword) {
      return { success: false, error: "Ana şifre boş olamaz." };
    }
    const win = senderWindow(event);
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: "Şifreli Yedekten Geri Yükle",
          filters: [{ name: "Şifreli Yedek", extensions: ["enc"] }],
          properties: ["openFile"],
        })
      : await dialog.showOpenDialog({
          title: "Şifreli Yedekten Geri Yükle",
          filters: [{ name: "Şifreli Yedek", extensions: ["enc"] }],
          properties: ["openFile"],
        });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { success: false, cancelled: true };
    }
    const src = picked.filePaths[0];
    let content: string;
    try {
      content = fs.readFileSync(src, "utf8");
    } catch {
      return { success: false, error: "Yedek dosyası okunamadı." };
    }
    const parsed = parseBackupFileContent(content);
    if (!parsed.ok) return { success: false, error: parsed.error };
    let unlocked: VaultPayload;
    try {
      unlocked = decryptVault(masterPassword, parsed.envelope);
    } catch {
      return { success: false, error: "Ana şifre hatalı veya yedek dosyası açılamadı." };
    }
    try {
      backupVaultFileAutoIfExists();
      fs.copyFileSync(src, vaultPath());
      return { success: true, data: unlocked };
    } catch {
      return { success: false, error: "Vault geri yüklenemedi. Mevcut kasa korundu." };
    }
  });

  ipcMain.handle(
    "export:excel",
    async (
      event,
      opts: { entries: unknown[]; mode: "safe" | "full" }
    ) => {
      if (!opts.entries.length) {
        return { success: false, error: "Dışa aktarılacak kayıt bulunamadı." };
      }
      const win = senderWindow(event);
      const result = win
        ? await dialog.showSaveDialog(win, {
            title: opts.mode === "safe" ? "Güvenli Excel Dışa Aktar" : "Tam Excel Dışa Aktar",
            defaultPath: excelDefaultPath(opts.mode),
            filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
          })
        : await dialog.showSaveDialog({
            title: opts.mode === "safe" ? "Güvenli Excel Dışa Aktar" : "Tam Excel Dışa Aktar",
            defaultPath: excelDefaultPath(opts.mode),
            filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
          });
      if (result.canceled || !result.filePath) {
        return { success: false, cancelled: true };
      }
      const outPath = result.filePath.endsWith(".xlsx")
        ? result.filePath
        : `${result.filePath}.xlsx`;
      try {
        const wb = buildWorkbook(opts.entries, opts.mode);
        const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
        fs.writeFileSync(outPath, buf);
        return { success: true, filePath: outPath };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          error: `Excel dosyası kaydedilemedi. ${detail}`,
        };
      }
    }
  );

  ipcMain.handle("settings:get", () => readSettings());

  ipcMain.handle("settings:save", (_e, data: Settings) => writeSettings(data));

  ipcMain.handle("external:open-url", (_e, url: string) => {
    const trimmed = url.trim();
    if (!trimmed) return { success: false, error: "URL boş olamaz." };
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return { success: false, error: "Yalnızca http ve https adresleri açılabilir." };
      }
      shell.openExternal(u.toString());
      return { success: true };
    } catch {
      return { success: false, error: "Geçersiz URL." };
    }
  });
}

function createWindow(): void {
  const icon = findIconPath();
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: "Woontegra Şifre Kasası",
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  attachContextMenu(win.webContents);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

app.whenReady().then(() => {
  maybeAutoBackupOnAppVersionChange();
  registerIpc();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
