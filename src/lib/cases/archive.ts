/**
 * An archived case (FaultMaven/faultmaven#3576), and the one door to
 * `@faultmaven/copilot-ui/archive`, whose sentences the docked panel shows too.
 * Never the package entry (see `deleting.ts`).
 */
import { createContext } from 'react';
import { APIError } from '../knowledge/errors';

export { archivingNotice, caseArchivedNotice, OPEN_RECORD_LABEL } from '@faultmaven/copilot-ui/archive';

export const ARCHIVED_DRIVER_TEXT = 'This case is archived, so its driver cannot be changed.';
export const ARCHIVED_SHARE_TEXT = 'This case is archived, so it cannot be shared with another team.';
export const ARCHIVED_OPERATOR_TEXT = 'This case is archived. Its content cannot be opened here.';
/** The archiving was undone, and showing that would take the kept panel's text away. */
export const UNDONE_TEXT = 'This case is no longer archived. Copy what you have not sent, then reload the page.';

/** Above the record. The day is the viewer's, written as the package writes it. */
export function recordNotice(archivedAt: string): string {
  const day = new Date(archivedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  return `This case was archived on ${day}. You can read and download its record, but nothing can be added to it.`;
}

/** 409 `CASE_ARCHIVED`: a write, or a read of the case's content, that no retry can change. */
export function isArchivedRefusal(err: unknown): boolean {
  return err instanceof APIError && err.errorCode === 'CASE_ARCHIVED';
}

/** Tells the page that a read of the case's content was refused because it is archived. */
export const CaseArchivedContext = createContext<() => void>(() => {});
