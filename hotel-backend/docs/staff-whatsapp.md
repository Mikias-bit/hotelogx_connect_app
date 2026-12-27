# Staff WhatsApp conversations

Housekeeping and Maintenance dashboards include their department's staff conversation panel. Register active workers with WhatsApp enabled in Assignments. The panel lists those workers even before their first message, and shows new assignments, worker replies and delivery updates. Previously unrecorded messages cannot be recovered by this change.

Housekeeping and Maintenance users can read and reply only to their own department's workers in their hotel. Front Office can read these worker conversations. The global bell and its AI activity / WhatsApp tabs are shown only to Managers and Front Office, on desktop and mobile.

Managers see separate conversations with Front Office team accounts and Housekeeping / Maintenance managers or supervisors, not the assignment worker lists. Configure these in Settings > Users & Roles > Contact details. Contacts must have WhatsApp enabled and a valid international phone number. Front Office accounts qualify by role; Housekeeping and Maintenance accounts need Manager, Supervisor, Head, Lead or Leader in their job title. Only the hotel's managers can edit contact details. Duplicate numbers across WhatsApp-enabled team accounts are rejected when saving.

Management conversations are isolated from worker conversations, even if a supervisor is also registered as a worker. Incoming messages on the coordination number open the manager reply window and appear in the management conversation; signed task actions, explicit task commands and pending problem notes retain their worker workflows. Disabling WhatsApp, deleting the account or changing the phone removes the old management conversation from the available contacts. Existing worker history remains with the department.

The panel scrolls vertically on short screens. Message history scrolls independently; the composer and Send button do not shrink or get clipped, and the text field cannot resize beyond the panel.

Free-text dashboard replies require a recent inbound message from the worker on the coordination number. The application uses a conservative 23.5-hour window. Outside that window, it asks the worker to reopen replies. Existing approved assignment templates and task buttons continue to work. A recent dashboard conversation accepts ordinary worker replies without sending another task menu; explicit TASKS, HOUSEKEEPING and MAINTENANCE commands and pending problem notes retain their task workflows.

Outbound history distinguishes sending, accepted, sent, delivered, read, failed and uncertain states. Accepted does not mean delivered. The browser supplies an idempotency key so retrying the same request cannot send a second message. Signed worker action IDs are never exposed as executable dashboard buttons.

Deploy the additive migration `20261227000000_staff_conversations` before the backend, then deploy the frontend. No new environment variables are required. The existing verified coordination WhatsApp connection is used.

Validation: `npm run test:whatsapp`, `npm run test:operations:database` (isolated temporary schema, mocked outbound sends), and frontend `npm run lint` / `npm run build`.
