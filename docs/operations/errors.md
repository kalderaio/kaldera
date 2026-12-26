# Error codes

What each error code means, why it happens and what to do about it. The console shows the same explanation under an
error, with the code and the request ID.

This page is generated from [contracts/errors.yaml](../../contracts/errors.yaml): change the catalogue, then run
`go run ./platform/tools/contractgen` from the repository's root.

## The shape of an error

The alarms, aviation, broadcast, gas, lahar, logbook and planner services answer every refused request with the same
JSON object:

```json
{
  "error": "two-person rule: the report's author cannot sign it",
  "code": "obslog.two_person_rule",
  "request_id": "9f2c41d07be3a856"
}
```

| Field | Meaning |
| --- | --- |
| `error` | What is wrong with this request, for people. Its wording can change. |
| `code` | The kind of error, from the tables below. Programs go by it; it always comes with the same HTTP status. |
| `request_id` | The request, as the logs name it. The X-Request-Id header holds the same value. |
| `field` | The field or parameter at fault, when it is one. |
| `details` | More facts for a program, such as `existing_id`. Only some codes have it. |

A status of 400 is a mistake in the request, 403 something this person may not do, 409 a rule or the present state
that forbids it, and 5xx a fault on the platform's side.

## Finding an error in the logs

Every reply carries the request ID, and every service writes it as `request_id` in its log. Search for it in
the Logs app, or in a cluster with `kubectl logs deploy/<service> | grep <request id>`. The cause of
a 5xx is only there: a reply never holds it.

## Shared codes

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `already_exists` | 409 | Another one has the same name, code, address or id. | Use the one that exists, or choose another name. |
| `authorization_unavailable` | 503 | The service that answers who may do what cannot be reached, so the request was refused to be safe. | Try again in a minute. If it repeats, an administrator should check OpenFGA. The same request can succeed later. |
| `body_too_large` | 413 | The body is larger than this operation accepts. | Send less at a time, such as fewer rows or a smaller picture. |
| `edit_conflict` | 409 | Someone else saved a change after you opened it. | Reload to see their change, then make yours again. |
| `field_required` | 400 | A required field or parameter is missing or empty. field names it. | Fill in that field and send it again. |
| `internal` | 500 | The service failed in a way it did not expect. The details are in its log, never in the reply. | Try again. If it repeats, give an administrator the request ID to look up in the logs. The same request can succeed later. |
| `invalid_body` | 400 | The body is not a JSON object, or it broke off on the way. | Send one JSON object. If a program sent it, check its Content-Type and Content-Encoding. |
| `invalid_field` | 400 | One field or parameter has the wrong type, or a value outside what is allowed. field names it. | Correct that field and send it again. |
| `invalid_request` | 400 | The values do not fit together, or something in the request is not allowed. | Correct what the message says and send it again. |
| `method_not_allowed` | 405 | The address exists but not for this HTTP method. The Allow header lists those it takes. | Use one of the methods in Allow. |
| `mfa_required` | 403 | A critical action needs a second factor confirmed in the last ten minutes. | Confirm with your passkey or authenticator app, then repeat the action. details.max_age gives the limit in seconds. |
| `not_found` | 404 | What the request names does not exist. It may have been deleted, or its id is wrong. | Reload the list and open it from there. |
| `permission_denied` | 403 | The account does not hold the permission this action needs. | Ask an administrator for a role that includes it. |
| `route_not_found` | 404 | The service has no such address. The caller and the service may be of different releases. | Check the address against the API reference, and that both run the same release. |
| `storage_unavailable` | 503 | The service cannot reach its database. Nothing was changed. | Try again in a minute. If it repeats, an administrator should check PostgreSQL and the service's log. The same request can succeed later. |
| `unauthenticated` | 401 | The request has no token, or its token has expired or was revoked. | Sign in again. A program needs a new token from IAM. |
| `unsupported_encoding` | 415 | The body is compressed in a way the platform does not read. | Send it with Content-Encoding gzip, or uncompressed. |

## Alarms

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `alarms.criteria_not_configured` | 503 | The alarms service runs without the settings that criteria need. | An administrator should check the service's configuration and its log at start. |
| `alarms.drill_blocked` | 409 | Another drill is running, or a critical alarm is open. A drill never competes with a real alarm. | Start the drill once that alarm or drill has ended. The same request can succeed later. |
| `alarms.drill_ended` | 409 | The drill was acknowledged, stopped or failed already. | Read its result in the list of drills, or start a new one. |
| `alarms.drill_not_shelvable` | 409 | A drill measures how fast someone answers, so it cannot be shelved. | Acknowledge the drill as you would a real alarm. |
| `alarms.not_a_person` | 403 | The inbox belongs to a person, and this token belongs to a service or a device. | Call it with a person's token. |
| `alarms.team_in_use` | 409 | An alarm rule sends its alarms to this team, and would lose them. | Point the rule named in the message at another team, then delete this one. |
| `alarms.wrong_state` | 409 | The alarm is no longer in a state that allows this, often because someone else handled it first. | Reload the alarm to see who did what, and act on its present state. |

