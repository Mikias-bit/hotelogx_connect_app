# Front Office handoff and guest outcome

Department completion and guest resolution are separate records. A technician marking a repair Completed does not confirm that the guest's problem has gone away, that Front Office has read the report, or that anyone has contacted the guest.

Front Office-owned routine deliveries and simple technical checks are an exception: the desk completes these tasks directly, without handing them back to itself. New desk-owned requests do not create a guest handoff. Completing an existing desk-owned simple check resolves its legacy follow-up without claiming guest contact. Transferring an unresolved check to Maintenance creates or preserves the separate follow-up.

## Department hours and shared after-hours requests

Only managers configure Housekeeping and Maintenance working days, start/end times, and simple-check routing in **Settings ? Department working hours and guest requests**. There are no Front Office availability switches or temporary overrides. Hours use the hotel's timezone, including daylight-saving changes. Overnight shifts belong to their starting day; equal start/end times represent a 24-hour shift. Schedules are disabled until configured and enabled; suggested editable hours are 08:00?17:00 daily.

New routine deliveries remain Housekeeping tasks. Simple technical checks remain with their configured responsible department. When that department is off duty, the task is also marked for Front Office assistance and appears in the desk's **Mine** list. This is one shared database record, not duplicate tickets. Front Office can complete it when handled, updating every dashboard and resolving its separate guest follow-up without another handoff. Otherwise leave it open: it is already in the responsible department's queue for its next shift. Front Office assistance does not expire or remove the department's access. Department completion follows the normal guest follow-up workflow.

Repairs remain with Maintenance; off-duty repair requests alert Front Office for guest assistance. Hazards always need immediate review. Front Office cannot complete a repair through the shared-simple-task permission. Cleaning, trash clearance and cot setup remain with Housekeeping. Portable heater availability keeps its existing separate review workflow.

Apply migration `20261211000000_front_office_task_assistance`, regenerate Prisma, and deploy backend and frontend together. The task flag defaults to false for existing work; new requests use the manager's configured hours. Legacy availability settings no longer affect routing. No scheduled job is required to carry work forward: department ownership remains intact until completion.

## Daily workflow

1. Guest messages that create housekeeping or maintenance tasks automatically open a linked guest follow-up. For phone/in-person problems, select **Guest-reported problem: require Front Office follow-up** when creating a task. Existing work can be marked using **Guest-reported problem → Track guest follow-up** in the task list or maintenance work view.
2. The department completes its own work using its existing dashboard or WhatsApp buttons. The work remains Completed while its guest outcome remains open. The handoff is recorded in Neon and the task/issue history; linked conversations receive an internal audit note and enter the existing escalation queue.
3. Open **Task follow-ups** in the conversation toolbar or the **Review task follow-ups** prompt. The same cards are available from the task pages; they are no longer hidden under Guest details.
4. Select **Complete follow-up**, choose either contact already made or no further contact needed, and record the outcome/reason. This acknowledges department completion and records the final review in one transaction. Contacted outcomes require the actual channel; these controls never send a guest message. **Acknowledge only** and contact attempts remain available when the outcome is not yet resolved.
5. Resolving the last follow-up automatically clears its `guest_follow_up` escalation if no other linked tasks, reservation reviews, unrelated escalation or urgent safety review remains. An escalated conversation returns to AI handling, without sending a message. Explicit staff takeover stays active. No separate conversation Resolve click is needed to remove the task escalation; closing the whole conversation remains a separate optional action. Existing historical follow-ups are not retroactively changed.
6. If the problem continues, use **Guest says problem continues / reopen**. The same work item returns to the department for reassignment. It does not silently assign an off-shift worker. A new work cycle resets current acknowledgment/contact fields while preserving all earlier completion, assignment and contact details in audit history.

## Where staff see it

- Existing Front Office/manager task pages: a collapsible **Guest follow-ups** list with its open count; individual task rows also expose their handoff.
- Conversation toolbar and contextual prompt: **Task follow-ups**, with linked work, booking reviews and resolved history. **Guest details** remains for guest information.
- Existing **Escalated** view: linked conversations plus a collapsible list for guest issues without a conversation.
- Existing dashboard escalation tiles: existing conversation counts plus outstanding Front Office handoffs without a linked conversation. The tiles open the existing escalation view. No new dashboard panels are added.
- Department work views: staff can read the handoff and its outcome. Only Front Office and managers may acknowledge contact, resolve or reopen the guest issue.

Open follow-ups remain visible across shifts and dates. A department task can be Completed while its guest follow-up stays open. Closing a conversation or returning it to AI is blocked until all its guest follow-ups are resolved. Taking over or replying to a conversation does not remove an outstanding handoff from escalation counts.

## AI behavior

Guest replies during a completed-work handoff or reopened cycle go to Front Office for review without creating a duplicate task or claiming the problem is solved. Explicit English recurrence phrases such as “still leaking”, “not fixed” or “same problem” after a resolved follow-up are also routed for review. This is a conservative phrase check, not universal multilingual understanding. Staff select the appropriate original work to reopen; the AI does not guess which of several repairs failed or infer resolution from “thank you”.

Task completion no longer fabricates a guest-facing success message in the browser. Department completion, provider submission, Front Office acknowledgment and guest outcome are distinct facts. Use existing messaging to send actual guest replies, and record their outcome explicitly.

## Storage and safeguards

`GuestHandoff` is unique per hotel, work kind and work ID; optional conversation links are validated against the same hotel. `GuestHandoffEvent` stores actor, timestamp, cycle, action, note and prior state when reopened. Task/issue histories and linked conversations also receive internal audit entries.

Completion and handoff updates share the task's database transaction and hotel lock. Version checks reject stale edits and simultaneous resolutions. Reopened work revokes previous assignment buttons and invalidates room inspection/release approvals. Existing operational blockers still apply. Unresolved guest housekeeping work cannot be cancelled to hide it.

Migration `20261030050000_guest_handoffs` creates the records and backfills existing conversation-linked housekeeping/maintenance tasks. Completed legacy work enters Front Office review; no contact, acknowledgment or guest resolution is invented. Unknown completion times stay unknown. Legacy issues without a reliable guest/conversation link must be explicitly marked by staff.

## Deployment and validation

Apply the migration and deploy the backend before deploying the frontend. From `hotel-backend`:

```powershell
npm.cmd run prisma:deploy
if ($LASTEXITCODE -ne 0) { throw 'Database migration failed' }
npm.cmd run prisma:generate
if ($LASTEXITCODE -ne 0) { throw 'Prisma generation failed' }
gcloud.cmd builds submit . --config=cloudbuild.yaml --project=hotelogx
if ($LASTEXITCODE -ne 0) { throw 'Backend deployment failed' }
```

Push the frontend changes to the GitHub branch connected to Netlify afterward. No Python engine, MCP server, Meta template or new Scheduler job is required.

```powershell
npm.cmd run test:handoffs
npm.cmd run test:handoffs:database
node scripts/test-maintenance-database.mjs .env
npm.cmd run test:operations:database
```

Database tests use disposable schemas and mocked WhatsApp sends. They cover separate stages, failed contact, reopening, old buttons, tenant isolation, concurrent edits, HTTP permissions, conversation-close/takeover guards and AI routing. They do not send real guest messages or migrate the application's public schema.

The streamlined review update requires backend and frontend deployment only; no new migration or engine deployment. `resolve_no_contact` now records acknowledgment when missing; `resolve_contacted` records acknowledgment, contact channel and resolution together. Both retain completion, blocker, role, tenant and optimistic-version checks.
