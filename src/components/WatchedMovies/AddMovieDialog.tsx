import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { X, Search, RefreshCw, Film, Check } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import type { Person, MovieSearchResult } from "./types";

type MovieIdentity = { movie_title: string; imdb_id?: string | null; year?: string | null };
type Proposal = MovieIdentity & { id: string; person_id: string };

const normalizeMovieTitle = (title: string) => title.trim().replace(/\s+/g, " ").toLocaleLowerCase();

const matchesMovie = (existing: MovieIdentity, candidate: MovieIdentity) => {
  if (existing.imdb_id && candidate.imdb_id && existing.imdb_id !== "N/A" && candidate.imdb_id !== "N/A") {
    return existing.imdb_id === candidate.imdb_id;
  }
  const existingYear = existing.year === "N/A" ? null : existing.year;
  const candidateYear = candidate.year === "N/A" ? null : candidate.year;
  return normalizeMovieTitle(existing.movie_title) === normalizeMovieTitle(candidate.movie_title)
    && (!existingYear || !candidateYear || existingYear === candidateYear);
};

interface AddMovieDialogProps {
  sessionId: string;
  people: Person[];
  onClose: () => void;
  onMovieAdded: () => Promise<void>;
}

export const AddMovieDialog = ({ sessionId, people, onClose, onMovieAdded }: AddMovieDialogProps) => {
  const [newMovieTitle, setNewMovieTitle] = useState("");
  const [searchResults, setSearchResults] = useState<MovieSearchResult[]>([]);
  const [selectedMovie, setSelectedMovie] = useState<MovieSearchResult | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [selectedProposer, setSelectedProposer] = useState("");
  const [matchingProposals, setMatchingProposals] = useState<Proposal[]>([]);
  const [alreadyWatched, setAlreadyWatched] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const clearMovieChecks = () => {
    setMatchingProposals([]);
    setAlreadyWatched(false);
  };

  const searchMovies = async () => {
    if (!newMovieTitle.trim() || isSaving || isSearching) return;
    clearMovieChecks();
    
    setIsSearching(true);
    setHasSearched(true);
    try {
      const { data, error } = await supabase.functions.invoke('search-movie', {
        body: { title: newMovieTitle.trim() }
      });
      
      if (error) throw error;
      const results: MovieSearchResult[] = Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data)
        ? data
        : data && typeof data === 'object' && data.title
        ? [data]
        : [];

      setSearchResults(results);
      if (results.length > 0) {
        setSelectedMovie(results[0]);
      } else {
        setSelectedMovie(null);
      }
    } catch (error) {
      console.error('Error searching movies:', error);
      setSearchResults([]);
      setSelectedMovie(null);
    } finally {
      setIsSearching(false);
    }
  };

  const checkAlreadyWatched = async (movie: MovieIdentity) => {
    const { data, error } = await supabase
      .from("watched_movies")
      .select("movie_title, imdb_id, year")
      .eq("session_id", sessionId);
    if (error) throw error;

    const match = data?.some(watchedMovie => matchesMovie(watchedMovie, movie)) ?? false;
    setAlreadyWatched(match);
    return match;
  };

  const addWatchedMovie = async (addAnyway = false) => {
    if (!sessionId || !selectedProposer || isSaving || isSearching) return;
    
    const movieTitle = selectedMovie?.title || newMovieTitle.trim();
    if (!movieTitle) return;
    const movie = { movie_title: movieTitle, imdb_id: selectedMovie?.imdbId, year: selectedMovie?.year };

    setIsSaving(true);
    try {
      if (await checkAlreadyWatched(movie)) return;

      if (!addAnyway) {
        const { data: proposals, error: proposalsError } = await supabase
          .from("movie_proposals")
          .select("id, movie_title, imdb_id, year, person_id")
          .eq("session_id", sessionId);
        if (proposalsError) throw proposalsError;
        const matches = (proposals || []).filter(proposal => matchesMovie(proposal, movie));
        if (matches.length) {
          setMatchingProposals(matches);
          return;
        }
      }
      const { error } = await supabase
        .from("watched_movies")
        .insert({
          ...movie,
          session_id: sessionId,
          proposed_by: selectedProposer,
          watched_at: selectedDate + 'T00:00:00Z',
          poster: selectedMovie?.poster,
          genre: selectedMovie?.genre,
          runtime: selectedMovie?.runtime,
          director: selectedMovie?.director,
          plot: selectedMovie?.plot,
          imdb_rating: selectedMovie?.imdbRating
        });

      if (error) throw error;

      await onMovieAdded();
      handleClose();
      
      toast({
        title: "Movie added",
        description: `"${movieTitle}" has been added to watched movies`,
      });
    } catch (error) {
      console.error('Error adding watched movie:', error);
      toast({
        title: "Error",
        description: "Could not check or add the movie. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const moveProposal = async (proposal: Proposal) => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      if (await checkAlreadyWatched(proposal)) return;

      const { data, error } = await supabase.rpc("mark_movie_as_watched", { p_proposal_id: proposal.id });
      if (error) throw error;
      if (!data?.[0]) throw new Error("Proposal not found");
      queryClient.invalidateQueries({ queryKey: ["stats", sessionId] });
      await onMovieAdded();
      handleClose();
      toast({ title: "Movie marked as watched", description: `"${data[0].movie_title}" is now in watched movies.` });
    } catch (error) {
      console.error("Error moving proposal:", error);
      toast({ title: "Error", description: "Could not move the proposal. Please try again.", variant: "destructive" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleClose = () => {
    setNewMovieTitle("");
    setSearchResults([]);
    setSelectedMovie(null);
    setSelectedProposer("");
    setHasSearched(false);
    clearMovieChecks();
    setSelectedDate(new Date().toISOString().split('T')[0]);
    onClose();
  };

  const isMovieSelected = (result: MovieSearchResult) => {
    if (!selectedMovie) return false;
    if (selectedMovie.tmdbId && result.tmdbId) {
      return selectedMovie.tmdbId === result.tmdbId;
    }
    if (selectedMovie.imdbId && result.imdbId) {
      return selectedMovie.imdbId === result.imdbId;
    }
    return selectedMovie.title === result.title && selectedMovie.year === result.year;
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-start sm:items-center justify-center z-50 p-2 sm:p-4">
      <Card className="w-full max-w-sm sm:max-w-md max-h-[95vh] sm:max-h-[90vh] overflow-y-auto mt-2 sm:mt-0">
        <CardHeader className="flex flex-row items-center justify-between p-4 sm:p-6">
          <CardTitle className="text-lg sm:text-xl">Add Watched Movie</CardTitle>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleClose}
            className="flex-shrink-0"
          >
            <X className="w-4 h-4" />
          </Button>
        </CardHeader>
        <CardContent className="space-y-4 p-4 sm:p-6">
          <div className="space-y-2">
            <Label htmlFor="movie-title" className="text-sm font-medium">Movie Title</Label>
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                id="movie-title"
                placeholder="Enter movie title..."
                value={newMovieTitle}
                disabled={isSaving}
                onChange={e => {
                  setNewMovieTitle(e.target.value);
                  clearMovieChecks();
                  setSelectedMovie(null);
                  setSearchResults([]);
                  setHasSearched(false);
                  if (!e.target.value.trim()) {
                    setSearchResults([]);
                    setSelectedMovie(null);
                    setHasSearched(false);
                  }
                }}
                onKeyPress={e => e.key === "Enter" && searchMovies()}
                className="flex-1"
              />
              <Button
                variant="outline"
                onClick={searchMovies}
                disabled={isSearching || isSaving || !newMovieTitle.trim()}
                className="w-full sm:w-auto"
              >
                {isSearching ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin mr-2" />
                    Searching...
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4 mr-2" />
                    Search
                  </>
                )}
              </Button>
            </div>
          </div>

          {searchResults.length > 0 && (
            <div className="space-y-2 mt-3">
              <div className="flex items-center justify-between">
                <Label className="text-sm font-medium">Search Results ({searchResults.length} options)</Label>
                <span className="text-xs text-muted-foreground">Select one</span>
              </div>
              <div className="max-h-60 overflow-y-auto space-y-2 pr-1.5 rounded-md border p-1 bg-background/50">
                {searchResults.map((result, index) => {
                  const selected = isMovieSelected(result);
                  return (
                    <Card 
                      key={result.tmdbId ?? index} 
                      className={`p-2.5 cursor-pointer transition-colors ${
                        selected 
                          ? 'bg-primary/20 border-primary ring-1 ring-primary' 
                          : 'hover:bg-accent/50'
                      }`}
                      onClick={() => {
                        if (isSaving || isSearching) return;
                        setSelectedMovie(result);
                        clearMovieChecks();
                      }}
                    >
                      <div className="flex gap-3 items-start">
                        {result.poster && result.poster !== 'N/A' ? (
                          <img
                            src={result.poster}
                            alt={`${result.title} poster`}
                            loading={index === 0 ? "eager" : "lazy"}
                            decoding="async"
                            className="w-10 h-14 sm:w-12 sm:h-16 object-cover rounded flex-shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-14 sm:w-12 sm:h-16 bg-primary/10 rounded flex items-center justify-center flex-shrink-0">
                            <Film className="w-4 h-4 text-primary" />
                          </div>
                        )}
                        <div className="flex-1 min-w-0 space-y-0.5">
                          <div className="flex items-center justify-between gap-1">
                            <h4 className="font-semibold truncate text-sm leading-tight">{result.title}</h4>
                            {selected && <Check className="w-4 h-4 text-primary flex-shrink-0" />}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {result.year ? `${result.year}` : ""}
                            {(result.director || result.runtime) && (
                              <span>
                                {result.year ? " • " : ""}
                                {result.director ? `Dir: ${result.director}` : ""}
                                {result.director && result.runtime ? " • " : ""}
                                {result.runtime || ""}
                              </span>
                            )}
                          </p>
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {result.genre && (
                              <Badge variant="secondary" className="text-[10px] px-1.5 py-0">{result.genre}</Badge>
                            )}
                            {result.imdbRating && result.imdbRating !== 'N/A' && (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0">★ {result.imdbRating}</Badge>
                            )}
                          </div>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          )}

          {!isSearching && hasSearched && searchResults.length === 0 && newMovieTitle.trim() && (
            <div className="text-sm text-muted-foreground p-2 border rounded-md">
              No matching movies found on TMDB. You can still add "{newMovieTitle}" without details below.
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="proposer" className="text-sm font-medium">Proposed By</Label>
            <select
              id="proposer"
              value={selectedProposer}
              onChange={e => setSelectedProposer(e.target.value)}
              className="w-full p-3 rounded bg-card text-foreground border border-border focus:outline-none focus:ring-2 focus:ring-primary transition text-sm"
            >
              <option value="">Select proposer...</option>
              {people.map(person => (
                <option key={person.id} value={person.name}>{person.name}</option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="watch-date" className="text-sm font-medium">Watch Date</Label>
            <Input
              id="watch-date"
              type="date"
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="w-full p-3"
            />
          </div>

          {alreadyWatched ? (
            <p role="alert" className="rounded-md border border-primary/40 bg-primary/5 p-3 text-sm font-medium">
              This movie is already in Watched Movies.
            </p>
          ) : matchingProposals.length > 0 ? (
            <div role="alert" className="space-y-3 rounded-md border border-primary/40 bg-primary/5 p-3">
              <p className="text-sm font-medium">This movie is already in the proposals.</p>
              <p className="text-sm text-muted-foreground">Move the proposal to keep its pre-watch ratings. The proposal's proposer and today's date will be used.</p>
              {matchingProposals.map(proposal => (
                <Button key={proposal.id} className="w-full" disabled={isSaving} onClick={() => moveProposal(proposal)}>
                  Move {proposal.movie_title} to watched{people.find(person => person.id === proposal.person_id) ? ` · ${people.find(person => person.id === proposal.person_id)?.name}` : ""}
                </Button>
              ))}
              <Button variant="outline" className="w-full" disabled={isSaving} onClick={() => addWatchedMovie(true)}>Add separately anyway</Button>
            </div>
          ) : selectedMovie ? (
            <Button
              className="w-full"
              onClick={() => addWatchedMovie()}
              disabled={!selectedProposer || isSaving || isSearching}
            >
              Add Selected Movie
            </Button>
          ) : (
            <Button
              variant="outline"
              className="w-full"
              onClick={() => addWatchedMovie()}
              disabled={!newMovieTitle.trim() || !selectedProposer || isSaving || isSearching}
            >
              Add Without Details
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
