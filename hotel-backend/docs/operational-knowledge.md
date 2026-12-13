# Operational knowledge

Manager Settings > Knowledge Base retains the existing four document categories and adds the proposed four groups: property knowledge, guest services, operational intelligence and dynamic knowledge.

## Separation of responsibilities

- Approved knowledge provides hotel facts. Retrieval is scoped to the hotel on both documents and chunks. Draft, archived, staff-only, unindexed, future and expired sources are excluded from guest answers.
- Structured service records and intent rules control the existing task executor. Written SOPs remain staff reference material; text cannot authorize tools, charges, refunds, identity changes or safety exceptions.
- The existing verified PMS flow supplies stay and assigned-room context. Catalogue aliases do not establish guest identity.

No example hotel policy, complimentary entitlement or price is seeded as fact. Managers configure and approve their own entries. Existing indexed documents remain usable; dynamic documents without an expiry are marked for review by the migration.

## Entries and workflow

`KnowledgeEntry` stores articles, FAQs, service catalogue records, structured rules and temporary announcements. Approval captures manager ID and time; edits require the current version. Draft/archived entries are not used. Announcement entries require an expiry. Staff procedures are not exposed in guest answers.

A complimentary, available service can create a task after the normal room/stay checks. Chargeable, unavailable, confirmation-required or non-task services go to staff review. Overlapping service definitions also require review. Existing upsell quotes and charges continue through the existing catalogue/PMS flow.

Service rules can match a specific intent (such as `hk.extra_duvet`) or its parent (such as `hk.item_request` or `maintenance.problem`). `staff_review` is restrictive; `allow` retains normal safeguards. A `clarify` rule asks its configured question and sends subsequent handling to Front Office. Service date/time requirements have a separate recent-message continuation, so a short timing answer resumes the original request. Default service requests do not ask for a date or time.

Department schedules and shared Front Office assistance still apply. The service department may be Housekeeping or Front Office. Repairs remain governed by existing Maintenance routing and safety rules.

## Answers, gaps and references

Retrieval selects relevant approved source text and relevant hotel profile fields. Active temporary notices are prioritized. The answerer must cite supplied source IDs and report incomplete/conflicting information. Invalid citations or missing facts trigger the existing staff escalation and a knowledge-gap record instead of an invented policy. Retrieval is lexical; configured aliases and clear source titles improve matching. Source-ID validation does not independently prove every model-generated sentence, so staff review remains the fallback for uncertain answers.

`KnowledgeGap` aggregates normalized unanswered questions per hotel, with contact/numeric details redacted from its question field. The manager can dismiss a gap or publish an approved FAQ answer in one transaction. The AI never approves its own answer. Personal-information and identity verification failures remain governed by the existing PMS/privacy controls.

AI messages retain source names and `knowledgeReferences` containing source IDs/versions. Conversation source labels remain compatible with the existing UI; hover over a reply source to inspect its reference. Created tasks retain knowledge reference metadata. Source metadata identifies the version used; it is not a full historical copy of the source document.

## Rollout

1. Apply pending migrations, including `20261213000000_guest_intent_entities` and `20261214000000_operational_knowledge`, to the intended database using the established deployment process.
2. Generate Prisma Client and deploy backend and frontend together. No production migration is run by this code change.
3. Managers add/review their service catalogue, approve factual entries, and configure dated disruptions. Blank categories intentionally remain blank until hotel-specific facts are supplied.

The new Word parser uses the already locked JSZip 3.10.1 package as a direct dependency. Corrupt/binary documents fail indexing rather than becoming AI facts.

Focused verification: `node --test src/tests/operationalKnowledge.test.js src/tests/guestIntent.test.js src/tests/hotelInformation.test.js src/tests/whatsappReal.test.js`. The database integration suite must run against a disposable test database, not the live hotel database.
