# Automated Message Trail UI — Audit & Reference Notes

This document summarizes the owner's requirements, completed items, current repository state, and full verification/audit findings for the Automated Message System Trail UI (`merasoftware` + `backend`).

---

## 1. Owner's Core Expectations & Principles

- **No patchwork and no unnecessary UI bloat:** The Trail editor form already has many controls. No extra labels, hints, or redundant options should be added unless strictly required.
- **Logic over blind guards:** Every trigger point, condition, and dropdown visibility rule should match actual backend behavior (`emitAction` callers and `communicationActions.js` catalog), rather than applying blind UI guesses.
- **Verify all triggers and downstream options end-to-end:** Audit all trigger points (not just a small sample) and verify how each choice affects Instant Message controls, Conditions, Template boxes, Reminder timing/repeat, and List Cards.

---

## 2. Work Already Completed (Do Not Redo)

The following items were already implemented and verified in prior commits/edits:

1. **Trail & Template Save Performance + Timeout Differentiation:**
   - `E:\Allprojects\backend\helpers\actionRuleWorker.js`: Added `upsertRunsBulk` (`Run.bulkWrite` in 1000-op chunks), scoped `planProjectedMonthlyRuns(trailId)` by `trailId`, batched N+1 queries inside `planProjectedMonthlyRuns`, and added `isServicePlan` DB filtering for `monthly` / `one_time` scopes in `syncActiveOrdersAndInvoices`.
   - `E:\Allprojects\backend\helpers\communicationMessageLibrary.js`: Optimized `syncLibraryItemToTrails` (rename updates `Trail` only; content save updates `Trail`, matching `Rule.steps`, and `scheduled` `Run` in-place without cancelling runs or rescanning 500 orders).
   - `E:\Allprojects\merasoftware\src\lib\portal-api.ts`: Differentiated `TimeoutError`/`AbortError` (`504`) from connection failure (`503`).
2. **Trail Editor Core Flow Fixes (`automated-message-panel.tsx` & `visual-text.ts`):**
   - New stages (`addStage`) and new reminders (`addStageReminder`, `addFocusedStageReminder`) start with empty start triggers and empty `Stop when` triggers.
   - `Applies to` (`renderScopeStrip`) renders below every stage's trigger point (Stage 1, Stage 2, Stage 3+), synced to the trail-level `form.scope`.
   - `PlanPolicyControl` selector (`Who controls plan pause / expiry?`) sits above `SystemActionsEditor`, with action-specific conflict/bypass warnings below (shown only when a `plan.*` action is selected).
   - Footer buttons use `hasPendingChanges`: `Save changes` is disabled when unchanged, and `Save changes & close` switches to `Close` when unchanged.
   - `visual-text.ts`: Fixed leading/trailing space handling in `wrapInlineMark` (`**...**` / `_..._`), backend `whatsappQueue.js` `messageText` space normalization, and Enter blank-line round-trip (`\r?\n[ \t]*\r?\n` + `<p><br></p>` -> `""`).
3. **One-Time Package Countdown & Smart Variables:**
   - Automatic 3-day default pre-expiry / pre-deactivation countdown (`paymentDueRibbon.js`, `getUserOrder.js`, `PaymentAlert.js`).
   - One-time package `inactivityCountdownDays` setting (default `3`, `0 = off`, custom days e.g. `3/10/15`) across `sales-packages.ts`, `packages-manager.tsx`, `salesPackages.js`, `projectPricing.js`, `paymentDueRibbon.js`.
   - Lead direct-message project picker, inline missing-variable handling, and `LeadRichMessageEditor` (`leadMessage.js`, `AdminLeadDetailPage.js`).
   - Smart variables `{{remainingDays}}` (`remaining_days`) and `{{elapsedDays}}` (`elapsed_days`) in `actionRuleWorker.js` and `automated-message-options.ts`.
4. **Saved Template / Reminder Audience Filter Pill Overflow:**
   - Scoped `.capsule-panel button[role="option"]` in `E:\Allprojects\merasoftware\src\app\globals.css` and `E:\Allprojects\merasoftware\src\app\admin\communication\automated-message.module.css` (plus `white-space: nowrap` on `.audFilterBtn`) so `Show: Client | Admin | Both` fits on one compact line with no horizontal scrollbar.
   - *(Note: `globals.css` and `automated-message.module.css` are currently modified in the `merasoftware` working tree.)*

---

## 3. Pending Items — Full Audit & Verification Findings

### Item 1: Instant Message Actor Dropdowns (`When Admin does it` vs `When Client / System does it`)
- **Current UI Location:** `E:\Allprojects\merasoftware\src\app\admin\communication\automated-message-panel.tsx` (around lines 2925–2980).
- **Current Behavior:**
  - Whenever `state.audience !== "off"` and `onChangeAdminControl` / `onChangeUserControl` are provided, **both** `"When Admin does it"` (`Auto` / `Show live Send popup` / `Off`) and `"When Client / System does it"` (`Auto` / `Hold in Review & delivery` / `Off`) are rendered unconditionally for every trigger.
- **Note on `Admin / Team only` (`state.audience === "admin"`):**
  - The two dropdowns control **who triggered the event**, not **who receives the message**.
  - On `Admin / Team only`, `"When Client / System does it"` is genuinely valid and needed (e.g., when a client uploads files or the system expires a plan, Admin receives an alert). A blind guard hiding `"When Client / System does it"` on `Admin / Team only` would break that use case.
  - However, showing `"Show live Send popup"` on `"When Admin does it"` when the recipient is `Admin / Team only` (Admin sending an alert to Admin) was noted as confusing.
