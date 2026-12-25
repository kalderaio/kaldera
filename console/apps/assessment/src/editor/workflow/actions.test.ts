import { describe, expect, it } from "vitest";
import { direction } from "../../levels/levels";
import { assessmentFixture } from "../../test/fixtures";
import { actionsFor, publishProblem, submitProblem } from "./actions";

const writer = { subject: "ana@obs", write: true, review: false, admin: false };
const reviewer = { subject: "sei@obs", write: true, review: true, admin: false };
const admin = { subject: "admin@obs", write: true, review: true, admin: true };

describe("workflow actions", () => {
  it("a draft is written and submitted by writers; only reviewers act on submitted reports", () => {
    const draft = assessmentFixture({ status: "draft", author: "ana@obs" });
    expect(actionsFor(draft, writer)).toMatchObject({ edit: true, submit: true, publish: false, return: false });
    const inReview = assessmentFixture({ status: "in_review", author: "ana@obs" });
    expect(actionsFor(inReview, writer)).toMatchObject({ edit: false, publish: false, return: false, publishBlocked: null });
    expect(actionsFor(inReview, reviewer)).toMatchObject({ publish: true, return: true, selfPublish: false });
  });

  it("four eyes: the author does not publish their own, unless an administrator", () => {
    const own = assessmentFixture({ status: "in_review", author: "sei@obs" });
    expect(actionsFor(own, reviewer)).toMatchObject({ publish: false, publishBlocked: "ownReport" });
    const adminOwn = assessmentFixture({ status: "in_review", author: "admin@obs" });
    expect(actionsFor(adminOwn, admin)).toMatchObject({ publish: true, selfPublish: true });
  });

  it("published reports are only withdrawn, by reviewers", () => {
    const pub = assessmentFixture({ status: "published" });
    expect(actionsFor(pub, writer).withdraw).toBe(false);
    expect(actionsFor(pub, reviewer)).toMatchObject({ withdraw: true, edit: false, publish: false });
  });

  it("a level change needs an interpretation and recommendations; submitting needs a summary", () => {
    const a = assessmentFixture({ level: "siaga", interpretation_id: "", interpretation_en: "", recommendations_id: "Jauhi 5 km", recommendations_en: "" });
    expect(publishProblem(a, "waspada")).toBe("needReason");
    expect(publishProblem({ ...a, interpretation_en: "Inflation continues." }, "waspada")).toBeNull();
    expect(publishProblem(a, "siaga")).toBeNull(); // no change
    expect(submitProblem({ summary_id: " ", summary_en: "" })).toBe("needSummary");
  });

  it("names the direction of a proposed level", () => {
    expect(direction("waspada", "siaga")).toBe("raise");
    expect(direction("siaga", "waspada")).toBe("lower");
    expect(direction("siaga", "siaga")).toBe("keep");
    expect(direction(null, "normal")).toBe("first");
    expect(direction("siaga", null)).toBe("none");
  });
});
