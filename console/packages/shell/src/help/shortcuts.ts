/** Shortcuts that work everywhere in the console; each app adds its own through its help (AppHelp.shortcuts). */
export const GLOBAL_SHORTCUTS = [
  { keys: ["⌘", "K"], action: "scSearch" },
  { keys: ["?"], action: "scHelp" },
  { keys: ["⌘", "I"], action: "scAssistant" },
  { keys: ["Esc"], action: "scClose" },
  { keys: ["↑", "↓", "Home", "End"], action: "scMenuKeys" },
] as const;

/** Whether a key event comes from typing in a field, where "?" is a character and not the help shortcut. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.getAttribute("role") === "textbox";
}
