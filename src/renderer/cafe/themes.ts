import type { CafeTheme } from './theme';

// Load all themes eagerly
const themeModules = import.meta.glob<CafeTheme>('./themes/*/theme.json', {
  eager: true,
  import: 'default'
});

export const THEMES: CafeTheme[] = Object.values(themeModules);

/**
 * Returns the theme with the given id, or corner-cafe if not found.
 */
export function themeFor(id: string | undefined): CafeTheme {
  if (!id) return THEMES[0] || fallback();
  return THEMES.find(t => t.manifest.id === id) || THEMES[0] || fallback();
}

function fallback(): CafeTheme {
  // This should never happen in production but provides a type-safe fallback
  throw new Error('No themes found');
}

// Asset URL map from glob
const assetModules = import.meta.glob<string>('./themes/*/assets/**/*.{glb,png,ogg}', {
  eager: true,
  query: '?url',
  import: 'default'
});

/**
 * Returns the asset URL for a file in a theme's assets/ folder.
 * Throws if the file is not found.
 */
export function assetUrl(theme: CafeTheme, file: string): string {
  const key = `./themes/${theme.manifest.id}/assets/${file}`;
  const url = assetModules[key];
  if (!url) {
    throw new Error(`Asset not found: ${file} in theme ${theme.manifest.id}`);
  }
  return url;
}
