import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MovieRating, Person } from '@/types/session';
import { useRealtimeSync } from '../useRealtimeSync';

const mocks = vi.hoisted(() => ({
  handlers: {} as Record<string, (payload: unknown) => void>,
  eq: vi.fn(),
  removeChannel: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    channel: () => {
      const channel = {
        on: (_event: string, filter: { table: string }, callback: (payload: unknown) => void) => {
          mocks.handlers[filter.table] = callback;
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: mocks.removeChannel,
    from: () => ({ select: () => ({ eq: mocks.eq }) }),
  },
}));

const initialPeople: Person[] = [{ id: 'alice', name: 'Alice', isPresent: true, movies: ['Alien'] }];
const initialMovies: MovieRating[] = [{
  proposalId: 'proposal-1', movieTitle: 'Alien', proposerId: 'alice', proposedBy: 'Alice',
  ratings: { alice: 5, bob: 4 }, comment: 'Watch this!',
}];
const rememberRecentlyWatched = vi.fn();

function useSession(sessionId = 'session-1') {
  const [people, setPeople] = useState(initialPeople);
  const [movies, setMovieRatings] = useState(initialMovies);
  const peopleRef = useRef(people);
  peopleRef.current = people;
  useRealtimeSync({ sessionId, setPeople, setMovieRatings, peopleRef, rememberRecentlyWatched });
  return { people, movies };
}

function emit(table: string, eventType: string, old: object, next: object = {}) {
  act(() => mocks.handlers[table]({ eventType, old, new: next }));
}

describe('useRealtimeSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers = {};
    mocks.eq.mockResolvedValue({ data: [], error: null });
  });

  it('removes a rating using the old row when the DELETE new row is empty', () => {
    const { result } = renderHook(() => useSession());
    emit('movie_ratings', 'DELETE', { id: 'rating-1', proposal_id: 'proposal-1', person_id: 'bob' });
    expect(result.current.movies[0].ratings).toEqual({ alice: 5 });
    expect(mocks.eq).not.toHaveBeenCalled();
  });

  it('clears a comment using the old row on DELETE', () => {
    const { result } = renderHook(() => useSession());
    emit('proposal_comments', 'DELETE', { id: 'comment-1', proposal_id: 'proposal-1' });
    expect(result.current.movies[0].comment).toBeUndefined();
  });

  it('removes a deleted person and their proposals with a primary-key-only payload', () => {
    const { result } = renderHook(() => useSession());
    emit('session_people', 'DELETE', { id: 'alice' });
    expect(result.current.people).toEqual([]);
    expect(result.current.movies).toEqual([]);
  });

  it('removes a deleted proposal from both the ratings and the proposer movie list', () => {
    const { result } = renderHook(() => useSession());
    emit('movie_proposals', 'DELETE', { id: 'proposal-1' });
    expect(result.current.movies).toEqual([]);
    expect(result.current.people[0].movies).toEqual([]);
  });

  it.each(['movie_ratings', 'proposal_comments'])('reloads session-scoped data for a primary-key-only %s deletion', async table => {
    mocks.eq.mockResolvedValue({ data: [{
      id: 'proposal-1', movie_ratings: [{ person_id: 'alice', rating: 5 }], proposal_comments: [],
    }], error: null });
    const { result } = renderHook(() => useSession());
    emit(table, 'DELETE', { id: 'deleted-row' });
    await waitFor(() => {
      if (table === 'movie_ratings') {
        expect(result.current.movies[0].ratings).toEqual({ alice: 5 });
        expect(result.current.movies[0].comment).toBe('Watch this!');
      } else {
        expect(result.current.movies[0].comment).toBeUndefined();
        expect(result.current.movies[0].ratings).toEqual({ alice: 5, bob: 4 });
      }
    });
    expect(mocks.eq).toHaveBeenCalledWith('session_id', 'session-1');
  });

  it('keeps state intact when refreshing a deletion fails', async () => {
    mocks.eq.mockResolvedValue({ data: null, error: { message: 'offline' } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useSession());
    emit('movie_ratings', 'DELETE', { id: 'rating-1' });
    await waitFor(() => expect(log).toHaveBeenCalled());
    expect(result.current.movies).toEqual(initialMovies);
    log.mockRestore();
  });

  it('preserves a remaining comment returned as a one-to-one object during a deletion refresh', async () => {
    mocks.eq.mockResolvedValue({ data: [{
      id: 'proposal-1', movie_ratings: [], proposal_comments: { comment: 'Still here' },
    }], error: null });
    const { result } = renderHook(() => useSession());
    emit('proposal_comments', 'DELETE', { id: 'another-comment' });
    await waitFor(() => expect(result.current.movies[0].comment).toBe('Still here'));
  });

  it('ignores refresh results after switching sessions', async () => {
    let resolveRefresh!: (value: object) => void;
    mocks.eq.mockReturnValue(new Promise(resolve => { resolveRefresh = resolve; }));
    const { result, rerender } = renderHook(({ sessionId }) => useSession(sessionId), {
      initialProps: { sessionId: 'session-1' },
    });
    emit('movie_ratings', 'DELETE', { id: 'rating-1' });
    rerender({ sessionId: 'session-2' });
    await act(async () => resolveRefresh({ data: [{ id: 'proposal-1', movie_ratings: [], proposal_comments: [] }], error: null }));
    expect(result.current.movies).toEqual(initialMovies);
    expect(mocks.removeChannel).toHaveBeenCalledOnce();
  });

  it('updates ratings and ignores people events for other sessions', () => {
    const { result } = renderHook(() => useSession());
    emit('movie_ratings', 'UPDATE', {}, { proposal_id: 'proposal-1', person_id: 'bob', rating: 2 });
    expect(result.current.movies[0].ratings.bob).toBe(2);
    emit('session_people', 'INSERT', {}, { id: 'other', session_id: 'session-2', name: 'Other', is_present: true });
    expect(result.current.people).toEqual(initialPeople);
  });
});
