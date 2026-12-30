// One run of the collector: fetch once, then save what changed.
import { changedRows, parsePositions } from './positions.js';

const BATCH = 25; // the most DynamoDB accepts in one write
const TRIES = 4;

export function createCollector({ fetchXml, writeBatch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  let remembered = new Map();

  return async function collect(observedAt) {
    const positions = parsePositions(await fetchXml());
    const rows = changedRows(positions, remembered, observedAt);

    for (let start = 0; start < rows.length; start += BATCH) {
      let left = rows.slice(start, start + BATCH).map((row) => row.item);
      for (let attempt = 0; left.length; attempt += 1) {
        // DynamoDB may accept only part of a batch, and hands back the rest.
        if (attempt === TRIES) throw new Error(`${left.length} rows could not be saved`);
        if (attempt) await wait(100 * 2 ** attempt);
        left = await writeBatch(left);
      }
    }

    // Remember only after saving, so a failed run is tried again next minute.
    // Keep only trains still listed, so the memory can't grow for ever.
    const next = new Map();
    for (const { train, date } of positions) {
      const key = `${date}#${train}`;
      if (remembered.has(key)) next.set(key, remembered.get(key));
    }
    for (const { key, news } of rows) next.set(key, news);
    remembered = next;
    return { listed: positions.length, saved: rows.length };
  };
}
