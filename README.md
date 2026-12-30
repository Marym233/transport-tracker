# Transport Tracker

Buses, Luas and trains in Ireland, and **whether each one is really on its way**.

Many apps show a planned time as if it were live. This one labels every service by the evidence behind it:

| Label | Meaning |
|---|---|
| On its way | There is evidence that it's moving |
| Not set off yet | A tram still waiting at its first stop |
| Not confirmed | Just the planned time |
| May not be coming | It should have been recorded by now and hasn't been |
| Signal lost | It was recorded earlier, then went quiet |
| Cancelled | The company has cancelled it, or it's skipping your stop |

## Run it

You need Node.js 20 or newer. There is nothing to install.

    npm run timetable       download the bus timetable (again every week or so)
    npm start               then open http://localhost:4600
    npm test
    npm run check-warnings  how often were the warnings right?

Tick **Replay** to see a real past day. Dublin Pearse at 06:45 shows a real possible ghost, train E801.

## Live buses

Planned times work for every company in the national timetable. Live tracking covers Dublin Bus, Bus Éireann and Go-Ahead Ireland, and needs a free key from https://developer.nationaltransport.ie. Put it in a file called `.env`, which Git ignores:

    NTA_API_KEY=your key

## How it works

    phone or laptop -> server.js -> src/api.js -> Irish Rail's public feed
                                        |
                                        +-> src/labels.js  decides the label

| File | Job |
|---|---|
| `src/irishrail.js` | Fetches the feed and turns XML into plain objects |
| `src/labels.js` | Decides how far a time can be trusted |
| `src/coverage.js` | Learns which places normally record trains |
| `src/cache.js` | Stops the app asking Irish Rail the same thing repeatedly |
| `src/api.js` | Answers the page's questions. Will move to AWS Lambda |
| `src/timetable.js` | Turns the 525 MB national timetable into small files |
| `src/transit.js` | Bus stop boards and from-and-to journeys |
| `src/nta.js` | Reads live bus positions and delays |
| `src/luas.js` | Follows each tram back up the line to see if it's really coming |
| `src/router.js` | Sends each question to the right part |
| `scripts/collect-day.js` | Downloads past days for learning and replay |

## The collector in AWS

    EventBridge Scheduler --every minute--> Lambda --> DynamoDB
                                              |
                                              +--> Irish Rail's feed (one request)

It saves every running train whose news has changed, to measure later how good the live times were. The app doesn't read this history yet.
Everything is written as code in `infra/main.tf`. With the AWS CLI and Terraform installed:

    aws login
    npm run tf -- init
    npm run tf -- plan      shows what would change, and changes nothing
    npm run tf -- apply     builds it, after you type yes

To pause it: `npm run tf -- apply "-var=collecting=false"`. To delete everything, including the history: `npm run tf -- destroy`.

## Results so far

Coverage was learned from 23 December 2026 and tested on 24 December, 143 trains:

- 1 possible ghost warning, and that train was never recorded at all
- 2 signal lost warnings, and both trains were recorded again later

That is one quiet day, so it shows the method works, not how accurate it is in general.

## Known limits

- On 30 December 2026 the live feed had nothing for Bus Éireann outside Waterford, so those buses showed planned times only.
- About 1 in 20 running Dublin Bus buses, and 1 in 6 Go-Ahead ones, sent no position. So "May not be coming" can be wrong.
- Extra buses that aren't in the timetable aren't shown.
- A tram's place is worked out from Luas forecasts, not measured. If Luas forecasts a tram that doesn't exist, this can't notice.
- Journeys are direct only. Changes aren't included.

- Tried with live trains, but not yet compared with a platform screen.
- "Possible ghost" only works where coverage has been measured: the DART, Cork, Drogheda and M3 Parkway lines. Elsewhere it says "Timetable only".
- Code C meaning "cancelled" is worked out from the data. Irish Rail doesn't document it.
- In a replay, cancellations show from the start, because the feed doesn't say when they were announced.
- "Recent days" matches by train code, and codes change with the timetable, so some days won't match.

## Next

Put the app online, Luas, Dublin Bus, alerts, accuracy page