## Aviation notices

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `aviation.already_corrected` | 409 | Another notice already corrects this one. | Correct the latest notice, which the message names. |
| `aviation.another_awaiting_approval` | 409 | A volcano has one notice waiting for approval at a time, so that numbers stay in order. | Have the waiting notice approved or returned, then submit this one. The same request can succeed later. |
| `aviation.approval_off` | 409 | The two-person rule is off, so there is no approval to submit to. | Send the notice directly, or turn the rule on in the settings. |
| `aviation.approval_required` | 409 | The two-person rule is on, so a notice cannot go out on one person's word. | Submit the notice; someone else approves it, and approval sends it. |
| `aviation.incomplete` | 409 | The notice breaks one or more rules of the format. The message names each. | Correct the marked fields and submit or send it again. |
| `aviation.no_recipients` | 409 | Nobody would receive the notice: there is no active recipient. | Add or activate a recipient in the settings, then send it. |
| `aviation.not_awaiting_approval` | 409 | The notice is not waiting for a decision. Someone may have decided already, or its author has not submitted it. | Reload the notice and read its history. |
| `aviation.not_draft` | 409 | A notice is fixed once it is submitted or sent, so that what was approved is what aviation receives. | Return a submitted notice to its author to change it. Correct a sent one with a new notice. |
| `aviation.not_sent` | 409 | Only a sent notice can be corrected or delivered again. | Edit the draft instead, or send it first. |
| `aviation.nothing_to_retry` | 409 | Every delivery has succeeded or is still under way. | Nothing is needed. Reload the notice to see each delivery. |
| `aviation.observation_in_use` | 409 | A notice cites this observation as its evidence. | Keep it. If it is wrong, record a new observation and correct the notice. |
| `aviation.two_person_rule` | 403 | The person who submitted a notice cannot also review it. | Ask another person with the right to approve notices. |

## Broadcast

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `broadcast.already_sent` | 409 | The broadcast has been sent or scheduled, and is kept as a record of what people were told. | Cancel it if it is still scheduled, or write a new broadcast. |
| `broadcast.approval_not_needed` | 409 | Broadcasts of this priority go out without approval. | Send it directly. |
| `broadcast.approval_required` | 409 | Broadcasts of this priority need another person's approval before they go out. | Submit the broadcast, and have someone else approve it. |
| `broadcast.bad_signature` | 401 | A callback's signature does not match the channel's secret. It may not come from the provider. | Check that the secret here equals the one at the provider. If it does, treat the call as hostile. |
| `broadcast.callbacks_disabled` | 404 | A provider called back, but callbacks for that channel are not set up. | Connect the channel and set its callback secret, or remove the address at the provider. |
| `broadcast.channel_not_connected` | 409 | The channel has no working connection to its provider. | Connect the channel in the Broadcast settings and send yourself a test message. |
| `broadcast.group_in_use` | 409 | A segment's rules use this group. | Change that segment's rules first, then delete the group. |
| `broadcast.no_matching_contact` | 409 | None of the people named has a contact in Broadcast, so nobody was told. | Add the people on duty as contacts, with the same email address as their accounts. |
| `broadcast.not_ready` | 409 | One or more send checks fail, such as a missing translation or an audience of nobody. The message names each. | Open the review step, correct what it marks and send again. |
| `broadcast.nothing_to_retry` | 409 | No failed message can be sent again: none failed, or the failures are permanent, such as a wrong number. | Open the recipients to see each failure, and correct the contacts concerned. |
| `broadcast.secrets_not_configured` | 409 | The service has no encryption key, so it refuses to store a password or token. | Give a reference to the secret (ref:env:BROADCAST_NAME or ref:file:NAME), or have an administrator set the key. |
| `broadcast.template_in_use` | 409 | A broadcast that has not been sent uses this template. | Send or delete that broadcast, or choose another template for it, then delete this one. |
| `broadcast.template_wrong_state` | 409 | The template is not at the step of its review that allows this. | Reload the template. One in review waits for its decision before anyone changes it. |
| `broadcast.two_person_rule` | 403 | The person who wrote or submitted this cannot also approve it. | Ask another person with the right to approve. |
| `broadcast.verification_failed` | 403 | WhatsApp's check of the callback address gave another verify token than the one set here. | Copy the verify token from the channel's settings to the provider and verify again. |
| `broadcast.whatsapp_refused` | 502 | WhatsApp did not accept the template. The message gives its reason when it gave one. | Correct the text to follow WhatsApp's template rules, or try again if it could not be reached. |
| `broadcast.wrong_state` | 409 | The broadcast is not in a state that allows this, often because someone else acted first. | Reload the broadcast and act on its present state. |

