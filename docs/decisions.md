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
