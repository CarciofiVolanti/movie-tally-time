import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Person, MovieRating } from "@/types/session";
import type { RecentlyWatchedMovie } from "@/types/session";
import type { Tables } from "@/integrations/supabase/types";

interface UseRealtimeSyncConfig {
  sessionId: string | null;
  setMovieRatings: Dispatch<SetStateAction<MovieRating[]>>;
  setPeople: Dispatch<SetStateAction<Person[]>>;
  peopleRef: MutableRefObject<Person[]>;
  rememberRecentlyWatched: (movie: RecentlyWatchedMovie) => void;
}

// The deployed unique proposal relationship can be returned as an object,
// while the checked-in database types describe it as an array.
const getCommentText = (
  comments: Pick<Tables<'proposal_comments'>, 'comment'> | Pick<Tables<'proposal_comments'>, 'comment'>[] | null
) => (Array.isArray(comments) ? comments[0] : comments)?.comment || undefined;

export const useRealtimeSync = ({
  sessionId,
  setMovieRatings,
  setPeople,
  peopleRef,
  rememberRecentlyWatched,
}: UseRealtimeSyncConfig) => {
  useEffect(() => {
    if (!sessionId) return;

    let active = true;
    // DELETE events may contain only the primary key, even when other events
    // include the full row. Reload the affected collection within this session.
    const refreshDeletedRows = async (collection: 'ratings' | 'comments') => {
      const { data, error } = await supabase
        .from('movie_proposals')
        .select('id, movie_ratings(person_id, rating), proposal_comments(comment)')
        .eq('session_id', sessionId);
      if (!active) return;
      if (error) {
        console.error('Failed to refresh realtime deletions:', error);
        return;
      }
      if (!data) return;
      const proposals = new Map(data.map(proposal => [proposal.id, proposal]));
      setMovieRatings(current => current.map(movie => {
        const proposal = proposals.get(movie.proposalId);
        if (!proposal) return movie;
        return collection === 'ratings'
          ? { ...movie, ratings: Object.fromEntries(proposal.movie_ratings.map(r => [r.person_id, r.rating])) }
          : { ...movie, comment: getCommentText(proposal.proposal_comments) };
      }));
    };

    const channel = supabase
      .channel(`session-${sessionId}`)

      .on<Tables<'movie_ratings'>>('postgres_changes', { event: '*', schema: 'public', table: 'movie_ratings' }, (payload) => {
        const data = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (payload.eventType === 'DELETE' && (!data.proposal_id || !data.person_id)) {
          void refreshDeletedRows('ratings');
          return;
        }
        const proposalId = data.proposal_id;
        if (!proposalId) return;
        setMovieRatings(currentRatings => {
          if (!currentRatings.some(m => m.proposalId === proposalId)) return currentRatings;
          return currentRatings.map(movie => {
            if (movie.proposalId !== proposalId) return movie;
            const newRatings = { ...movie.ratings };
            if (payload.eventType === 'DELETE') {
              const personId = payload.old.person_id;
              if (personId) delete newRatings[personId];
            } else {
              const { person_id, rating } = payload.new;
              newRatings[person_id] = rating;
            }
            return { ...movie, ratings: newRatings };
          });
        });
      })

      .on<Tables<'session_people'>>('postgres_changes', { event: '*', schema: 'public', table: 'session_people' }, (payload) => {
        const data = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (data.session_id && data.session_id !== sessionId) return;

        if (payload.eventType === 'INSERT') {
          const data = payload.new;
          setPeople(prev => {
            if (prev.some(p => p.id === data.id)) return prev;
            return [...prev, { id: data.id, name: data.name, movies: [], isPresent: data.is_present }];
          });
        } else if (payload.eventType === 'UPDATE') {
          const data = payload.new;
          setPeople(prev => prev.map(p =>
            p.id === data.id ? { ...p, name: data.name, isPresent: data.is_present } : p
          ));
        } else if (payload.eventType === 'DELETE') {
          setPeople(prev => prev.filter(p => p.id !== data.id));
          setMovieRatings(prev => prev.filter(m => m.proposerId !== data.id));
        }
      })

      .on<Tables<'movie_proposals'>>('postgres_changes', { event: '*', schema: 'public', table: 'movie_proposals' }, (payload) => {
        const data = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (data.session_id && data.session_id !== sessionId) return;

        if (payload.eventType === 'INSERT') {
          const data = payload.new;
          setMovieRatings(prev => {
            if (prev.some(m => m.proposalId === data.id)) return prev;
            const proposer = peopleRef.current.find(p => p.id === data.person_id);
            return [...prev, {
              movieTitle: data.movie_title,
              proposedBy: proposer?.name || 'Unknown',
              ratings: {},
              proposalId: data.id,
              proposerId: data.person_id,
              createdAt: data.created_at,
              details: data.poster ? {
                poster: data.poster, genre: data.genre, runtime: data.runtime,
                year: data.year, director: data.director, plot: data.plot,
                imdbRating: data.imdb_rating, imdbId: data.imdb_id,
              } : undefined,
            }];
          });
          setPeople(prev => prev.map(p =>
            p.id === data.person_id
              ? { ...p, movies: Array.from(new Set([...p.movies, data.movie_title])) }
              : p
          ));
        } else if (payload.eventType === 'UPDATE') {
          const data = payload.new;
          setMovieRatings(prev => prev.map(m =>
            m.proposalId === data.id
              ? {
                  ...m,
                  movieTitle: data.movie_title,
                  createdAt: data.created_at ?? m.createdAt,
                  details: data.poster ? {
                    poster: data.poster, genre: data.genre, runtime: data.runtime,
                    year: data.year, director: data.director, plot: data.plot,
                    imdbRating: data.imdb_rating, imdbId: data.imdb_id,
                  } : m.details,
                }
              : m
          ));
        } else if (payload.eventType === 'DELETE') {
          const deletedId = payload.old.id;
          setMovieRatings(prev => {
            const movieToDelete = prev.find(m => m.proposalId === deletedId);
            if (movieToDelete) {
              const title = movieToDelete.movieTitle;
              setPeople(peoplePrev => peoplePrev.map(p => ({
                ...p,
                movies: p.movies.filter(m => m !== title),
              })));
            }
            return prev.filter(m => m.proposalId !== deletedId);
          });
        }
      })

      .on<Tables<'proposal_comments'>>('postgres_changes', { event: '*', schema: 'public', table: 'proposal_comments' }, (payload) => {
        const data = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (payload.eventType === 'DELETE' && !data.proposal_id) {
          void refreshDeletedRows('comments');
          return;
        }
        const proposalId = data.proposal_id;
        if (!proposalId) return;

        setMovieRatings(currentRatings => {
          if (!currentRatings.some(m => m.proposalId === proposalId)) return currentRatings;
          return currentRatings.map(movie => {
            if (movie.proposalId !== proposalId) return movie;
            if (payload.eventType === 'DELETE') {
              return { ...movie, comment: undefined };
            } else {
              const { comment } = payload.new;
              return { ...movie, comment: comment || undefined };
            }
          });
        });
      })

      .on<Tables<'watched_movies'>>('postgres_changes', { event: 'INSERT', schema: 'public', table: 'watched_movies', filter: `session_id=eq.${sessionId}` }, (payload) => {
        const movie = payload.new;
        if (movie.session_id !== sessionId || !movie.id || !movie.movie_title) return;
        rememberRecentlyWatched({ id: movie.id, movieTitle: movie.movie_title });
      })

      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [sessionId, rememberRecentlyWatched, setMovieRatings, setPeople, peopleRef]);
};
