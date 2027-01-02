import type * as CopilotUi from '@faultmaven/copilot-ui';
import type { HostCapabilities } from '@faultmaven/copilot-ui';
import { authManager } from '../lib/auth/AuthManager';

/**
 * The Copilot UI singletons that belong to the PAGE, not to a session.
 *
 * The package needs three module singletons installed before anything reads
 * them. Two of them describe the document: the store is this page's
 * `localStorage`, and the endpoints are its build config. Neither changes while
 * the page is open, and neither has anything to do with who is signed in.
 *
 * Tying them to a component's lifetime was a category error with a real cost.
 * The shell unmounts the panel on sign-out — and the package's purge of the
 * signed-out user's data is still running at that moment, fire-and-forget,
 * under a lock and across several store-backed steps. An unmount that pulled
 * the store out from under it made every step throw `No HostStore installed` and left most of
 * `fm.copilot.*` behind: exactly the residue the purge exists to remove,
 * recreated by the cleanup meant to be tidy.
 *
 * So they are installed once per document and never cleared. The third
 * singleton, the transport, closes over a session's credential, so every mount
 * installs its own over the last one.
 */
type PackageInstallers = {
  setHostStore: (store: HostCapabilities['store']) => void;
  setHostEndpoints: (endpoints: HostCapabilities['endpoints']) => void;
};

let installed = false;

/**
 * Install the page-lifetime singletons, at most once per document.
 *
 * Idempotent rather than guarded at the call site, because "has this page done
 * it" is the question — and a second mount would install equivalent values,
 * which makes doing nothing the correct answer rather than merely a cheap one.
 */
export function installPageSingletons(
  ui: PackageInstallers,
  capabilities: Pick<HostCapabilities, 'store' | 'endpoints'>,
): void {
  if (installed) return;
  ui.setHostStore(capabilities.store);
  ui.setHostEndpoints(capabilities.endpoints);
  installed = true;
}

/** The package as this page last asked for it; null while no panel ever did. */
let loaded: Promise<{ accountSignedOut: (userId: string) => void }> | null = null;

/**
 * Tell the package of every sign-out from now on, for the life of the page, and of an
 * account another one's sign-in replaces.
 *
 * What it holds in memory outlives the panel, and with no panel mounted it hears
 * nothing: a save still waiting would put the former account's data back. Called as
 * the package is asked for, not once it is there, so a sign-out during the load is
 * told too, as soon as it arrives. A page that never calls this never loads it.
 *
 * Who left comes with the event: AuthManager takes it from the identity this tab had
 * while the account was signed in, also where that account opened no panel. A mounted
 * panel hears the sign-out itself as well; twice does no harm.
 */
export function tellOfSignOuts(loading: NonNullable<typeof loaded>): void {
  const first = loaded === null;
  loaded = loading; // The last one: an earlier load can have failed.
  if (!first) return;
  authManager.onAuthCleared((leaving) => {
    // A load that failed left nothing in memory to forget.
    if (leaving) void loaded?.then((ui) => ui.accountSignedOut(leaving), () => {});
  });
}

/**
 * The one runtime import of the package (ADR-016 D3). Dynamic, so a page that neither
 * mounts a panel nor deletes a case never fetches it.
 */
export function loadCopilotUi(): Promise<typeof CopilotUi> {
  const loading = import('@faultmaven/copilot-ui');
  tellOfSignOuts(loading);
  return loading;
}

/** Test seam: a fresh document is a fresh module, but a test file is not. */
export function resetPageSingletonsForTests(): void {
  installed = false;
}
