# Task work periods

Task list responses include `taskDate`, `workPeriod`, and `asOfDate`. The date is
the engine's hotel calendar date for report tasks, or the creation timestamp
converted to the hotel's timezone for other requests. Unknown legacy dates stay
unknown; they are never assumed to be today. A request's creation date is not a
promised service date or scheduled follow-up time.

Open counts exclude Completed, Cancelled, and Duplicate. Categories are exclusive:

- `today`: dated today, including work marked for deferral today.
- `carried-forward`: earlier work explicitly retained with carryForward.
- `unresolved`: other older or undated open work, including a stale engine snapshot.
- `upcoming`: future-dated work.
- `history`: closed earlier or undated work, excluded from open totals.

GET /api/tasks optionally accepts workPeriod. Existing response shape remains an
array. GET operations adds taskSummary for role-visible report tasks. Manager
briefing operations.taskSummary includes both regular and report tasks, with
period and department counts; operations.openTasks equals its totalOpen.

The manager task page uses the selected status and work period for every department
badge. Dashboard cards separate periods and link to that filtered list. Task rows
show their period and original date. Hotel midnight is reevaluated every minute in
the UI, so a page left open does not classify yesterday as today indefinitely.

Follow-ups remains the blocker/scheduled-action workflow attached to existing work.
It is not a separate set of tasks to add to these counts. Older unresolved is a
filter under Tasks, not another navigation menu. No tasks are deleted, completed,
carried forward, or reassigned by this presentation change. The existing engine
snapshot replacement and explicit carry-forward lifecycle remain unchanged.
