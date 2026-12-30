// Sends each question to the part of the app that can answer it.
import { LUAS_CODES } from './luas.js';
import { BadStop } from './transit.js';

/** @param trains  the handler made by createApi */
export function createRouter({ trains, transit, luas }) {
  const answers = {
    '/api/stops': { share: 3600, answer: async () => ({ stops: await transit.stops() }) },
    '/api/departures': { share: 15, answer: ({ stop }) => transit.board(stop) },
    '/api/journey': { share: 15, answer: ({ from, to }) => transit.journey(from, to) },
    '/api/luas/stops': { share: 3600, answer: async () => ({ stops: await luas.stops() }) },
    '/api/luas': {
      share: 10,
      answer: ({ stop }) => {
        if (!LUAS_CODES.has(stop)) throw new BadStop('Unknown Luas stop.');
        return luas.board(stop);
      },
    },
  };
  return async function handle(path, query = {}) {
    const found = Object.hasOwn(answers, path) ? answers[path] : null;
    if (!found) return trains(path, query);
    try {
      return { status: 200, body: await found.answer(query), maxAge: found.share };
    } catch (error) {
      if (error instanceof BadStop) return { status: 400, body: { error: error.message } };
      console.error(error);
      return { status: 502, body: { error: 'Couldn’t get times just now. Try again in a minute.' } };
    }
  };
}
