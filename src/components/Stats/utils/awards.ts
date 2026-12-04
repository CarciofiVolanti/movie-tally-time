import { WatchedMovie, DetailedRating, Person, MovieRating, MovieProposal } from "../hooks/useStatsData";
import { calculateMovieAverages } from "./ratings";

export const calculateAwards = (movies: WatchedMovie[], ratings: DetailedRating[], people: Person[]) => {
  type RankedAward = { name: string; value: string; score: number; sampleCount: number; sampleUnit: string };
  const awards = {
    cinephile: [] as RankedAward[],
    attendance: [] as RankedAward[],
    harshestCritic: [] as RankedAward[],
    easyPleaser: [] as RankedAward[],
    tastemaker: [] as RankedAward[]
  };

  if (people.length === 0 || movies.length === 0) return awards;

  const cinephileCount: Record<string, number> = {};
  const attendanceCount: Record<string, number> = {};
  ratings.forEach(r => {
    if (r.present || r.rating !== null) {
      cinephileCount[r.person_id] = (cinephileCount[r.person_id] || 0) + 1;
    }
    if (r.present) {
      attendanceCount[r.person_id] = (attendanceCount[r.person_id] || 0) + 1;
    }
  });

  const rankMovieCounts = (counts: Record<string, number>, sampleUnit: string): RankedAward[] => Object.entries(counts)
    .map(([personId, count]) => {
      const person = people.find(p => p.id === personId);
      return {
        name: person?.name || "Unknown",
        value: `${count} ${sampleUnit}`,
        score: count,
        sampleCount: count,
        sampleUnit,
      };
    })
    .sort((a, b) => b.score - a.score);

  awards.cinephile = rankMovieCounts(cinephileCount, "movies attended or rated");
  awards.attendance = rankMovieCounts(attendanceCount, "movies attended");

  const personRatingSums: Record<string, { sum: number, count: number }> = {};
  ratings.forEach(r => {
    if (r.rating !== null && r.rating > 0) {
      if (!personRatingSums[r.person_id]) personRatingSums[r.person_id] = { sum: 0, count: 0 };
      personRatingSums[r.person_id].sum += r.rating;
      personRatingSums[r.person_id].count += 1;
    }
  });

  const criticRankings = Object.entries(personRatingSums)
    .filter(([_, data]) => data.count >= 3 || data.count === movies.length)
    .map(([personId, data]) => {
      const person = people.find(p => p.id === personId);
      const avg = data.sum / data.count;
      return {
        name: person?.name || "Unknown",
        value: `${avg.toFixed(2)}/10 avg rating (${data.count} movies)`,
        score: avg,
        sampleCount: data.count,
        sampleUnit: "movie ratings",
      };
    });

  awards.harshestCritic = [...criticRankings].sort((a, b) => a.score - b.score);
  awards.easyPleaser = [...criticRankings].sort((a, b) => b.score - a.score);

  const proposerAverages: Record<string, { sum: number, count: number }> = {};
  const movieAverages = calculateMovieAverages(movies, ratings);

  movieAverages.forEach(movie => {
    if (!proposerAverages[movie.proposed_by]) proposerAverages[movie.proposed_by] = { sum: 0, count: 0 };
    proposerAverages[movie.proposed_by].sum += movie.averageRating;
    proposerAverages[movie.proposed_by].count += 1;
  });

  awards.tastemaker = Object.entries(proposerAverages)
    .map(([proposerName, data]) => {
      const avg = data.sum / data.count;
      return {
        name: proposerName,
        value: `${avg.toFixed(2)}/10 avg group rating (${data.count} proposals)`,
        score: avg,
        sampleCount: data.count,
        sampleUnit: "proposals",
      };
    })
    .sort((a, b) => b.score - a.score);

  return awards;
};

export const calculateAnticipationStats = (
  movieRatings: MovieRating[],
  people: Person[],
  watchedMovies: WatchedMovie[],
  proposals: MovieProposal[]
) => {
  type RankedAnticipation = { name: string; value: string; score: number; sampleCount: number; sampleUnit: string };
  const stats = {
    hypeMan: [] as RankedAnticipation[],
    skeptic: [] as RankedAnticipation[],
    mostAnticipated: [] as RankedAnticipation[]
  };

  if (movieRatings.length === 0 || people.length === 0) return stats;

  const personSums: Record<string, { sum: number, count: number }> = {};
  movieRatings.forEach(r => {
    if (r.rating > 0) {
      if (!personSums[r.person_id]) personSums[r.person_id] = { sum: 0, count: 0 };
      personSums[r.person_id].sum += r.rating;
      personSums[r.person_id].count += 1;
    }
  });

  const hypeRankings = Object.entries(personSums)
    .filter(([_, data]) => data.count >= 2)
    .map(([personId, data]) => {
      const p = people.find(p => p.id === personId);
      const avg = data.sum / data.count;
      return {
        name: p?.name || "Unknown",
        value: `${avg.toFixed(2)}/5 avg hype`,
        score: avg,
        sampleCount: data.count,
        sampleUnit: "ratings",
      };
    });

  stats.hypeMan = [...hypeRankings].sort((a, b) => b.score - a.score);
  stats.skeptic = [...hypeRankings].sort((a, b) => a.score - b.score);

  const movieHype: Record<string, { sum: number, count: number, title: string }> = {};

  const propToWatched: Record<string, string> = {};
  movieRatings.forEach(r => {
    if (r.proposal_id && r.watched_movie_id) {
      propToWatched[r.proposal_id] = r.watched_movie_id;
    }
  });

  movieRatings.forEach(r => {
    const id = r.watched_movie_id || (r.proposal_id ? propToWatched[r.proposal_id] : null) || r.proposal_id;
    if (!id) return;
    if (!movieHype[id]) {
      let title = "Unknown";
      if (r.watched_movie_id) {
        title = watchedMovies.find(m => m.id === r.watched_movie_id)?.movie_title || "Unknown";
      } else if (r.proposal_id) {
        title = proposals.find(p => p.id === r.proposal_id)?.movie_title || "Unknown";
      }

      if (title === "Unknown") return;

      movieHype[id] = { sum: 0, count: 0, title };
    }
    movieHype[id].sum += r.rating;
    movieHype[id].count += 1;
  });

  stats.mostAnticipated = Object.values(movieHype)
    .filter(data => data.count >= 2)
    .map(data => {
      const avg = data.sum / data.count;
      return {
        name: data.title,
        value: `${avg.toFixed(2)}/5 avg hype (${data.count} votes)`,
        score: avg,
        sampleCount: data.count,
        sampleUnit: "votes",
      };
    })
    .sort((a, b) => b.score - a.score);

  return stats;
};
