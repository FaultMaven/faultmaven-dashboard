// The signed-in account's own preferences (`/auth/me/preferences`, contract 19.14.0)

import type { components } from '../types/api.generated';
import { makeAuthenticatedRequest } from './knowledge/client';
import { handleAPIResponse } from './knowledge/errors';

/** What the account's new cases start with; `defaults` stands in for a `null`. */
export type UserPreferences = components['schemas']['UserPreferences'];

type UserPreferencesUpdate = components['schemas']['UserPreferencesUpdate'];

const PREFERENCES_PATH = '/api/v1/auth/me/preferences';

export async function getUserPreferences(): Promise<UserPreferences> {
  const response = await makeAuthenticatedRequest(PREFERENCES_PATH);
  await handleAPIResponse(response, 'Failed to read your preferences');
  return response.json();
}

/** Both values are sent; `null` follows the deployment's default. No existing case changes. */
export async function saveUserPreferences(body: UserPreferencesUpdate): Promise<UserPreferences> {
  const response = await makeAuthenticatedRequest(PREFERENCES_PATH, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  await handleAPIResponse(response, 'Failed to save your preferences');
  return response.json();
}
