// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveBoardData } from '@/lib/cradle-live/types';

vi.mock('@/lib/actions/dispatch-live-map-actions', () => ({ getCrmDriverRouteAction: vi.fn() }));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: React.PropsWithChildren<{ href: string }>) => <a href={href} {...props}>{children}</a> }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));

import { CradleLiveBoard } from '@/components/features/cradle-live/cradle-live-board';

afterEach(() => {
  cleanup();
  router.refresh.mockReset();
  vi.useRealTimers();
});

function unavailableFeed(): LiveBoardData {
  return {
    branch: 'Sample Branch', businessDate: '2026-10-26', refreshedAt: new Date().toISOString(),
    bookings: null, summaryTotal: null, collectionToday: null, cashDrawer: null, expenses: null,
    staff: null, rosterSummary: null, attendanceRows: null, availableCount: null, trips: null,
    rooms: null, roomsWithSpace: null, availableSpaces: null, issues: null, events: null,
    errors: ['Operational issue feed unavailable'],
  };
}

describe('Cradle Live feed health', () => {
  it('shows unavailable diagnostics and never calls an unknown issue feed healthy', () => {
    render(<CradleLiveBoard initial={unavailableFeed()} />);
    expect(document.body.textContent).toContain('Needs verification · 0 min ago');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Operational issue feed unavailable');
    expect(document.body.textContent).toContain('Issue summary unavailable');
    expect(document.body.textContent).not.toContain('No unresolved issues from connected feeds');
  });

  it('keeps one slow refresh in flight and never refreshes on a timer', async () => {
    vi.useFakeTimers();
    const firstRequest = Promise.withResolvers<void>();
    const initial = unavailableFeed();

    function Wallboard() {
      const [revision, setRevision] = React.useState(0);
      router.refresh.mockImplementation(() => setRevision((value) => value + 1));
      if (revision === 1) React.use(firstRequest.promise);
      return <CradleLiveBoard initial={initial} />;
    }

    render(<React.Suspense fallback={null}><Wallboard /></React.Suspense>);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(130_000);
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstRequest.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60_000);
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
