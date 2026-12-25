import test from 'node:test';
import assert from 'node:assert/strict';
import { irishRail, parseJourney, parseStationBoard, parseStations } from '../src/irishrail.js';
import { irishNow, minutesInto, near, toClock, toFeedDate, toIsoDate, toMinutes } from '../src/time.js';

const wrap = (rows) => `<?xml version="1.0"?><ArrayOfObjTrainMovements>${rows.join('')}</ArrayOfObjTrainMovements>`;
const move = (order, code, type, times = {}) => `<objTrainMovements><TrainCode>E1 </TrainCode><TrainDate>23 Dec 2026</TrainDate>
  <LocationCode>${code}</LocationCode><LocationFullName>${code} &amp; Co</LocationFullName><LocationOrder>${order}</LocationOrder><LocationType>${type}</LocationType>
  <TrainOrigin>A</TrainOrigin><TrainDestination>B</TrainDestination>
  <ScheduledArrival>${times.sa ?? '00:00:00'}</ScheduledArrival><ScheduledDeparture>${times.sd ?? '00:00:00'}</ScheduledDeparture>
  <Arrival>${times.a ?? ''}</Arrival><Departure>${times.d ?? ''}</Departure></objTrainMovements>`;

test('times and dates convert both ways', () => {
  assert.equal(toMinutes('09:36:30'), 576.5);
  assert.equal(toMinutes(''), null);
  assert.equal(toClock(1450), '00:10');
  assert.equal(toClock(-5), '23:55');
  assert.equal(near(10, 1420), 1450);
  assert.equal(toIsoDate('05 Jan 2027'), '2027-01-05');
  assert.equal(toFeedDate('2027-01-05'), '05 jan 2027');
});

test('uses Irish time in summer and winter', () => {
  assert.deepEqual(irishNow(new Date('2026-07-01T23:30:00Z')), { date: '2026-07-02', minutes: 30 });
  assert.deepEqual(irishNow(new Date('2026-12-01T23:30:00Z')), { date: '2026-12-01', minutes: 1410 });
  assert.equal(minutesInto('2026-12-31', { date: '2027-01-01', minutes: 10 }), 1450);
});

test('reads a journey that runs past midnight', () => {
  const journey = parseJourney(wrap([
    move(2, 'MID', 'S', { sa: '23:59:00', sd: '00:01:00', a: '00:02:00' }),
    move(1, 'AAA', 'O', { sd: '23:50:00', d: '23:52:00' }),
    move(3, 'BBB', 'D', { sa: '00:10:00' }),
  ]));
  assert.equal(journey.code, 'E1');
  assert.deepEqual(journey.points.map((point) => point.scheduled), [1430, 1439, 1450]);
  assert.equal(journey.points[1].arrived, 1442);
  assert.equal(journey.points[0].name, 'AAA & Co');
});

test('an empty feed means no train, but an error page is a failure', async () => {
  assert.equal(parseJourney('<ArrayOfObjTrainMovements />'), null);
  assert.throws(() => parseJourney('<html>Down for maintenance</html>'));
  await assert.rejects(irishRail(async () => new Response('', { status: 500 })).board('CNLLY', 60), /500/);
});

test('asks Irish Rail the right question', async () => {
  let asked;
  await irishRail(async (url) => { asked = new URL(url); return new Response('<ArrayOfObjTrainMovements />'); }).journey('E109', '2026-12-23');
  assert.equal(asked.searchParams.get('TrainId'), 'E109');
  assert.equal(asked.searchParams.get('TrainDate'), '23 dec 2026');
});

// Written by hand from the documented fields: no trains ran on the day this was built.
test('uses departure times where a train starts', () => {
  const [train] = parseStationBoard(`<ArrayOfObjStationData><objStationData><Traincode>E1 </Traincode><Traindate>23 Dec 2026</Traindate>
    <Origin>Howth</Origin><Destination>Bray</Destination><Origintime>10:00</Origintime><Scharrival>00:00</Scharrival><Schdepart>10:00</Schdepart>
    <Exparrival>00:00</Exparrival><Expdepart>10:03</Expdepart><Lastlocation /><Locationtype>O</Locationtype></objStationData></ArrayOfObjStationData>`);
  assert.equal(train.scheduled, 600);
  assert.equal(train.expected, 603);
  assert.equal(train.isDestination, false);
});

test('a station with several codes is listed once', () => {
  const row = (code) => `<objStation><StationDesc>Adamstown</StationDesc><StationCode>${code}</StationCode></objStation>`;
  assert.deepEqual(parseStations(`<ArrayOfObjStation>${row('ADAMS')}${row('ADAMF')}${row('ADAMS')}</ArrayOfObjStation>`),
    [{ code: 'ADAMS', name: 'Adamstown', codes: ['ADAMS', 'ADAMF'] }]);
});
