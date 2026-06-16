import type { Category, VaultData } from "./types";

const NAMES = [
  "Sunucu",
  "Domain",
  "Pazaryeri",
  "Ödeme",
  "Mail",
  "Proje",
  "Müşteri",
  "Diğer",
] as const;

function slug(name: string): string {
  return `default-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

/** Ana süreçteki varsayılan kategorilerle aynı kimlikler */
export function defaultCategories(): Category[] {
  const createdAt = new Date().toISOString();
  return NAMES.map((name) => ({
    id: slug(name),
    name,
    createdAt,
    isDefault: true,
  }));
}

export function emptyVault(): VaultData {
  return {
    entries: [],
    categories: defaultCategories(),
    updatedAt: new Date().toISOString(),
  };
}

/** Yeni kullanıcı kategorisi (ana süreçteki legacy-* şeması). */
export function appendCustomCategory(categories: Category[], rawName: string): Category[] {
  const name = rawName.trim();
  if (!name) return categories;
  if (categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
    return categories;
  }
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return [
    ...categories,
    {
      id: `legacy-${key}-${categories.length}`,
      name,
      createdAt: new Date().toISOString(),
      isDefault: false,
    },
  ];
}
