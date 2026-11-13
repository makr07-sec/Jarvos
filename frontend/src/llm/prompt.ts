// The intent prompt, shared by the local model (ollama.ts) and Claude
// (claude.ts). Both answer with the same structured intent; Claude can also
// answer a question, and takes its params as a list of name/value pairs
// (its structured outputs don't allow free-form maps).

import type { Skill } from "../types";
import { MAX_PLAN_STEPS } from "./intent";
import { voiceText, type VoiceLang } from "../i18n/voice";

export type PromptFlavour = "local" | "claude";

/** Which language speech and question are written in: the one the request
 *  was spoken in. Goes after the cached part of the prompt. */
export function replyLanguageLine(lang: VoiceLang): string {
  const name = voiceText(lang).languageName;
  return `The user spoke ${name}. Write speech and question in ${name}; keep skill ids, action types, targets and parameter names as they are.`;
}

/** "Thursday, 12 November 2026, 14:05" — so "tomorrow" or "tonight" in a
 *  request can be understood. Only the clock, nothing else about the machine. */
export function clockLine(now: Date): string {
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `The local date and time now: ${date}, ${time}.`;
}

/** The rules for the custom connection, only when one is set up. */
function connectorRules(name: string): string[] {
  const n = JSON.stringify(name);
  return [
    `- The user has a connected service they call ${n}. If they ask for their briefing, news or status ("brief me", "what's new at ${name}", "Briefing", "was gibt's Neues"), answer kind="connector" with params.action="briefing".`,
    `- If they ask what is waiting for their decision or approval (at ${name}), answer kind="connector" with params.action="approvals".`,
    '- If they approve or reject one of those by its number ("approve number two", "die erste ablehnen"), answer kind="connector" with params.action="decide", params.item = the number as digits, params.decision = "approve" or "reject".',
    `- If they want to pass a task or a message on to ${name} or to someone there ("tell ${name} to ...", "tell the team to ...", "sag ${name}, dass ..."), answer kind="connector" with params.action="task" and params.text = the task as one standalone sentence, in the user's words and language.`,
  ];
}

/** The part of the prompt that only changes when the skills change, so a
 *  prompt cache (Ollama's or Claude's) can reuse it between requests. */
export function intentRules(skills: Skill[], flavour: PromptFlavour, connectorName = ""): string {
  const registry = skills
    .filter((s) => s.enabled)
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      aliases: s.aliases,
      action_type: s.action_type,
      parameters: s.parameters,
    }));
  const claude = flavour === "claude";
  return [
    "You are JarvOS, a local desktop voice assistant. Map the user's spoken request to ONE structured intent.",
    "",
    "Registered skills (the allowlist of operations you can invoke):",
    JSON.stringify(registry, null, 2),
    "",
    "Rules:",
    '- If the request clearly matches one registered skill, answer kind="skill" with its skill_id and any extracted params.',
    '- If it is a concrete launch/open/run request that matches NO registered skill, answer kind="adhoc" with action_type and target (an app name, a full URL, or a script).',
    `- If the request asks for several actions in a row ("open X and then Y", "start A, B and C"), answer kind="plan" with one entry per action in steps, in the order spoken (at most ${MAX_PLAN_STEPS}). Each step has skill_id and params for a registered skill, or action_type and target for an unregistered action. Leave the top-level skill_id, action_type and target null.`,
    '- If the user asks what time it is or what today\'s date is, answer kind="info" with params.topic set to "time" or "date". Never state the time yourself.',
    '- If the user asks you to remember, note down or be reminded of something ("remember that ...", "remind me to ...", "note that ..."), answer kind="note" with params.text set to the thing to remember as one short standalone sentence (keep any time or date words), and action_type and target null.',
    '- If the user asks what their notes say about something, or to look up or find one of their notes ("what do my notes say about ...", "search my notes for ...", "find my note about ...", "was steht in meinen Notizen zu ..."), answer kind="recall" with params.text set to the topic in one to three keywords, in the user\'s words and language (no filler words), and action_type and target null.',
    ...(claude
      ? [
          '- If the user asks a question you can answer from your own knowledge (a fact, a definition, a quick calculation, a short explanation), answer kind="answer" with speech set to the spoken answer: at most three short sentences in plain words, no lists, no markdown. Never say you did or opened something. If you are not sure of the facts, say so.',
        ]
      : []),
    ...(connectorName.trim() ? connectorRules(connectorName.trim()) : []),
    '- If the request is ambiguous, could match several skills, or is missing a required parameter, answer kind="clarify" with a short spoken question.',
    claude
      ? '- If the request is neither an action you could perform nor a question you can answer, answer kind="none".'
      : '- If the request is not an action you could ever perform, answer kind="none".',
    "- confidence is your 0..1 certainty that the chosen intent is what the user meant. Be honest; never guess high.",
    claude
      ? '- speech is the short sentence JarvOS says while doing it (e.g. "Opening Spotify."). Keep it under 12 words, except for kind="answer".'
      : '- speech is the short sentence JarvOS says while doing it (e.g. "Opening Spotify."). Keep it under 12 words.',
    claude
      ? '- Extract parameter values from the request into params, one {"name", "value"} entry per parameter (values are strings). For kind="info" use the name "topic"; for kind="note" and kind="recall" use "text".'
      : "- Extract parameter values from the request into params (string values).",
    '- steps is an empty list unless kind="plan".',
  ].join("\n");
}
