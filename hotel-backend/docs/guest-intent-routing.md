# Guest intent classification

`src/modules/conversations/guestIntentRegistry.json` defines 26 parent workflows and more than 160 specific examples. Each parent records its action, required entities, defaults, dependencies, clarification and escalation policy. Commercial aliases share the existing PMS workflows instead of creating parallel purchasing logic.

`guestIntent.js` classifies the current request before it reaches task creation, booking or upsell tools. It separates intent, entities and action. The classifier is deterministic and conservative; it does not make an LLM call or accept model-supplied identity. The initial phrase rules cover English and the existing common item typos. Unrecognized or ambiguous wording asks for clarification rather than guessing a paid product. The registry is a starting taxonomy, not a claim that every paraphrase or language has been recognized.

Examples:

| Message | Result |
| --- | --- |
| Can I have extra blanket? | `hk.extra_blanket`, quantity 1; housekeeping workflow |
| Can I have two blankets at 8 PM? | Same intent; quantity 2, requested time `20:00` |
| Where is the blanket I requested? | `task.status`; read this conversation's existing task |
| Make it three instead | `task.modify`; update one identifiable pending request |
| I need towels and the AC is broken | Two tasks, one response, existing department routing |
| Can I have extra? | Ask which item or service; never infer an upsell |
| How much does an extra blanket cost? | Hotel service-policy information; never a room-booking price request |
| Smoke in my room and I need towels | Emergency escalation takes precedence; no delivery task |

## Execution and context

Existing guest-safety checks run on the full message before classification or side effects. Existing PMS room/stay verification remains authoritative. A room number in text is a lookup hint, not proof of identity. The response's `guest_context` is filled from the application-verified result, never from the guest's claimed verification or an LLM.

`guestIntentTasks.js` creates safe housekeeping/maintenance batches in one transaction under the hotel lock. Task records, guest handoffs, the conversation's task IDs and the activity item commit together. At most five distinct tasks can be requested in a batch, and existing request-rate safeguards still apply. Mixed operational and commercial requests clarify rather than silently executing one part. Repairs, after-hours Front Office assistance and department completion retain their existing workflows.

Task records store `intentCode` and `intentEntities`. The latter includes item/problem, quantity, the original requested timing and hotel timezone. Timing is a request for staff, not a confirmed appointment or an automatic scheduling promise. The task list shows the latest structured quantity and timing above the original message.

Task status and amendments only search the authenticated hotel and conversation. An unambiguous, recent, unassigned housekeeping request can have its quantity/time amended with a version check and audit trail. Ambiguous references, assigned/started work, blockers, cancellations, and guest reports of resolution/recurrence require clarification or staff review. A thank-you never completes a task. Existing records without reliable intent metadata remain available for staff review.

Booking and upsell tools apply the same classifier at their entry point. The word “extra” and stale booking/upsell history cannot override a new service request. Short answers may continue the immediately preceding commercial question; active verification continues through the existing authenticated challenge. Pricing, offers and purchases continue to require the existing authoritative PMS tools and explicit acceptance.

Emergency guidance is a fixed advisory and a separate staffed escalation. In autonomous mode it does not wait for approval of model-generated prose. Disabled auto replies and staff takeover remain respected. The reply acknowledges a staff alert only after the scoped escalation write succeeds and never claims dispatch.

## Deployment and verification

Apply migration `20261213000000_guest_intent_entities` and regenerate Prisma before deploying this backend. Deploy the small task-summary frontend change alongside it. No existing task is reclassified or silently reassigned.

Focused tests include `guestIntent.test.js`, `housekeepingIntent.test.js`, `maintenanceStayCheck.test.js`, `comfortRequests.test.js`, guest-safety/privacy/verification tests, PMS booking/upsell tests, and email/WhatsApp ingestion tests. The repository's full `npm test` command also includes live-database suites; run those only against the designated isolated test database.
