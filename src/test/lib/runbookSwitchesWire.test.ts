import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/auth/AuthManager', () => ({
  authManager: { getAccessToken: vi.fn().mockResolvedValue('tok'), refreshTokens: vi.fn() },
}));

import { getUserPreferences, saveUserPreferences, setCaseRunbookUse } from '../../lib/api';
import { saveFailureMessage } from '../../lib/runbookSwitches';

const fetchMock = vi.fn();

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function sent() {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
  return {
    path: new URL(url, 'http://x').pathname,
    method: init?.method ?? 'GET',
    body: init?.body ? JSON.parse(init.body as string) : undefined,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('the requests the switches send', () => {
  const values = { use_runbooks: true, use_builtin_runbooks: false };

  it("sets a case's two values", async () => {
    fetchMock.mockResolvedValue(answer(200, values));
    await expect(setCaseRunbookUse('case/1', values)).resolves.toEqual(values);
    expect(sent()).toEqual({
      path: '/api/v1/cases/case%2F1/runbook-use',
      method: 'PUT',
      body: values,
    });
  });

  it('keeps a null in the saved preferences', async () => {
    const body = { use_runbooks: null, use_builtin_runbooks: false };
    fetchMock.mockResolvedValue(answer(200, { ...body, defaults: values }));
    await saveUserPreferences(body);
    expect(sent()).toEqual({ path: '/api/v1/auth/me/preferences', method: 'PUT', body });
  });

  it('reads the preferences', async () => {
    fetchMock.mockResolvedValue(answer(200, { ...values, defaults: values }));
    await expect(getUserPreferences()).resolves.toMatchObject({ defaults: values });
    expect(sent()).toMatchObject({ path: '/api/v1/auth/me/preferences', method: 'GET' });
  });

  it('a refused repeat says when to try again, from the response headers', async () => {
    fetchMock.mockResolvedValue(
      answer(409, { detail: 'dup' }, { 'x-error-code': 'DUPLICATE_REQUEST', 'Retry-After': '17' }),
    );
    const refusal = await setCaseRunbookUse('c', values).catch((e: unknown) => e);
    expect(saveFailureMessage(refusal)).toBe('Not saved yet. Try again in 17 seconds.');
  });
});
