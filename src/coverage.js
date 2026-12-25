// Works out which places normally record trains. Many never do, so silence
// there proves nothing. Silence at a place that nearly always records does.

const MIN_TRAINS = 3;
const MIN_SHARE = 0.8;

export function measureCoverage(journeys) {
  const counts = {};
  for (const journey of journeys) {
    // A train nobody recorded anywhere tells us about the train, not the places.
    if (!journey.points.some((point) => point.arrived !== null || point.departed !== null)) continue;
    for (const point of journey.points) {
      if (point.type === 'C') continue;
      const count = counts[point.code] ??= { trains: 0, recorded: 0 };
      count.trains += 1;
      if (point.arrived !== null || point.departed !== null) count.recorded += 1;
    }
  }
  return counts;
}

export function trackedPlaces(counts) {
  return new Set(Object.entries(counts)
    .filter(([, { trains, recorded }]) => trains >= MIN_TRAINS && recorded / trains >= MIN_SHARE)
    .map(([code]) => code));
}
