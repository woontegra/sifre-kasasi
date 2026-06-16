import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppSettings, Category, Entry, VaultData } from "./types";
import { appendCustomCategory, defaultCategories, emptyVault } from "./categoryDefaults";
import splashIconUrl from "./assets/app-icon.ico?url";
import "./index.css";

/** Gerçek dosya yoksa boş; sahte PNG üretilmez. Kullanıcı `src/assets/woontegra-wordmark.png` ekleyince bundle’a girer. */
const wordmarkPngUrls = import.meta.glob("./assets/*.png", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;
const woontegraWordmarkUrl = wordmarkPngUrls["./assets/woontegra-wordmark.png"] ?? null;

const MIN_PASSWORD = 8;
const STARTUP_MIN_MS = 3500;

function api() {
  if (!window.electronAPI) {
    throw new Error("Electron API kullanılamıyor.");
  }
  return window.electronAPI;
}

function newId(): string {
  return crypto.randomUUID();
}

function randomPassword(length = 18): string {
  const chars =
    "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*-_?";
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  let s = "";
  for (let i = 0; i < length; i++) s += chars[buf[i]! % chars.length];
  return s;
}

type EntryFormDraft = {
  title: string;
  url: string;
  username: string;
  password: string;
  category: string;
  note: string;
};

function entryToFormDraft(e: Entry): EntryFormDraft {
  return {
    title: e.title,
    url: e.url,
    username: e.username,
    password: e.password,
    category: e.category,
    note: e.note,
  };
}

/** Listede başlık boşsa URL / kullanıcıdan anlamlı satır üretir */
function listRowPrimaryLabel(e: Entry): string {
  const t = e.title.trim();
  if (t) return t;
  const url = e.url.trim();
  if (url) {
    try {
      const u = new URL(url.includes("://") ? url : `https://${url}`);
      return u.hostname || url;
    } catch {
      return url.length > 48 ? `${url.slice(0, 45)}…` : url;
    }
  }
  const u = e.username.trim();
  if (u) return u;
  return "Kayıt";
}

function listRowCategoryLabel(e: Entry): string {
  const c = (e.category || "").trim();
  return c || "Kategorisiz";
}

function applyTheme(theme: "dark" | "light") {
  document.documentElement.dataset.theme = theme;
}

export default function App() {
  const [phase, setPhase] = useState<
    "loading" | "bootstrap-error" | "setup" | "login" | "main"
  >("loading");
  const [bootError, setBootError] = useState<string | null>(null);
  const [master, setMaster] = useState<string | null>(null);
  const [vault, setVault] = useState<VaultData | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    autoLockMinutes: 10,
    theme: "dark",
    defaultExcelMode: "safe",
    clearClipboardSeconds: 30,
  });
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** Sidebar: "__all__" veya kategori adı */
  const [sidebarCat, setSidebarCat] = useState<string>("__all__");
  const [listSearch, setListSearch] = useState("");
  const [catAddOpen, setCatAddOpen] = useState(false);
  const [catAddValue, setCatAddValue] = useState("");
  /** Sağ tık kategori menüsü (sabit konum) */
  const [catMenu, setCatMenu] = useState<{ x: number; y: number; category: Category } | null>(null);
  const catMenuRef = useRef<HTMLDivElement | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [newEntryOpen, setNewEntryOpen] = useState(false);
  const [newEntryDraft, setNewEntryDraft] = useState({
    title: "",
    url: "",
    username: "",
    password: "",
    category: "",
    note: "",
  });
  const [newEntryPwVisible, setNewEntryPwVisible] = useState(false);
  const [newEntryError, setNewEntryError] = useState<string | null>(null);
  const [editEntryOpen, setEditEntryOpen] = useState(false);
  const [editEntryId, setEditEntryId] = useState<string | null>(null);
  const [editEntryDraft, setEditEntryDraft] = useState<EntryFormDraft>({
    title: "",
    url: "",
    username: "",
    password: "",
    category: "",
    note: "",
  });
  const [editEntryPwVisible, setEditEntryPwVisible] = useState(false);
  const [editEntryError, setEditEntryError] = useState<string | null>(null);
  const lastActivity = useRef<number>(Date.now());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  const touch = useCallback(() => {
    lastActivity.current = Date.now();
  }, []);

  const runBootstrap = useCallback(async () => {
    const t0 = Date.now();
    setBootError(null);
    let nextPhase: "setup" | "login" | "bootstrap-error" = "setup";
    try {
      const [exists, st] = await Promise.all([
        api().vaultExists(),
        api().getSettings(),
      ]);
      if (st.success && st.data) {
        setSettings(st.data);
        if (st.usedDefaults) {
          setSettingsNotice(
            "Ayarlar dosyası bulunamadı veya bozuk. Varsayılan ayarlar kullanılıyor."
          );
        }
      }
      nextPhase = exists ? "login" : "setup";
    } catch {
      setBootError("Uygulama başlatılamadı.");
      nextPhase = "bootstrap-error";
    }
    const elapsed = Date.now() - t0;
    await new Promise((r) =>
      setTimeout(r, Math.max(0, STARTUP_MIN_MS - elapsed))
    );
    setPhase(nextPhase);
  }, []);

  useEffect(() => {
    void runBootstrap();
  }, [runBootstrap]);

  useEffect(() => {
    applyTheme(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    if (phase !== "main") return;
    const ms = settings.autoLockMinutes * 60 * 1000;
    const id = window.setInterval(() => {
      if (Date.now() - lastActivity.current > ms) {
        setMaster(null);
        setVault(null);
        setSelectedId(null);
        setPhase("login");
        setFormError(null);
        setToast("Oturum zaman aşımına uğradı.");
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [phase, settings.autoLockMinutes]);

  useEffect(() => {
    if (!catMenu) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const el = catMenuRef.current;
      if (el && !el.contains(e.target as Node)) setCatMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCatMenu(null);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [catMenu]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const el = exportMenuRef.current;
      if (el && !el.contains(e.target as Node)) setExportMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [exportMenuOpen]);

  const scheduleSave = useCallback(
    (next: VaultData, mp: string) => {
      dirty.current = true;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(async () => {
        const res = await api().saveVault(mp, next);
        if (res.success) {
          dirty.current = false;
        }
      }, 1200);
    },
    []
  );

  const flushSave = useCallback(async () => {
    if (!master || !vault || !dirty.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const res = await api().saveVault(master, vault);
    if (res.success) dirty.current = false;
  }, [master, vault]);

  const selected = useMemo(
    () => vault?.entries.find((e) => e.id === selectedId) ?? null,
    [vault, selectedId]
  );

  const filteredEntries = useMemo(() => {
    if (!vault) return [];
    let list = [...vault.entries];
    if (sidebarCat !== "__all__") {
      list = list.filter((e) => (e.category || "").trim() === sidebarCat);
    }
    const q = listSearch.trim().toLowerCase();
    if (q) {
      list = list.filter((e) => {
        const hay = `${e.title} ${e.url} ${e.username} ${e.note}`.toLowerCase();
        return hay.includes(q);
      });
    }
    return list;
  }, [vault, sidebarCat, listSearch]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const onSetup = async (pw: string, pw2: string) => {
    setFormError(null);
    if (pw.length < MIN_PASSWORD) {
      setFormError(`Ana şifre en az ${MIN_PASSWORD} karakter olmalı.`);
      return;
    }
    if (pw !== pw2) {
      setFormError("Ana şifreler eşleşmiyor.");
      return;
    }
    setBusy(true);
    const init = emptyVault();
    const res = await api().createVault(pw, init);
    setBusy(false);
    if (!res.success) {
      setFormError(res.error ?? "Kasa oluşturulamadı.");
      return;
    }
    setMaster(pw);
    setVault(init);
    setPhase("main");
  };

  const onLogin = async (pw: string) => {
    setFormError(null);
    setBusy(true);
    const res = await api().unlockVault(pw);
    setBusy(false);
    if (!res.success || !res.data) {
      setFormError(res.error ?? "Giriş başarısız.");
      return;
    }
    const v = res.data as VaultData;
    setMaster(pw);
    setVault({
      entries: Array.isArray(v.entries) ? (v.entries as Entry[]) : [],
      categories: Array.isArray(v.categories)
        ? (v.categories as VaultData["categories"])
        : defaultCategories(),
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
    });
    setPhase("main");
    lastActivity.current = Date.now();
  };

  const updateVault = (fn: (v: VaultData) => VaultData) => {
    if (!vault || !master) return;
    const next = fn({ ...vault, updatedAt: new Date().toISOString() });
    setVault(next);
    scheduleSave(next, master);
    touch();
  };

  const openNewEntryModal = () => {
    setExportMenuOpen(false);
    setNewEntryDraft({
      title: "",
      url: "",
      username: "",
      password: "",
      category: sidebarCat === "__all__" ? "" : sidebarCat,
      note: "",
    });
    setNewEntryPwVisible(false);
    setNewEntryError(null);
    setNewEntryOpen(true);
    touch();
  };

  const cancelNewEntry = () => {
    setNewEntryOpen(false);
    setNewEntryError(null);
    touch();
  };

  const updateNewEntryDraft = (patch: Partial<EntryFormDraft>) => {
    setNewEntryDraft((d) => ({ ...d, ...patch }));
    setNewEntryError(null);
  };

  const saveNewEntry = () => {
    const titleTrim = newEntryDraft.title.trim();
    if (!titleTrim) {
      setNewEntryError("Başlık zorunludur.");
      return;
    }
    if (!vault || !master) return;
    const now = new Date().toISOString();
    const e: Entry = {
      id: newId(),
      title: titleTrim,
      url: newEntryDraft.url.trim(),
      username: newEntryDraft.username,
      password: newEntryDraft.password,
      category: newEntryDraft.category.trim(),
      note: newEntryDraft.note,
      createdAt: now,
      updatedAt: now,
    };
    updateVault((v) => ({ ...v, entries: [e, ...v.entries] }));
    setSelectedId(e.id);
    setNewEntryOpen(false);
    setNewEntryError(null);
    touch();
  };

  const openEditEntryModal = () => {
    if (!selected) return;
    setEditEntryId(selected.id);
    setEditEntryDraft(entryToFormDraft(selected));
    setEditEntryPwVisible(false);
    setEditEntryError(null);
    setEditEntryOpen(true);
    touch();
  };

  const cancelEditEntry = () => {
    setEditEntryOpen(false);
    setEditEntryId(null);
    setEditEntryError(null);
    touch();
  };

  const updateEditEntryDraft = (patch: Partial<EntryFormDraft>) => {
    setEditEntryDraft((d) => ({ ...d, ...patch }));
    setEditEntryError(null);
  };

  const saveEditEntry = () => {
    if (!editEntryId) return;
    const titleTrim = editEntryDraft.title.trim();
    if (!titleTrim) {
      setEditEntryError("Başlık zorunludur.");
      return;
    }
    patchEntry(editEntryId, {
      title: titleTrim,
      url: editEntryDraft.url.trim(),
      username: editEntryDraft.username,
      password: editEntryDraft.password,
      category: editEntryDraft.category.trim(),
      note: editEntryDraft.note,
    });
    setEditEntryOpen(false);
    setEditEntryId(null);
    setEditEntryError(null);
    touch();
  };

  const patchEntry = (id: string, patch: Partial<Entry>) => {
    updateVault((v) => ({
      ...v,
      entries: v.entries.map((x) =>
        x.id === id ? { ...x, ...patch, updatedAt: new Date().toISOString() } : x
      ),
    }));
  };

  const removeEntry = (id: string) => {
    updateVault((v) => ({
      ...v,
      entries: v.entries.filter((x) => x.id !== id),
    }));
    if (selectedId === id) setSelectedId(null);
    if (editEntryId === id) {
      setEditEntryOpen(false);
      setEditEntryId(null);
    }
  };

  const submitNewCategory = () => {
    if (!vault || !master) return;
    const next = appendCustomCategory(vault.categories, catAddValue);
    if (next.length === vault.categories.length) {
      showToast("Kategori boş veya zaten mevcut.");
      return;
    }
    updateVault((v) => ({ ...v, categories: next }));
    setCatAddValue("");
    setCatAddOpen(false);
    showToast("Kategori eklendi.");
  };

  const openCategoryContextMenu = (e: { preventDefault: () => void; stopPropagation: () => void; clientX: number; clientY: number }, c: Category) => {
    e.preventDefault();
    e.stopPropagation();
    const label = c.name.trim();
    if (label === "Tümü") return;
    const mw = 168;
    const mh = 44;
    const x = Math.max(6, Math.min(e.clientX, window.innerWidth - mw - 6));
    const y = Math.max(6, Math.min(e.clientY, window.innerHeight - mh - 6));
    setCatMenu({ x, y, category: c });
    touch();
  };

  const deleteCategoryFromMenu = () => {
    if (!catMenu || !vault) return;
    const cat = catMenu.category;
    const name = cat.name.trim();
    if (name === "Tümü") {
      setCatMenu(null);
      return;
    }
    if (!window.confirm("Bu kategoriyi silmek istiyor musunuz?")) return;
    setCatMenu(null);
    const DIGER = "Diğer";
    const nextCats = vault.categories.filter((x) => x.id !== cat.id);
    const stillHasDiger = nextCats.some((x) => x.name.trim() === DIGER);
    updateVault((v) => ({
      ...v,
      categories: v.categories.filter((x) => x.id !== cat.id),
      entries: v.entries.map((entry) => {
        const t = (entry.category || "").trim();
        if (t !== name) return entry;
        const nextCat = stillHasDiger ? DIGER : "";
        return { ...entry, category: nextCat, updatedAt: new Date().toISOString() };
      }),
    }));
    if (sidebarCat === name) setSidebarCat("__all__");
    showToast(
      stillHasDiger
        ? `“${name}” silindi. İlgili kayıtlar Diğer’e taşındı.`
        : `“${name}” silindi. İlgili kayıtların kategorisi boşaltıldı.`
    );
    touch();
  };

  const lockToLogin = async () => {
    await flushSave();
    setMaster(null);
    setVault(null);
    setSelectedId(null);
    setCatMenu(null);
    setExportMenuOpen(false);
    setNewEntryOpen(false);
    setEditEntryOpen(false);
    setEditEntryId(null);
    setSidebarCat("__all__");
    setListSearch("");
    setPhase("login");
    setFormError(null);
  };

  const exitApp = async () => {
    await flushSave();
    window.close();
  };

  const copyPassword = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast("Şifre panoya kopyalandı.");
      const sec = settings.clearClipboardSeconds;
      if (sec != null && sec > 0) {
        window.setTimeout(async () => {
          try {
            const cur = await navigator.clipboard.readText();
            if (cur === text) await navigator.clipboard.writeText("");
          } catch {
            /* ignore */
          }
        }, sec * 1000);
      }
    } catch {
      showToast("Pano erişilemedi.");
    }
    touch();
  };

  const copyDetailField = async (text: string, okMsg: string) => {
    const t = text.trim();
    if (!t) {
      showToast("Kopyalanacak metin yok.");
      return;
    }
    try {
      await navigator.clipboard.writeText(t);
      showToast(okMsg);
    } catch {
      showToast("Pano erişilemedi.");
    }
    touch();
  };

  const exportBackup = async () => {
    setBusy(true);
    const r = await api().exportEncryptedBackup();
    setBusy(false);
    if (r.cancelled) return;
    if (!r.success) {
      showToast(r.error ?? "Yedek alınamadı.");
      return;
    }
    showToast("Yedek başarıyla kaydedildi.");
  };

  const importBackup = async () => {
    if (!master) return;
    setBusy(true);
    const r = await api().importEncryptedBackup(master);
    setBusy(false);
    if (r.cancelled) return;
    if (!r.success || !r.data) {
      showToast(r.error ?? "Geri yükleme başarısız.");
      return;
    }
    const v = r.data as VaultData;
    setVault({
      entries: Array.isArray(v.entries) ? (v.entries as Entry[]) : [],
      categories: Array.isArray(v.categories)
        ? (v.categories as VaultData["categories"])
        : defaultCategories(),
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
    });
    setSelectedId(null);
    showToast(
      "Yedekten geri yükleme tamamlandı. Değişikliklerin tam uygulanması için uygulamayı kapatıp yeniden açmanız önerilir."
    );
  };

  const exportExcel = async (mode: "safe" | "full") => {
    if (!vault?.entries.length) {
      showToast("Dışa aktarılacak kayıt yok.");
      return;
    }
    setBusy(true);
    try {
      const r = await api().exportExcel({ entries: vault.entries, mode });
      if (r.cancelled) return;
      if (!r.success) {
        showToast(r.error ?? "Excel dışa aktarılamadı.");
        return;
      }
      showToast("Excel dosyası dışa aktarıldı.");
    } finally {
      setBusy(false);
    }
  };

  const exportExcelSafe = () => {
    setExportMenuOpen(false);
    void exportExcel("safe");
  };

  const exportExcelFull = () => {
    setExportMenuOpen(false);
    if (!window.confirm("Tam dışa aktarma şifreleri de içerir. Devam etmek istiyor musunuz?")) return;
    void exportExcel("full");
  };

  const saveSettingsForm = async (next: AppSettings) => {
    setBusy(true);
    const r = await api().saveSettings(next);
    setBusy(false);
    if (!r.success || !r.data) {
      showToast(r.error ?? "Ayarlar kaydedilemedi.");
      return;
    }
    setSettings(r.data);
    applyTheme(r.data.theme);
    setSettingsOpen(false);
    showToast("Ayarlar kaydedildi.");
  };

  if (phase === "loading") {
    return (
      <div className="splash-screen" role="status" aria-live="polite">
        <div className="splash-inner">
          <div className="splash-logo-stage">
            <div className="splash-glow" aria-hidden="true" />
            <div className="splash-rings" aria-hidden="true">
              <div className="splash-ring-orbit splash-ring-orbit--a">
                <span className="splash-ring-graphic splash-ring-graphic--a" />
              </div>
              <div className="splash-ring-orbit splash-ring-orbit--b">
                <span className="splash-ring-graphic splash-ring-graphic--b" />
              </div>
              <div className="splash-ring-orbit splash-ring-orbit--c">
                <span className="splash-ring-graphic splash-ring-graphic--c" />
              </div>
            </div>
            <img
              className="splash-logo-img"
              src={splashIconUrl}
              alt="Woontegra"
              draggable={false}
            />
          </div>
          <h1 className="splash-title">Woontegra Şifre Kasası</h1>
          <p className="splash-line splash-line--1">
            Giriş bilgilerinizi güvenli şekilde yönetin.
          </p>
          <p className="splash-line splash-line--2">Verileriniz bilgisayarınızda kalır.</p>
          <p className="splash-status">
            <span className="splash-status-lead" aria-hidden="true">
              ...
            </span>{" "}
            Kasa hazırlanıyor
            <span className="splash-ellipsis" aria-hidden="true">
              <span>.</span>
              <span>.</span>
              <span>.</span>
            </span>
          </p>
        </div>
      </div>
    );
  }

  if (phase === "bootstrap-error") {
    return (
      <div className="auth-fullpage">
        <div className="auth-panel auth-panel--narrow">
          <p className="auth-error">{bootError}</p>
          <button type="button" className="btn-primary btn-full" onClick={() => void runBootstrap()}>
            Tekrar dene
          </button>
        </div>
      </div>
    );
  }

  if (phase === "setup") {
    return (
      <SetupScreen
        busy={busy}
        error={formError}
        onSubmit={onSetup}
        notice={settingsNotice}
      />
    );
  }

  if (phase === "login") {
    return (
      <LoginScreen
        busy={busy}
        error={formError}
        toast={toast}
        onSubmit={onLogin}
        notice={settingsNotice}
      />
    );
  }

  if (phase === "main" && vault && master) {
    return (
      <div
        className="desktop-shell"
        onMouseMove={touch}
        onKeyDown={touch}
        onClick={touch}
      >
        {toast && <div className="desktop-toast">{toast}</div>}
        {catMenu && (
          <div
            ref={catMenuRef}
            className="desktop-cat-context-menu"
            style={{ left: catMenu.x, top: catMenu.y }}
            role="menu"
            aria-label="Kategori işlemleri"
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              type="button"
              role="menuitem"
              className="desktop-cat-context-menu-item desktop-cat-context-menu-item--danger"
              onClick={() => deleteCategoryFromMenu()}
            >
              Sil
            </button>
          </div>
        )}
        <header className="desktop-header">
          <div className="desktop-header-left">
            <div className="desktop-header-brand">
              {woontegraWordmarkUrl ? (
                <img
                  className="desktop-wordmark"
                  src={woontegraWordmarkUrl}
                  alt="Woontegra"
                  draggable={false}
                />
              ) : (
                <span className="desktop-wordmark-fallback">Woontegra</span>
              )}
              <div className="desktop-header-titles">
                <h1 className="desktop-title">Şifre Kasası</h1>
                <p className="desktop-sub">Giriş bilgilerinizi güvenle yönetin</p>
                <p className="desktop-meta">Otomatik kilit: {settings.autoLockMinutes} dk</p>
              </div>
            </div>
          </div>
          <div className="desktop-header-right">
            <button type="button" className="btn-primary" onClick={openNewEntryModal} disabled={busy}>
              Yeni Kayıt
            </button>
            <div className="desktop-export-wrap" ref={exportMenuRef}>
              <button
                type="button"
                className="btn-toolbar"
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                disabled={busy}
                onClick={() => setExportMenuOpen((o) => !o)}
              >
                Dışa Aktar
                <span className="desktop-export-caret" aria-hidden="true">
                  {" "}
                  ▾
                </span>
              </button>
              {exportMenuOpen && (
                <div className="desktop-export-menu" role="menu" aria-label="Excel dışa aktar">
                  <button
                    type="button"
                    role="menuitem"
                    className="desktop-export-menu-item"
                    onClick={exportExcelSafe}
                  >
                    Güvenli Excel Dışa Aktar
                    {settings.defaultExcelMode === "safe" ? (
                      <span className="desktop-export-menu-hint"> (varsayılan)</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="desktop-export-menu-item"
                    onClick={exportExcelFull}
                  >
                    Tam Excel Dışa Aktar
                    {settings.defaultExcelMode === "full" ? (
                      <span className="desktop-export-menu-hint"> (varsayılan)</span>
                    ) : null}
                  </button>
                </div>
              )}
            </div>
            <button type="button" className="btn-toolbar" onClick={() => void exportBackup()} disabled={busy}>
              Yedekle
            </button>
            <button
              type="button"
              className="btn-icon"
              title="Ayarlar"
              aria-label="Ayarlar"
              onClick={() => setSettingsOpen(true)}
              disabled={busy}
            >
              <IconGear />
            </button>
            <button
              type="button"
              className="btn-icon"
              title="Hakkında"
              aria-label="Hakkında"
              onClick={() => setAboutOpen(true)}
              disabled={busy}
            >
              <IconInfo />
            </button>
            <button
              type="button"
              className="btn-icon"
              title="Kilitle"
              aria-label="Kilitle"
              onClick={() => void lockToLogin()}
              disabled={busy}
            >
              <IconLock />
            </button>
            <button type="button" className="btn-text" onClick={() => void exitApp()} disabled={busy}>
              Çıkış
            </button>
          </div>
        </header>

        <div className="desktop-body">
          <aside className="desktop-sidebar">
            <div className="desktop-cat-head">
              <span className="desktop-cat-title">KATEGORİLER</span>
              <button
                type="button"
                className="btn-cat-plus"
                title="Kategori ekle"
                aria-label="Kategori ekle"
                onClick={() => {
                  setCatAddOpen((o) => !o);
                  setCatAddValue("");
                }}
              >
                +
              </button>
            </div>
            {catAddOpen && (
              <div className="desktop-cat-add">
                <input
                  className="desktop-cat-add-input"
                  value={catAddValue}
                  placeholder="Yeni kategori"
                  onChange={(e) => setCatAddValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitNewCategory();
                  }}
                />
                <button type="button" className="btn-primary btn-compact" onClick={submitNewCategory}>
                  Ekle
                </button>
              </div>
            )}
            <ul className="desktop-cat-list">
              <li>
                <button
                  type="button"
                  className={
                    sidebarCat === "__all__" ? "desktop-cat-item is-active" : "desktop-cat-item"
                  }
                  onClick={() => setSidebarCat("__all__")}
                >
                  Tümü
                </button>
              </li>
              {vault.categories.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={
                      sidebarCat === c.name ? "desktop-cat-item is-active" : "desktop-cat-item"
                    }
                    onClick={() => setSidebarCat(c.name)}
                    onContextMenu={(e) => openCategoryContextMenu(e, c)}
                  >
                    {c.name}
                  </button>
                </li>
              ))}
            </ul>
          </aside>

          <div className="desktop-work">
            <div className="desktop-search-wrap">
              <input
                className="desktop-search"
                type="search"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                placeholder="Başlık, URL, kullanıcı adı veya not ara..."
                autoComplete="off"
              />
            </div>
            <div className="desktop-columns">
              <div className="desktop-col desktop-col--list">
                {filteredEntries.length === 0 ? (
                  <div className="desktop-empty">
                    <p className="desktop-empty-title">Kayıt bulunamadı</p>
                    <p className="desktop-empty-sub">Yeni kayıt ekleyerek başlayın</p>
                  </div>
                ) : (
                  <ul className="desktop-entry-list">
                    {filteredEntries.map((e) => (
                      <li key={e.id}>
                        <button
                          type="button"
                          className={
                            e.id === selectedId ? "desktop-entry-row is-active" : "desktop-entry-row"
                          }
                          onClick={() => setSelectedId(e.id)}
                        >
                          <span className="desktop-entry-row-title">{listRowPrimaryLabel(e)}</span>
                          <span className="desktop-entry-row-cat">{listRowCategoryLabel(e)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="desktop-col desktop-col--detail">
                {selected ? (
                  <div className="desktop-detail-inner">
                    <EntryDetailPanel
                      entry={selected}
                      onEdit={openEditEntryModal}
                      onDelete={() => {
                        if (!window.confirm("Bu kaydı silmek istiyor musunuz?")) return;
                        removeEntry(selected.id);
                      }}
                      onCopyPassword={() => void copyPassword(selected.password)}
                      onCopyUrl={() => void copyDetailField(selected.url, "URL panoya kopyalandı.")}
                      onCopyUsername={() =>
                        void copyDetailField(selected.username, "Kullanıcı adı panoya kopyalandı.")
                      }
                      onOpenUrl={async () => {
                        const u = selected.url.trim();
                        if (!u) return;
                        const r = await api().openExternalUrl(u);
                        if (!r.success) showToast(r.error ?? "URL açılamadı.");
                      }}
                    />
                  </div>
                ) : (
                  <div className="desktop-empty desktop-empty--detail">
                    <p className="desktop-empty-title">Kayıt seçilmedi</p>
                    <p className="desktop-empty-sub">
                      Detayları görmek için listeden bir kayıt seçin.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {newEntryOpen && vault && (
          <NewEntryModal
            draft={newEntryDraft}
            onDraftChange={updateNewEntryDraft}
            categories={vault.categories}
            passwordVisible={newEntryPwVisible}
            onPasswordVisibleChange={setNewEntryPwVisible}
            onGeneratePassword={() => {
              updateNewEntryDraft({ password: randomPassword() });
              touch();
            }}
            error={newEntryError}
            onSave={saveNewEntry}
            onCancel={cancelNewEntry}
          />
        )}
        {editEntryOpen && vault && editEntryId && (
          <EditEntryModal
            draft={editEntryDraft}
            onDraftChange={updateEditEntryDraft}
            categories={vault.categories}
            passwordVisible={editEntryPwVisible}
            onPasswordVisibleChange={setEditEntryPwVisible}
            onGeneratePassword={() => {
              updateEditEntryDraft({ password: randomPassword() });
              touch();
            }}
            error={editEntryError}
            onSave={saveEditEntry}
            onCancel={cancelEditEntry}
          />
        )}
        {settingsOpen && (
          <SettingsModal
            initial={settings}
            busy={busy}
            onClose={() => setSettingsOpen(false)}
            onSave={saveSettingsForm}
            onExportBackup={() => void exportBackup()}
            onImportBackup={() => void importBackup()}
          />
        )}
        {aboutOpen && (
          <div className="modal-overlay modal-overlay--desktop" onClick={() => setAboutOpen(false)}>
            <div className="modal modal--desktop" onClick={(e) => e.stopPropagation()}>
              <h2>Hakkında</h2>
              <p>
                <strong>Woontegra Şifre Kasası</strong>
              </p>
              <p className="muted small">
                Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti.
              </p>
              <button type="button" className="btn-primary" onClick={() => setAboutOpen(false)}>
                Kapat
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return null;
}

function SetupScreen(props: {
  busy: boolean;
  error: string | null;
  notice: string | null;
  onSubmit: (a: string, b: string) => void;
}) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  return (
    <div className="auth-fullpage">
      <div className="auth-panel">
        <h1 className="auth-panel-title">İlk Kurulum</h1>
        <p className="auth-panel-lead">
          Ana şifrenizi oluşturarak kasanızı başlatın. Ana şifreniz Woontegra tarafından bilinmez ve
          kurtarılamaz.
        </p>
        {props.notice && <p className="auth-notice">{props.notice}</p>}
        {props.error && <p className="auth-error">{props.error}</p>}
        <label className="auth-label">
          Ana Şifre
          <input
            type="password"
            autoComplete="new-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
        </label>
        <label className="auth-label">
          Ana Şifre Tekrar
          <input
            type="password"
            autoComplete="new-password"
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn-primary btn-full"
          disabled={props.busy}
          onClick={() => props.onSubmit(pw, pw2)}
        >
          {props.busy ? "İşleniyor…" : "Kasayı Oluştur"}
        </button>
      </div>
    </div>
  );
}

function LoginScreen(props: {
  busy: boolean;
  error: string | null;
  toast: string | null;
  notice: string | null;
  onSubmit: (pw: string) => void;
}) {
  const [pw, setPw] = useState("");
  return (
    <div className="auth-fullpage">
      <div className="auth-panel">
        <h1 className="auth-panel-title">Woontegra Şifre Kasası</h1>
        <p className="auth-panel-lead">Kasayı açmak için ana şifrenizi girin</p>
        {props.notice && <p className="auth-notice">{props.notice}</p>}
        {props.error && <p className="auth-error">{props.error}</p>}
        {props.toast && <p className="auth-notice">{props.toast}</p>}
        <label className="auth-label">
          Ana Şifre
          <input
            type="password"
            autoComplete="current-password"
            value={pw}
            placeholder="Ana şifrenizi girin"
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") props.onSubmit(pw);
            }}
          />
        </label>
        <button
          type="button"
          className="btn-primary btn-full"
          disabled={props.busy}
          onClick={() => props.onSubmit(pw)}
        >
          {props.busy ? "İşleniyor…" : "Kasayı Aç"}
        </button>
      </div>
    </div>
  );
}

function IconGear() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 8 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 8a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 8 4.6V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 8c.09.48.49.86 1 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconInfo() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M12 10v6M12 7h.01"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconLock() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="5" y="11" width="14" height="10" rx="2" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M8 11V8a4 4 0 0 1 8 0v3"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

function EntryDetailPanel(props: {
  entry: Entry;
  onEdit: () => void;
  onDelete: () => void;
  onCopyPassword: () => void;
  onCopyUrl: () => void;
  onCopyUsername: () => void;
  onOpenUrl: () => void | Promise<void>;
}) {
  const [pwVisible, setPwVisible] = useState(false);
  useEffect(() => {
    setPwVisible(false);
  }, [props.entry.id]);

  const displayTitle = props.entry.title.trim() || listRowPrimaryLabel(props.entry);
  const displayCat = listRowCategoryLabel(props.entry);
  const noteText = props.entry.note.trim() ? props.entry.note : "—";
  const pw = props.entry.password;
  const pwDisplay =
    pwVisible || !pw ? pw || "—" : "•".repeat(Math.min(pw.length, 32));

  return (
    <div className="entry-detail">
      <header className="entry-detail-head">
        <div className="entry-detail-head-text">
          <h2 className="entry-detail-title">{displayTitle}</h2>
          <p className="entry-detail-category">{displayCat}</p>
        </div>
        <div className="entry-detail-actions">
          <button type="button" className="btn-toolbar" onClick={props.onEdit}>
            Düzenle
          </button>
          <button type="button" className="btn-danger btn-toolbar--sm" onClick={props.onDelete}>
            Sil
          </button>
        </div>
      </header>

      <div className="entry-detail-card">
        <div className="entry-detail-card-top">
          <span className="entry-detail-card-label">URL</span>
          <div className="entry-detail-card-actions">
            <button type="button" className="btn-toolbar btn-toolbar--sm" onClick={props.onCopyUrl}>
              Kopyala
            </button>
            <button type="button" className="btn-toolbar btn-toolbar--sm" onClick={() => void props.onOpenUrl()}>
              Siteyi Aç
            </button>
          </div>
        </div>
        <p className="entry-detail-card-value entry-detail-card-value--break">
          {props.entry.url.trim() || "—"}
        </p>
      </div>

      <div className="entry-detail-card">
        <div className="entry-detail-card-top">
          <span className="entry-detail-card-label">KULLANICI ADI</span>
          <div className="entry-detail-card-actions">
            <button type="button" className="btn-toolbar btn-toolbar--sm" onClick={props.onCopyUsername}>
              Kopyala
            </button>
          </div>
        </div>
        <p className="entry-detail-card-value entry-detail-card-value--break">
          {props.entry.username.trim() || "—"}
        </p>
      </div>

      <div className="entry-detail-card">
        <div className="entry-detail-card-top">
          <span className="entry-detail-card-label">ŞİFRE</span>
          <div className="entry-detail-card-actions">
            <button
              type="button"
              className="btn-toolbar btn-toolbar--sm"
              onClick={() => setPwVisible((v) => !v)}
            >
              {pwVisible ? "Gizle" : "Göster"}
            </button>
            <button type="button" className="btn-toolbar btn-toolbar--sm" onClick={props.onCopyPassword}>
              Kopyala
            </button>
          </div>
        </div>
        <p className={`entry-detail-card-value${pwVisible ? "" : " entry-detail-card-value--mono"}`}>
          {pwDisplay}
        </p>
      </div>

      <div className="entry-detail-card">
        <div className="entry-detail-card-top">
          <span className="entry-detail-card-label">NOT</span>
        </div>
        <p className="entry-detail-card-value entry-detail-card-value--pre">{noteText}</p>
      </div>
    </div>
  );
}

function EntryFormFields(props: {
  idPrefix: string;
  draft: EntryFormDraft;
  onDraftChange: (patch: Partial<EntryFormDraft>) => void;
  categories: VaultData["categories"];
  passwordVisible: boolean;
  onPasswordVisibleChange: (v: boolean) => void;
  onGeneratePassword: () => void;
  error: string | null;
  autoFocusTitle?: boolean;
}) {
  const catNames = props.categories.map((c) => c.name);
  const [catDropdownOpen, setCatDropdownOpen] = useState(false);
  const catWrapRef = useRef<HTMLDivElement | null>(null);
  const catLabelId = `${props.idPrefix}-entry-cat-label`;

  useEffect(() => {
    if (!catDropdownOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const el = catWrapRef.current;
      if (el && !el.contains(e.target as Node)) setCatDropdownOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [catDropdownOpen]);

  return (
    <div className="modal-body">
      {props.error ? <p className="new-entry-modal__error">{props.error}</p> : null}
      <label>
        Başlık
        <input
          value={props.draft.title}
          onChange={(e) => props.onDraftChange({ title: e.target.value })}
          autoComplete="off"
          autoFocus={props.autoFocusTitle ?? false}
        />
      </label>
      <label>
        Giriş URL&apos;si
        <input
          value={props.draft.url}
          onChange={(e) => props.onDraftChange({ url: e.target.value })}
          placeholder="https://"
          autoComplete="off"
        />
      </label>
      <label>
        Kullanıcı Adı / E-posta
        <input
          value={props.draft.username}
          onChange={(e) => props.onDraftChange({ username: e.target.value })}
          autoComplete="off"
        />
      </label>
      <label>
        Şifre
        <div className="new-entry-modal__pw-row">
          <input
            type={props.passwordVisible ? "text" : "password"}
            value={props.draft.password}
            onChange={(e) => props.onDraftChange({ password: e.target.value })}
            autoComplete="new-password"
          />
          <div className="new-entry-modal__pw-actions">
            <button type="button" className="btn-toolbar btn-toolbar--sm" onClick={props.onGeneratePassword}>
              Üret
            </button>
            <button
              type="button"
              className="btn-toolbar btn-toolbar--sm"
              onClick={() => props.onPasswordVisibleChange(!props.passwordVisible)}
            >
              {props.passwordVisible ? "Gizle" : "Göster"}
            </button>
          </div>
        </div>
      </label>
      <div className="new-entry-cat-field">
        <span className="new-entry-cat-label-text" id={catLabelId}>
          Kategori
        </span>
        <div
          className={`new-entry-cat-wrap${catDropdownOpen ? " new-entry-cat-wrap--open" : ""}`}
          ref={catWrapRef}
        >
          <button
            type="button"
            className="new-entry-cat-trigger"
            aria-expanded={catDropdownOpen}
            aria-haspopup="listbox"
            aria-labelledby={catLabelId}
            onClick={() => setCatDropdownOpen((o) => !o)}
          >
            <span className="new-entry-cat-trigger-text">
              {props.draft.category.trim() ? props.draft.category : "Kategori seçin…"}
            </span>
            <span className="new-entry-cat-trigger-caret" aria-hidden="true">
              ▾
            </span>
          </button>
          {catDropdownOpen ? (
            <ul className="new-entry-cat-dropdown" role="listbox">
              <li role="presentation">
                <button
                  type="button"
                  role="option"
                  className={
                    !props.draft.category.trim() ? "new-entry-cat-option is-active" : "new-entry-cat-option"
                  }
                  onMouseDown={(e) => {
                    e.preventDefault();
                    props.onDraftChange({ category: "" });
                    setCatDropdownOpen(false);
                  }}
                >
                  (Boş)
                </button>
              </li>
              {catNames.map((n) => (
                <li key={n} role="presentation">
                  <button
                    type="button"
                    role="option"
                    className={
                      props.draft.category.trim() === n ? "new-entry-cat-option is-active" : "new-entry-cat-option"
                    }
                    onMouseDown={(e) => {
                      e.preventDefault();
                      props.onDraftChange({ category: n });
                      setCatDropdownOpen(false);
                    }}
                  >
                    {n}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      <label>
        Not
        <textarea
          rows={4}
          value={props.draft.note}
          onChange={(e) => props.onDraftChange({ note: e.target.value })}
        />
      </label>
    </div>
  );
}

function NewEntryModal(props: {
  draft: EntryFormDraft;
  onDraftChange: (patch: Partial<EntryFormDraft>) => void;
  categories: VaultData["categories"];
  passwordVisible: boolean;
  onPasswordVisibleChange: (v: boolean) => void;
  onGeneratePassword: () => void;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [props.onCancel]);

  return (
    <div
      className="modal-overlay modal-overlay--desktop new-entry-modal-overlay"
      role="presentation"
      onClick={props.onCancel}
    >
      <div
        className="modal modal--desktop wide new-entry-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-entry-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <h2 id="new-entry-title">Yeni Kayıt</h2>
        </header>
        <EntryFormFields
          idPrefix="new"
          draft={props.draft}
          onDraftChange={props.onDraftChange}
          categories={props.categories}
          passwordVisible={props.passwordVisible}
          onPasswordVisibleChange={props.onPasswordVisibleChange}
          onGeneratePassword={props.onGeneratePassword}
          error={props.error}
          autoFocusTitle
        />
        <div className="new-entry-modal__footer">
          <button type="button" className="btn-primary" onClick={props.onSave}>
            Kaydet
          </button>
          <button type="button" className="btn-toolbar" onClick={props.onCancel}>
            İptal
          </button>
        </div>
      </div>
    </div>
  );
}

function EditEntryModal(props: {
  draft: EntryFormDraft;
  onDraftChange: (patch: Partial<EntryFormDraft>) => void;
  categories: VaultData["categories"];
  passwordVisible: boolean;
  onPasswordVisibleChange: (v: boolean) => void;
  onGeneratePassword: () => void;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [props.onCancel]);

  return (
    <div
      className="modal-overlay modal-overlay--desktop new-entry-modal-overlay"
      role="presentation"
      onClick={props.onCancel}
    >
      <div
        className="modal modal--desktop wide new-entry-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-entry-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <h2 id="edit-entry-title">Kaydı Düzenle</h2>
        </header>
        <EntryFormFields
          idPrefix="edit"
          draft={props.draft}
          onDraftChange={props.onDraftChange}
          categories={props.categories}
          passwordVisible={props.passwordVisible}
          onPasswordVisibleChange={props.onPasswordVisibleChange}
          onGeneratePassword={props.onGeneratePassword}
          error={props.error}
          autoFocusTitle={false}
        />
        <div className="new-entry-modal__footer">
          <button type="button" className="btn-primary" onClick={props.onSave}>
            Kaydet
          </button>
          <button type="button" className="btn-toolbar" onClick={props.onCancel}>
            İptal
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsModal(props: {
  initial: AppSettings;
  busy: boolean;
  onClose: () => void;
  onSave: (s: AppSettings) => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
}) {
  const [draft, setDraft] = useState<AppSettings>(props.initial);
  useEffect(() => {
    setDraft(props.initial);
  }, [props.initial]);
  return (
    <div className="modal-overlay modal-overlay--desktop" onClick={props.onClose}>
      <div className="modal modal--desktop wide" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>Ayarlar</h2>
          <button type="button" className="btn-toolbar" onClick={props.onClose}>
            Kapat
          </button>
        </header>
        <div className="modal-body">
          <label>
            Tema
            <select
              value={draft.theme}
              onChange={(e) =>
                setDraft({ ...draft, theme: e.target.value as AppSettings["theme"] })
              }
            >
              <option value="dark">Koyu</option>
              <option value="light">Açık</option>
            </select>
          </label>
          <label>
            Otomatik kilit (dakika)
            <select
              value={draft.autoLockMinutes}
              onChange={(e) =>
                setDraft({ ...draft, autoLockMinutes: Number(e.target.value) })
              }
            >
              {[5, 10, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            Varsayılan Excel modu
            <select
              value={draft.defaultExcelMode}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  defaultExcelMode: e.target.value as AppSettings["defaultExcelMode"],
                })
              }
            >
              <option value="safe">Güvenli (şifresiz)</option>
              <option value="full">Tam (şifre dahil)</option>
            </select>
          </label>
          <label>
            Pano temizleme (saniye, boş = kapalı)
            <select
              value={draft.clearClipboardSeconds ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                setDraft({
                  ...draft,
                  clearClipboardSeconds:
                    v === "" ? null : (Number(v) as 15 | 30 | 60),
                });
              }}
            >
              <option value="">Kapalı</option>
              <option value="15">15</option>
              <option value="30">30</option>
              <option value="60">60</option>
            </select>
          </label>
          <div className="backup-actions">
            <button type="button" className="btn-toolbar" disabled={props.busy} onClick={props.onExportBackup}>
              Yedek Al
            </button>
            <button type="button" className="btn-toolbar" disabled={props.busy} onClick={props.onImportBackup}>
              Yedekten Geri Yükle
            </button>
          </div>
        </div>
        <footer className="modal-foot">
          <button
            type="button"
            className="btn-primary"
            disabled={props.busy}
            onClick={() => props.onSave(draft)}
          >
            Kaydet
          </button>
        </footer>
      </div>
    </div>
  );
}