## Gas

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `gas.has_samples` | 409 | Samples belong to it and would lose their place. | Move or delete its samples first. |
| `gas.import_has_errors` | 409 | Some rows of the file cannot be read, and an import saves all of them or none. | Correct the rows the preview lists, then import the file again. |
| `gas.instrument_inactive` | 409 | The instrument is set inactive, so it takes no measurements. | Set it active in the settings if it is measuring again. |
| `gas.results_exist` | 409 | The sample already has results, and they are not replaced silently. | Send the new results as a correction, with its reason. |
| `gas.sample_on_record` | 409 | An analysed sample stays on record, as its results are used in the trends. | Keep it. Correct its results if they are wrong. |
| `gas.sample_wrong_state` | 409 | The sample is at another step on its way from the field to the laboratory. | Reload the sample and record the step that comes next. |

## Lahar

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `lahar.already_reviewed` | 409 | Someone confirmed, rejected or recorded this flow detection already. | Reload the detections and open the lahar it became, if any. |
| `lahar.has_history` | 409 | Recorded lahars or flow detections belong to it, and it keeps their history. | Set it inactive instead of deleting it. |
| `lahar.nothing_to_acknowledge` | 409 | The river is normal, or someone acknowledged its alarm first. | Reload the river to see its state and who acknowledged it. |

## Logbook

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `obslog.already_corrected` | 409 | The report has a correction already. details.existing_id names it when the request asked for a new one. | Open that correction and work on it. |
| `obslog.already_published` | 409 | The report was sent to its readers already. | Retry its delivery if some did not get it. To send other content, correct the report. |
| `obslog.board_not_yours` | 403 | Only a board's owner or a reviewer changes it. | Save a copy, which is yours to change. |
| `obslog.no_broadcast_groups` | 409 | No Broadcast group is chosen to receive this volcano's reports. | Choose the groups in the logbook's settings, then publish again. |
| `obslog.not_draft` | 409 | A report is fixed once it is submitted or signed. | Return a submitted report to its author to change it. Correct a signed one. |
| `obslog.not_published` | 409 | There is no delivery to retry: the report has not been published. | Publish the report first. |
| `obslog.not_signed` | 409 | Only a signed report can be corrected or published. | Edit the draft, or have the report signed first. |
| `obslog.not_submitted` | 409 | Only a submitted report can be signed or returned. Someone may have done so already. | Reload the report and read its history. |
| `obslog.nothing_to_retry` | 409 | The delivery has succeeded or is still under way. | Nothing is needed. Reload the report to see its delivery. |
| `obslog.period_not_ended` | 409 | The report covers a period that is still running, so its data can still change. | Sign it once the period has ended. The same request can succeed later. |
| `obslog.post_has_entries` | 409 | Entries were written from this observation post and refer to it. | Set the post inactive, and add a new one if it moved. |
| `obslog.post_inactive` | 409 | The observation post is set inactive. | Choose another post, or set this one active in the settings. |
| `obslog.report_exists` | 409 | The volcano already has a report of this kind for this period. details.existing_id names it. | Open that report. If it is signed and wrong, correct it. |
| `obslog.report_incomplete` | 409 | A part of the report that must be written or confirmed is still open. The message names it. | Complete that part, or leave it out if the template allows, and submit again. |
| `obslog.shift_empty` | 409 | Nobody wrote an entry in this shift, so there is nothing to sign. | Write at least one entry, even if only that nothing was seen. |
| `obslog.shift_not_started` | 409 | The shift lies in the future. | Sign it once it has started and holds an entry. The same request can succeed later. |
| `obslog.shift_signed` | 409 | A signed shift is closed: its entries are a record and no longer change. | Write a new entry in the present shift that says what was wrong. |
| `obslog.two_person_rule` | 403 | The person who wrote a report cannot also sign it. | Ask another reviewer to sign it. |

## Planner

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `planner.dependency_cycle` | 409 | The tasks would wait for each other, so none could start. | Remove one of the dependencies in the circle. |
| `planner.open_task_exists` | 409 | The schedule has an unfinished task, and has one at a time. | Finish or cancel that task first. |
| `planner.open_tasks` | 409 | Tasks of the plan, or subtasks of the task, are not done yet. | Finish or cancel them. A plan can also be completed anyway. |
| `planner.plan_closed` | 409 | The plan is completed or cancelled. | Reopen the plan, then make the change. |
| `planner.plan_incomplete` | 409 | A plan needs objectives and a lead before anyone can review it. | Fill in what the message names, then submit it. |
| `planner.plan_wrong_state` | 409 | The plan is at a step that does not allow this, often because someone else moved it on. | Reload the plan and act on its present step. |
| `planner.registry_unavailable` | 503 | The registry cannot be reached, so the stations, places and equipment named cannot be checked. | Try again in a minute. If it repeats, an administrator should check the registry service. The same request can succeed later. |
| `planner.task_blocked` | 409 | The task waits for others that are not finished. The message names them. | Finish those first, or remove the dependency. |
| `planner.two_person_rule` | 403 | The person who submitted a plan cannot also approve it. | Ask another reviewer to approve it. |
