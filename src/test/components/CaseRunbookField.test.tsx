import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/api', () => ({ setCaseRunbookUse: vi.fn() }));

import { CaseRunbookField } from '../../components/CaseRunbookField';
import { setCaseRunbookUse } from '../../lib/api';
import { APIError } from '../../lib/knowledge/errors';

const put = vi.mocked(setCaseRunbookUse);

const ALL = { use_runbooks: true, use_builtin_runbooks: true };
const OWN = { use_runbooks: true, use_builtin_runbooks: false };
const NONE = { use_runbooks: false, use_builtin_runbooks: true };

function show(props: Partial<Parameters<typeof CaseRunbookField>[0]> = {}) {
  const onSaved = vi.fn();
  const onCaseStale = vi.fn();
  const view = render(
    <CaseRunbookField
      caseId="case-1"
      values={ALL}
      mayChange
      onSaved={onSaved}
      onCaseStale={onCaseStale}
      {...props}
    />,
  );
  return { onSaved, onCaseStale, ...view };
}

const change = () => screen.queryByRole('button', { name: 'Change runbook use' });
const useBox = () => screen.getByRole('checkbox', { name: 'Use runbooks in this investigation' });
const builtinBox = () => screen.getByRole('checkbox', { name: 'Include the built-in runbooks' });
const save = () => screen.getByRole('button', { name: /^Sav/ });
const openPanel = () => fireEvent.click(change()!);

beforeEach(() => {
  vi.resetAllMocks();
});

describe('what every reader sees', () => {
  it.each([
    [ALL, 'on'],
    [OWN, 'on, without the built-in ones'],
    [NONE, 'off'],
    [{ use_runbooks: false, use_builtin_runbooks: false }, 'off'],
  ])('%o reads "%s", the same for the driver and for anyone else', (values, words) => {
    for (const mayChange of [true, false]) {
      const { unmount } = show({ values, mayChange });
      expect(screen.getByTestId('case-runbook-field')).toHaveTextContent(`Runbooks: ${words}`);
      expect(screen.getByTestId('case-runbook-use').textContent).toBe(words);
      expect(change() !== null).toBe(mayChange);
      unmount();
    }
  });

  it('says nothing on a core that does not send the two values', () => {
    const { container } = show({ values: {} });
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the driver changes them', () => {
  it('saves nothing until something differs', () => {
    show();
    openPanel();
    expect(screen.getByText('Applies from the next message.')).toBeInTheDocument();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(save());
    fireEvent.click(builtinBox());
    expect(save()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(builtinBox());
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(save());
    expect(put).not.toHaveBeenCalled();
  });

  it('sends both values, and the second keeps its own while the first is off', async () => {
    put.mockResolvedValue(NONE);
    const { onSaved, rerender } = show();
    openPanel();
    fireEvent.click(useBox());
    expect(builtinBox()).toBeDisabled();
    expect(builtinBox()).toBeChecked();
    fireEvent.click(save());

    await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith('case-1', NONE));
    expect(put).toHaveBeenCalledExactlyOnceWith('case-1', NONE);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    // "Saved." stands beside the values that were saved, and no others: the
    // next driver may change them while this page is open.
    const status = screen.getByTestId('case-runbook-status');
    const page = (values: typeof ALL) => (
      <CaseRunbookField caseId="case-1" values={values} mayChange onSaved={onSaved} onCaseStale={vi.fn()} />
    );
    rerender(page(NONE));
    expect(status).toHaveTextContent('Saved.');
    rerender(page(OWN));
    expect(status.textContent).toBe('');
  });

  it('Cancel puts the boxes back', () => {
    show();
    openPanel();
    fireEvent.click(useBox());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    openPanel();
    expect(useBox()).toBeChecked();
    expect(put).not.toHaveBeenCalled();
  });

  it('keeps the panel, and the choice, while a save runs', async () => {
    let answer: (v: typeof OWN) => void = () => {};
    put.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    show();
    openPanel();
    fireEvent.click(builtinBox());
    fireEvent.click(save());
    fireEvent.click(save());
    fireEvent.click(useBox());
    fireEvent.keyDown(useBox(), { key: 'Escape' });
    openPanel();
    expect(useBox()).toBeChecked();
    expect(put).toHaveBeenCalledTimes(1);
    await act(async () => answer(OWN));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('moves focus to the line when the control goes while focus is in it', () => {
    const { rerender } = show();
    openPanel();
    useBox().focus();
    rerender(
      <CaseRunbookField
        caseId="case-1"
        values={ALL}
        mayChange={false}
        onSaved={vi.fn()}
        onCaseStale={vi.fn()}
      />,
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('case-runbook-use')).toHaveFocus();
  });
});

describe('a refusal', () => {
  async function refusedWith(err: unknown) {
    put.mockRejectedValue(err);
    const view = show();
    openPanel();
    fireEvent.click(builtinBox());
    await act(async () => {
      fireEvent.click(save());
    });
    return view;
  }

  it.each([
    [403, 'CASE_NOT_DRIVER', 'You no longer drive this case.'],
    [404, undefined, ''],
    [409, 'CASE_TERMINAL', 'This case is finished; its settings can no longer change.'],
    [409, 'CASE_ARCHIVED', 'This case is finished; its settings can no longer change.'],
    [409, 'CASE_VERSION_CONFLICT', 'The case changed. Try again.'],
    [409, 'CASE_DELETE_IN_PROGRESS', ''],
  ])('%s %s closes the panel, re-reads the case and says "%s"', async (status, code, words) => {
    const { onSaved, onCaseStale } = await refusedWith(new APIError('server words', status, code));
    expect(onCaseStale).toHaveBeenCalledExactlyOnceWith('case-1');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('case-runbook-status').textContent).toBe(words);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('goes when the case is handed back to the reader', async () => {
    const { rerender } = await refusedWith(new APIError('server words', 403, 'CASE_NOT_DRIVER'));
    const page = (mayChange: boolean) => (
      <CaseRunbookField caseId="case-1" values={ALL} mayChange={mayChange} onSaved={vi.fn()} onCaseStale={vi.fn()} />
    );
    const status = screen.getByTestId('case-runbook-status');
    rerender(page(false));
    expect(status).toHaveTextContent('You no longer drive this case.');
    rerender(page(true));
    expect(status.textContent).toBe('');
  });

  it('any other failure keeps the panel and the choice, with the words', async () => {
    const { onCaseStale } = await refusedWith(new APIError('Upstream is down', 503));
    expect(screen.getByText('Upstream is down')).toBeInTheDocument();
    expect(builtinBox()).not.toBeChecked();
    expect(save()).toHaveAttribute('aria-disabled', 'false');
    expect(onCaseStale).not.toHaveBeenCalled();
  });
});

describe('the panel near the edge of a narrow window', () => {
  const openAt = (right: number) => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ right } as DOMRect);
    show();
    openPanel();
    const { left } = screen.getByRole('group', { name: 'Runbooks in this investigation' }).style;
    vi.restoreAllMocks();
    return left;
  };

  it('moves left by what would be cut off, and stays put when it fits', () => {
    expect(openAt(415)).toBe('-33px');
    cleanup();
    expect(openAt(380)).toBe('');
  });
});
