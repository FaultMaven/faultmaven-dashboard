import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/api', () => ({ getUserPreferences: vi.fn(), saveUserPreferences: vi.fn() }));

import { RunbookDefaults } from '../../components/RunbookDefaults';
import { getUserPreferences, saveUserPreferences, type UserPreferences } from '../../lib/api';
import { APIError } from '../../lib/knowledge/errors';

const read = vi.mocked(getUserPreferences);
const put = vi.mocked(saveUserPreferences);

const prefs = (
  use_runbooks: boolean | null,
  use_builtin_runbooks: boolean | null,
  defaults = { use_runbooks: true, use_builtin_runbooks: true },
): UserPreferences => ({ use_runbooks, use_builtin_runbooks, defaults });

const useBox = () => screen.findByRole('checkbox', { name: 'Use runbooks in investigations' });
const builtinBox = () => screen.getByRole('checkbox', { name: 'Include the built-in runbooks' });
const save = () => screen.getByRole('button', { name: /^Sav/ });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('what new cases start with', () => {
  it('a value never saved shows the deployment default', async () => {
    read.mockResolvedValue(prefs(null, null, { use_runbooks: true, use_builtin_runbooks: false }));
    render(<RunbookDefaults />);
    expect(await useBox()).toBeChecked();
    expect(builtinBox()).not.toBeChecked();
    expect(screen.getByText('Cases you already have keep their own setting.')).toBeInTheDocument();
  });

  it('a saved value outranks the default, false included', async () => {
    read.mockResolvedValue(prefs(false, true));
    render(<RunbookDefaults />);
    expect(await useBox()).not.toBeChecked();
  });

  it('sends null for the box the user left alone', async () => {
    read.mockResolvedValue(prefs(null, null));
    put.mockResolvedValue(prefs(null, false));
    render(<RunbookDefaults />);
    await useBox();
    fireEvent.click(builtinBox());
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByText('Saved.')).toBeInTheDocument());
    expect(put).toHaveBeenCalledExactlyOnceWith({ use_runbooks: null, use_builtin_runbooks: false });
    expect(builtinBox()).not.toBeChecked();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
  });

  it('Cancel puts the box back and keeps the focus', async () => {
    read.mockResolvedValue(prefs(null, null));
    render(<RunbookDefaults />);
    await useBox();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(builtinBox());
    cancel.focus();
    fireEvent.click(cancel);
    expect(builtinBox()).toBeChecked();
    expect(cancel).toHaveFocus();
    expect(put).not.toHaveBeenCalled();
  });

  it('sends both when both changed', async () => {
    read.mockResolvedValue(prefs(null, null));
    put.mockResolvedValue(prefs(false, false));
    render(<RunbookDefaults />);
    const use = await useBox();
    fireEvent.click(builtinBox());
    fireEvent.click(use);
    await act(async () => {
      fireEvent.click(save());
    });
    expect(put).toHaveBeenCalledExactlyOnceWith({ use_runbooks: false, use_builtin_runbooks: false });
  });

  it('a refused repeat of what is stored counts as saved; any other does not', async () => {
    const refusal = new APIError('Duplicate request', 409, 'DUPLICATE_REQUEST', undefined, 9);
    read.mockResolvedValue(prefs(null, null));
    put.mockRejectedValue(refusal);
    render(<RunbookDefaults />);
    await useBox();
    fireEvent.click(builtinBox());
    await act(async () => {
      fireEvent.click(save());
    });
    expect(screen.getByText('Not saved yet. Try again in 9 seconds.')).toBeInTheDocument();
    expect(builtinBox()).not.toBeChecked();

    read.mockResolvedValue(prefs(null, false));
    await act(async () => {
      fireEvent.click(save());
    });
    expect(screen.getByText('Saved.')).toBeInTheDocument();
  });

  it('shows nothing when the preferences cannot be read', async () => {
    read.mockRejectedValue(new APIError('Not Found', 404));
    const { container } = render(<RunbookDefaults />);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
  });
});
