import { useCallback } from 'react';
import CopilotPanelMount from '../copilot/CopilotPanelMount';
import { usePrefersExtensionForChat } from '../hooks/useChatSurface';
import type { PanelPlace } from '../lib/cases/conversationSurface';

/** What the case page and its panel tell each other, wherever the panel stands. */
export interface CasePanelProps {
  /** The panel changed a case; the page re-reads its own. */
  onCaseChanged?: (caseId: string) => void;
  /** "Open the record" in the panel, for the case open in it. */
  onOpenRecord?: (caseId: string) => void;
  /** The page knows that this case is archived. */
  archived?: boolean;
  /** Where the rendered panel stands, and null as it goes. Stable: an effect input. */
  onPanelAt?: (place: PanelPlace | null) => void;
}

/**
 * The built-in Copilot panel, opened on one existing case.
 *
 * Extracted because two places mount it — the dock and the Transcript tab's
 * live arm — and every one of the decisions below is easy to get right in one
 * of them and forget in the other.
 */
export function CasePanelMount({
  caseId,
  readOnly,
  place,
  visible,
  onPanelAt,
  ...panel
}: CasePanelProps & {
  caseId: string;
  readOnly: boolean;
  place: PanelPlace;
  /** On screen right now — not merely mounted. Drives the D0 advertisement. */
  visible: boolean;
}) {
  // Chat moved to the extension leaves only an archived case's panel here, and
  // that one must not hold the extension's own back.
  const prefersExtension = usePrefersExtensionForChat();
  const onRendered = useCallback(
    (rendered: boolean) => onPanelAt?.(rendered ? place : null),
    [onPanelAt, place],
  );
  return (
    // `h-full min-h-0`, never a viewport fraction or a fixed floor. The panel
    // takes the room its container has left it; naming its own height is what
    // put the composer below the fold (see CaseDetailPage).
    <div className="h-full min-h-0" data-testid="case-panel-holder">
      {/* `key` because the panel applies `initialCase` ONCE, at its own mount:
          React Router keeps the surrounding components alive across a `:caseId`
          change, so without a remount a move from one case to the next would
          leave the previous case's transcript on screen. */}
      <CopilotPanelMount
        key={caseId}
        initialCase={{ kind: 'existing', caseId, readOnly }}
        visible={visible && !prefersExtension}
        onRendered={onRendered}
        {...panel}
      />
    </div>
  );
}
