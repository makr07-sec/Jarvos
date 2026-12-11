// The docs ship inside the app, so they open offline and match the installed version.
import userGuide from "../../../docs/USER_GUIDE.md?raw";
import skills from "../../../docs/SKILLS.md?raw";
import notice from "../../../NOTICE.md?raw";

export type DocId = "guide" | "skills" | "notice";

/** The documents themselves are English; their titles follow the window. */
export const DOCS: Record<DocId, { title: { en: string; de: string }; source: string }> = {
  guide: { title: { en: "User guide", de: "Anleitung" }, source: userGuide },
  skills: { title: { en: "Skill reference", de: "Skill-Referenz" }, source: skills },
  notice: { title: { en: "Third-party licenses", de: "Lizenzen von Drittanbietern" }, source: notice },
};
