# Shared guest workflow across email and WhatsApp

All active email providers (Gmail, Microsoft 365 and IMAP), the authenticated legacy email adapter, and WhatsApp call `processInboundGuest`. It delegates to the existing shared intent, safety, knowledge, verification and execution engine. Provider adapters retain their own receipt checkpoints, retry handling and delivery APIs.

- A newly received message reopens a resolved conversation using a compare-and-set. Existing staff takeover and escalation are retained.
- Autonomous replies require hotel Autonomous mode and enabled automatic replies. Email recovery imports and automated emails do not execute guest automation.
- An open escalation can answer a factual question or acknowledge a new message without executing a second task. It does not silently close the existing issue.
- Provider receipts prevent reprocessing. Email checks current staff ownership and automation settings again before sending a prepared reply. Uncertain sends retain existing reconciliation behavior.
- Email processing removes standard Gmail/Outlook quoted history so a prior request is not interpreted as a fresh order. Current email content is processed with the same rules as WhatsApp text.

Ordinary room work (supplies, cleaning preferences, cleaning requests and maintenance) uses the current verified stay/room when available. Otherwise, room and reservation name are requested and checked through the existing limited PMS matching flow. Such a match authorizes only the current operational request; it does not establish a general authenticated identity or permit billing/reservation changes. Safety emergencies still escalate immediately and commercial, access and reservation requests keep their existing stronger controls.

`hk.no_cleaning` is now an ordinary `hk.cleaning` workflow instead of an unconditional Front Office escalation. It creates a Housekeeping task with `cleaning_instruction: skip` and a hotel-local service date. A task records a request; it does not itself mutate the PMS or housekeeping schedule. Date ranges and ambiguous weekday instructions ask for clarification rather than silently selecting a date.

No new migration or frontend deployment is needed for this change on the existing intent/knowledge schema. Deploy the backend to activate it. Previously escalated conversations retain their state and require the usual staff review before normal task automation resumes; this change does not replay old messages or auto-close staff work.
