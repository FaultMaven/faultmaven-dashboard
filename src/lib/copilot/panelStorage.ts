/**
 * Namespace for the panel's own keys in this viewer's `localStorage`.
 *
 * Distinct from the `faultmaven_` prefix the Dashboard's auth storage adapter
 * uses (`lib/storage.ts`), so the two keyspaces cannot collide: the panel
 * persists conversation caches and titles under names it chose for extension
 * `storage.local`, where nothing else lives, and this app's own keys were
 * chosen with no knowledge of them.
 *
 * Import-free: the sign-out path reads it, and must not load the panel.
 */
export const PANEL_STORAGE_NAMESPACE = 'fm.copilot.';

/** Remove everything the panel stored. Never throws; a key that will not go does not keep the others. */
export function removePanelStorage(): void {
  try {
    // All keys first: removing while walking by index would skip some.
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(PANEL_STORAGE_NAMESPACE))) {
      try {
        localStorage.removeItem(key);
      } catch {
        // The others still go.
      }
    }
  } catch {
    // localStorage missing or blocked: nothing can be removed.
  }
}
