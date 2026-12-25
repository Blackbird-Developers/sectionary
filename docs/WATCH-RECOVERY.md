# When a Watch alert comes

For the two people on duty. `ops-on-duty` looks after the runs; `review-on-duty` decides on the checks. One person may
be both. When each alert comes is in [WATCH.md](WATCH.md), "The schedule".

**Nothing here can do harm by being done twice.** A store is checked once a week, looked at three times at most, and an
account gets one issue a week, however often a run is started.

Every run prints one line with its id and the week's totals, and an alert carries the id of the run that raised it:

```
[watch-schedule] weekly-20270104T0600Z-1a2b3c weekly run, week of 2027-01-04: 2 queued, 2 looked at, 0 to try again, 0 missed. Week: due 2, …
```

## For `ops-on-duty`

**`missed-run`: the weekly run did not come, or left stores out**

1. Check that `WATCH_SCHEDULE` is `on` and `WATCH_STOP` is not, and look in the log for a `weekly-` line, or an error, at
   the time the run was due.
2. Start the weekly run (below).
3. It is over when its line says it queued as many stores as the alert counted. A week that has ended cannot be made
   up: those stores were not checked in it. The next weekly run takes them as usual.

**`missed-wakeup`: the wakeups were away for two hours or more**

1. Look in the log for when the `wakeup-` lines stopped, and why: the stop switch, the schedule switched off, or an
   error. See that they come every five minutes again.
2. The run that raised the alert has already gone on with the checks of this week. One whose week was over by then is
   missed, and cannot be made up.

**`retries-exhausted`: a store's check failed its last try**

1. The alert names the store and what went wrong. Open its home page yourself.
2. Do nothing for this week: it gets no other try, and accounts read that the check did not work.
3. If it fails two weeks running, pause it (`npm run watch-admit -- --pause`, [WATCH.md](WATCH.md)), and resume it once
   the page works. A store that refuses us (`blocked`) will most likely do it again, although it opens for you: pause it
   at once.

**`missed-publish`: an account has no issue two hours after the cutoff**

1. From `platform/`: `WATCH_PUBLISH=on npm run watch-publish -- --week <the Monday in the alert>`.
2. It is over when the line no longer says `still to do`. It makes only what is missing, from the list as it was at the
   cutoff, however late it runs.

**`week-full`: more stores are due than `WATCH_CAP` allows**

1. Raise `WATCH_CAP` and start the weekly run: it queues only the stores that were left out. Or pause a store.
2. Keep `WATCH_CAP` at least as high as `WATCH_CAPACITY`. Then every store that has a place also has its check.

**`places-full`: accounts asked for more stores than `WATCH_CAPACITY` has places**

1. Raise `WATCH_CAPACITY` (and `WATCH_CAP` with it), pause a store, or decline the request with a reason for the
   customer (`npm run watch-requests -- --queue`, then `--decline`). More places are more pages to look at and to review
   every week, so whoever answers for that decides.
2. The next wakeup admits the store that has waited longest. Until then the accounts read only that they asked.

## For `review-on-duty`

**`overdue-review`: a check has waited two days for a decision**

1. Decide on it at `/review/watch`, the oldest week of a store first.
2. The alert comes again each morning while a check waits. A decision after the cutoff is not lost: the week's issue
   shows the check once it is approved.

## Starting a run by hand

| Where | From | Command |
|---|---|---|
| In the lab | `web/` | `npm run watch:clock -- --run weekly` (or `wakeup`, `publish`) |
| On a database on this computer, with made-up pages | `platform/` | `WATCH_SCHEDULE=on npm run watch-schedule -- weekly --fixtures ../fixtures/watch --alerts alerts.jsonl` (or `wakeup`; `publish` with `WATCH_PUBLISH=on` and no options) |

## Stopping, and starting again

1. Set `WATCH_STOP=on`. Every run that starts from then on does nothing and says so, and no alert comes either.
2. A run that is already going finishes its checks. To end it at once, end its process: the check it held is free again
   when its 10-minute lease is over.
3. Take `WATCH_STOP` off. The next wakeup goes on where the work was, and raises `missed-wakeup` if a check had to wait
   two hours or more for it.
4. If the weekly run or the cutoff passed meanwhile, start that run by hand. Its alert comes if nobody does.

## When the wakeups themselves stop

No alert can say so while they are gone, because the wakeups raise them: `missed-wakeup` comes only from the first run
after the gap. The sign is a log without a `wakeup-` line for 15 minutes. Start one by hand: it goes on with everything
due this week. In AWS this needs an alarm from outside, which is not built.

## Seeing each alert once

`npm run watch-schedule-replay`, from `platform/`, takes seconds and visits nothing. Cases 3, 5, 10 and 13 to 17 each
raise one or more, with the line an alert log would have. To undo a release instead: [WATCH.md](WATCH.md), "Going back".
