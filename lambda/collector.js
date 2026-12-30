// The thin AWS part. All the thinking is in src/, where it can be tested
// without AWS. The AWS libraries come with the Lambda runtime.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createCollector } from '../src/collect.js';

const FEED = 'https://api.irishrail.ie/realtime/realtime.asmx/getCurrentTrainsXML';
const TABLE = process.env.TABLE_NAME;
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

// Made outside the handler, so a warm Lambda remembers the last minute.
const collect = createCollector({
  fetchXml: async () => {
    const response = await fetch(FEED, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Irish Rail answered with error ${response.status}`);
    return response.text();
  },
  writeBatch: async (items) => {
    const { UnprocessedItems } = await db.send(new BatchWriteCommand({
      RequestItems: { [TABLE]: items.map((Item) => ({ PutRequest: { Item } })) },
    }));
    return (UnprocessedItems?.[TABLE] ?? []).map((request) => request.PutRequest.Item);
  },
});

export async function handler(event) {
  // The planned time, not the clock. If AWS runs the same minute twice, the
  // second run writes the same rows over the first instead of adding copies.
  const result = await collect(event.scheduledTime);
  console.log(JSON.stringify({ scheduledTime: event.scheduledTime, ...result }));
  return result;
}