- **Full 44-Trigger Origin Audit (from `E:\Allprojects\backend\helpers\communicationActions.js` `TRIGGER_BY_ACTION_ID` + `EXTRA_ORIGINS_BY_TRIGGER`):**
  - **Admin-only in catalog (16):**
    `plan.payment_rejected`, `invoice.resent`, `invoice.manual_reminder`, `project.cancelled`, `project.upgraded`, `plan.work_updated`, `start_request.closed`, `plan.upload_updated`, `lead.created`, `lead.proposal`, `lead.message`, `lead.final_message_started`, `final_message.stopped`, `reservation.extended`, `client.account_created`, `broadcast.sent`.
  - **Client / Website / System-only in catalog (11):**
    `order.upi_pending`, `bank.account_updated`, `preview.updated`, `plan.closed`, `package.start_requested`, `reservation.start_requested`, `reservation.expired`, `user.signed_in`, `user.signed_up`, `ticket.updated`, `whatsapp.ad_received`.
  - **Both (`Admin` + `Client/Website/System`) in catalog (11):**
    `invoice.created`, `payment.received`, `wallet.recharged`, `project.created`, `plan.started`, `project.step_updated`, `plan.requested`, `upload.completed`, `reservation.created`, `account.updated`, `subscription.updated`.
  - **Unmapped / `NONE` origins in catalog (6):**
    `installment.due`, `project.completed`, `project.deactivated`, `plan.expired`, `comment.posted`, `comment.approved`.
- **Critical Gap Discovered During Testing (`upload.completed` / `A14`):**
  - An earlier frontend-only attempt (`work59`, later reverted by the owner) hid actor dropdowns using `t.origins` from `actions?view=catalog`, and fell back to showing both when `origins` was empty.
  - When tested on **`Update request / upload completed` (`upload.completed`)**, **`When Admin does it` STILL appeared**.
  - **Root Cause:** In `E:\Allprojects\backend\helpers\communicationActions.js` (line 167), `A14` (`Admin POST /api/admin/uploads/:requestId/retry-delivery`) is mapped to `'upload.completed'`, even though `uploadCompleted` (`upload.completed`) is only emitted on client upload submissions (`E:\Allprojects\backend\helpers\uploadNotifications.js:16`), never on `retry-delivery`.
  - Because `A14` gave `upload.completed` an `Admin` origin, the UI treated `upload.completed` as a mixed (`Both`) trigger.
- **Unverified Corner Still Open for Item 1:**
  - The remaining 10 triggers in the `BOTH` group (`invoice.created`, `payment.received`, `wallet.recharged`, `project.created`, `plan.started`, `project.step_updated`, `plan.requested`, `reservation.created`, `account.updated`, `subscription.updated`) and the 6 `NONE` triggers (`installment.due`, `project.completed`, `project.deactivated`, `plan.expired`, `comment.posted`, `comment.approved`) have **not** yet been individually cross-checked against actual `emitAction` calls in `backend` to confirm whether any other catalog origin mappings are inaccurate or missing.

---

### Item 2: Reminder Timing `hours` Unit vs Day-Based `Repeat mode`
- **Current UI Location:** `E:\Allprojects\merasoftware\src\app\admin\communication\automated-message-panel.tsx` (lines 3832–3912).
- **Observed Issue:**
  - When a reminder's timing step unit is set to `hours` (e.g., `2 hours after trigger` or `2 hours before due`), the `Repeat mode` section below continues to render day-based options: `"Repeat daily until stopped"`, `"Repeat for fixed number of days"`, `For (days)`, `Every (days)`, and `Per day (1x..4x / day)`.
- **Audit Finding:**
  - Hourly reminders (such as reservation countdowns in `actionRules.test.js` `B35`) use `repeatMode: "off"`.
  - When all active steps of a reminder use `hours` and `repeatMode === "off"`, the day-based `Repeat mode` block creates clutter and logical mismatch without adding value (if `repeatMode !== "off"` on an existing saved rule, keeping it visible avoids breaking existing configurations).

---

### Item 3: Trail List Card UI (`Review` Badge & Summary Line)
- **Current UI Location:** `E:\Allprojects\merasoftware\src\app\admin\communication\automated-message-panel.tsx`:
  - `buildFlowTokens` (lines 1464–1481)
  - Trail list card rendering (lines 7115–7138)
- **Observed Issues:**
  1. The `Review` badge (line 7129: shown when `control`, `adminActionControl`, or `userActionControl` is `"review"`) is unclear to the owner and adds visual clutter to the card header.
  2. The summary line (`tokens.join(" → ")`, line 7136) repeats full trigger labels and stop-trigger lists across stages, producing overly long strings that truncate mid-word with `...` and fail to clearly communicate what the trail does at a glance.
- **Desired Outcome:**
  - Remove the `Review` badge from the list card header.
  - Replace the long truncated `→` chain with a concise, plain summary showing what the trail does and how it flows (without over-complicating the card).

---

## 4. Key Files Reference

- `E:\Allprojects\merasoftware\src\app\admin\communication\automated-message-panel.tsx` — Trail editor dialog, `controlsNode`, `Repeat mode`, `buildFlowTokens`, and trail list cards.
- `E:\Allprojects\merasoftware\src\app\admin\communication\automated-message-options.ts` — `WorkItem` and `triggerToWork` catalog mapping.
- `E:\Allprojects\merasoftware\src\app\admin\communication\action-rule-helpers.ts` — `TriggerGroup` and `TriggerOrigin` types.
- `E:\Allprojects\backend\helpers\communicationActions.js` — `TRIGGER_BY_ACTION_ID`, `EXTRA_ORIGINS_BY_TRIGGER`, and `buildTriggers`.
- `E:\Allprojects\backend\helpers\actionEvents.js` — `ACTIONS` trigger definitions and `emitAction` helpers.
