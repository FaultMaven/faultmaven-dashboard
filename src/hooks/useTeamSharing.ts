import { useCallback, useEffect, useMemo, useState } from 'react';
import { listTeams, type Team } from '../lib/api';
import { authManager } from '../lib/auth';
import { useAvailableScopes } from './useAvailableScopes';

export interface TeamSharing {
  /**
   * True when the deployment reports the `team` scope — i.e. team sharing is
   * wired (a Cloud collaboration feature) AND the caller belongs to at least
   * one Team. All team UI (badges, filter, share action) gates on this, so it
   * is hidden in standalone and until Cloud multi-tenancy is live.
   */
  enabled: boolean;
  /** Teams the caller belongs to (empty until `enabled`). */
  teams: Team[];
  /** team_id → name, for resolving `shared_team_ids` to labels. */
  teamsById: Map<string, string>;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
}

// Cached process-wide for the session, mirroring useAvailableScopes: the team
// roster changes rarely, and both hooks refetch on window focus so a user added
// to a team mid-session sees it without a full reload. Like there, it goes when the
// account leaves, and an answer asked for before that is dropped. A view reads it from
// here and keeps no copy to show: the scopes, evicted too, render it again.
let cachedTeams: Team[] | null = null;
let evictions = 0;
authManager.onAuthCleared(() => {
  evictions++;
  cachedTeams = null;
});
const NO_TEAMS: Team[] = [];

/**
 * Team-sharing capability + the caller's team roster (ADR-013 §D4).
 *
 * `/teams` is only fetched once the `team` scope is reported, so a standalone
 * deployment (no teams) never makes the call.
 */
export function useTeamSharing(): TeamSharing {
  const { scopes, loading: scopesLoading } = useAvailableScopes();
  const enabled = scopes.includes('team');

  const teams = (enabled && cachedTeams) || NO_TEAMS;
  const [, renderFetched] = useState(cachedTeams);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchTeams = useCallback(async () => {
    const asked = evictions;
    setLoading(true);
    setError(null);
    try {
      const fetched = await listTeams();
      if (asked !== evictions) return;
      cachedTeams = fetched;
      renderFetched(fetched);
    } catch (e) {
      if (asked === evictions) setError(e instanceof Error ? e.message : 'Failed to load teams');
    } finally {
      if (asked === evictions) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (cachedTeams === null) void fetchTeams();
    const onFocus = () => void fetchTeams();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, fetchTeams]);

  const teamsById = useMemo(
    () => new Map(teams.map((t) => [t.team_id, t.name])),
    [teams]
  );

  return {
    enabled,
    teams,
    teamsById,
    loading: (enabled && loading) || scopesLoading,
    error,
    refetch: fetchTeams,
  };
}
