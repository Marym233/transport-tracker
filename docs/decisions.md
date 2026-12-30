# Decision notes

The facts are filled in. **Write the "In my own words" parts yourself**: that is your interview practice.
Try each one out loud first, without looking at the code.

## 1. Silence only counts where trains are normally recorded
- **Problem:** many places never record a train. EWALL recorded 0 of 181 trains on 23 December.
- **Chosen:** learn which places record at least 80% of trains, and only worry about silence there.
- **Rejected:** "no signal means ghost". It would raise false alarms on every line with poor tracking.
- **Likely question:** why two silent points and 10 minutes, and what happens if you change them? (Try it: edit `src/labels.js`, then run `npm run check-warnings`.)
- **In my own words:**

## 2. Learn from one day, test on another
- **Problem:** testing on the day you learned from makes results look better than they are.
- **Chosen:** learn from 23 December, test on 24 December.
- **Likely question:** why isn't one test day enough?
- **In my own words:**

## 3. The page never talks to Irish Rail directly
- **Problem:** 1,000 phones refreshing would mean 1,000 requests to Irish Rail.
- **Chosen:** our server asks once, remembers the answer briefly and shares it.
- **Cost:** times can be up to 20 seconds old for the board and 45 for positions.
- **Likely question:** what happens to this memory when Lambda runs many copies at once?
- **In my own words:**

## 4. A train code is not a unique name
- **Problem:** E109 left Howth at 10:00 on 23 December and at 15:46 on 24 December.
- **Chosen:** identify a train by code and date. Compare days only if the route matches and the start time is within 15 minutes.
- **Likely question:** what would the DynamoDB key be?
- **In my own words:**

## 5. The label rules use no clock and no network
- **Problem:** code that depends on "now" is hard to test.
- **Chosen:** pass the time in. That made it possible to replay a whole day minute by minute.
- **In my own words:**

## 6. One failure must not hide everything
- **Chosen:** if one train's tracking fails to load, that train becomes "Timetable only" and the rest stay.
- **Likely question:** what does the user see if the whole feed is down?
- **In my own words:**

## 7. Save only what changed
- **Problem:** saving every train every minute stores mostly repeats.
- **Chosen:** remember each train's last news while the Lambda stays warm. In a trial, 53 rows were saved at first and 12 a minute later.
- **Trade-off:** a cold start forgets, so a few rows repeat. Nothing is lost.
- **Likely question:** why is it safe to rely on Lambda's memory here, but not for the history itself?
- **In my own words:**

## 8. The same minute can safely run twice
- **Problem:** AWS may occasionally run a schedule more than once.
- **Chosen:** use the planned time in the key, not the clock, so a repeat uses the same key instead of adding a copy.
- **Likely question:** what does "idempotent" mean?
- **In my own words:**

## 9. A small fixed database size instead of pay-per-request
- **Problem:** with pay-per-request, a bug that writes in a loop costs more and more.
- **Chosen:** 5 reads and 5 writes a second. Unused capacity covers the short burst each minute.
- **Trade-off:** a much busier app would be slowed down until the size is raised.
- **In my own words:**

## 10. Each part gets only the access it needs
- **Chosen:** the Lambda can write to one table and its own log. It can't read or delete. The schedule can only start that Lambda.
- **Likely question:** if someone broke into the Lambda, what could they do?
- **In my own words:**

## 11. Terraform instead of clicking in the console
- **Chosen:** the whole setup is code, so it can be reviewed, repeated and removed.
- **Trade-off:** the state file is only on one laptop. A team would keep it in S3 with locking.
- **Likely question:** how does this compare with CloudFormation?
- **In my own words:**

## 12. Convert the timetable once, instead of searching it each time
- **Chosen:** a script splits 14 days of the national timetable into 512 small files, so a stop's times need only a few of them.
- **Trade-off:** it must be made again before the 14 days run out.
- **Likely question:** why not put the timetable in DynamoDB?
- **In my own words:**

## 13. Work out where a tram is from when it disappears
- **Chosen:** a tram leaves a stop's list once it has passed. So the app follows it back up the line until it's no longer listed.
- **Trade-off:** it's a good clue, not a measurement. If the app can't tell, it says "Not confirmed".
- **Likely question:** what would make this give a wrong answer?
- **In my own words:**

## 14. Silence from an old feed proves nothing
- **Chosen:** a bus is only "May not be coming" if the live feed is fresh and is tracking that company's other buses.
- **Likely question:** what happens to the labels if the NTA's service goes down?
- **In my own words:**

## 15. A predicted time is not proof of a bus
- **Problem:** the first version called a bus "On its way" when the company only sent a prediction. The real feed showed predictions for buses that weren't sending any position.
- **Chosen:** only a position less than 5 minutes old counts.
- **Likely question:** why didn't the tests with made-up data catch this?
- **In my own words:**
