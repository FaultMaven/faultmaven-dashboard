import { installPageSingletons, loadCopilotUi } from './pageSingletons';
import { createWebHostEndpoints, createWebHostStore } from './webHost';

/**
 * Remove a case that `userId` deleted from what the panel keeps in this browser, on a
 * page that never mounted one too. Only after the server's word that it is deleted.
 *
 * Never rejects, and says nothing to the user: the case IS deleted, and a failure here
 * must not read as a failed delete. What stayed (the package did not load, or the browser
 * refused: the store swallows that) is a copy only this account's panel reads, and the
 * package forgets it when it next finds the case gone. Signed in as somebody else by
 * then, the package leaves their data alone.
 */
export async function forgetDeletedCase(userId: string, caseId: string): Promise<void> {
  try {
    const ui = await loadCopilotUi();
    installPageSingletons(ui, { store: createWebHostStore(), endpoints: createWebHostEndpoints() });
    await ui.forgetStoredCase(userId, caseId);
  } catch (error: unknown) {
    console.warn('A deleted case may still be stored in this browser', error);
  }
}
