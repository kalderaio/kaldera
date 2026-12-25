/**
 * Which workflow actions the user may take now, and why not when an action is shown but refused:
 * - draft: save and submit (events.assessments.write);
 * - in review: return and publish (events.assessments.review); the author publishes their own only as an owner of the catalogue;
 * - published: withdraw (events.assessments.review).
 */
import type { Assessment } from "../../api/schemas";

export type Rights = { subject: string; write: boolean; review: boolean; admin: boolean };

export type Actions = {
  edit: boolean;
  save: boolean;
  refresh: boolean;
  submit: boolean;
  return: boolean;
  publish: boolean;
  /** Why publishing is refused although the report is in review (the author without admin). */
  publishBlocked: "ownReport" | null;
  /** Publishing one's own report as an administrator (recorded as such). */
  selfPublish: boolean;
  withdraw: boolean;
};

export function actionsFor(a: Assessment, r: Rights): Actions {
  const draft = a.status === "draft";
  const review = a.status === "in_review";
  const own = !!a.author && a.author === r.subject;
  const mayPublish = review && r.review && (!own || r.admin);
  return {
    edit: draft && r.write,
    save: draft && r.write,
    refresh: draft && r.write,
    submit: draft && r.write,
    return: review && r.review,
    publish: mayPublish,
    publishBlocked: review && r.review && own && !r.admin ? "ownReport" : null,
    selfPublish: mayPublish && own,
    withdraw: a.status === "published" && r.review,
  };
}

/** What publishing needs from the text: a level change carries a reason and advice in at least one language. */
export function publishProblem(a: Pick<Assessment, "level" | "interpretation_id" | "interpretation_en" | "recommendations_id" | "recommendations_en">, current: Assessment["level"]): "needReason" | null {
  if (!a.level || a.level === current) return null;
  const interp = (a.interpretation_id + a.interpretation_en).trim();
  const rec = (a.recommendations_id + a.recommendations_en).trim();
  return interp && rec ? null : "needReason";
}

/** Submitting needs a summary in at least one language. */
export function submitProblem(a: Pick<Assessment, "summary_id" | "summary_en">): "needSummary" | null {
  return (a.summary_id + a.summary_en).trim() ? null : "needSummary";
}
