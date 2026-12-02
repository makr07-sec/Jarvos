// The docs ship inside the app, so they open offline and match the installed version.
import userGuide from "../../../docs/USER_GUIDE.md?raw";
import skills from "../../../docs/SKILLS.md?raw";
import notice from "../../../NOTICE.md?raw";

export type DocId = "guide" | "skills" | "notice";

export const DOCS: Record<DocId, { title: string; source: string }> = {
  guide: { title: "User guide", source: userGuide },
  skills: { title: "Skill reference", source: skills },
  notice: { title: "Third-party licenses", source: notice },
};
