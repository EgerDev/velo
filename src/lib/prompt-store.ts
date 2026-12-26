import { onWorkspaceData, workspaceKey } from "./workspace-owner.ts";
import { create } from "zustand";
import { browserStorage } from "./browser-storage.ts";

export type CustomPromptTemplate = {
  id: string;
  name: string;
  description: string;
  /** Prompt body; supports `{title}`, `{author}`, `{url}`, and `{transcript}` placeholders. */
  body: string;
};

const MAX_PROMPTS = 40;

export function renderCustomPrompt(
  template: CustomPromptTemplate,
  vars: { title: string; author: string; url: string; transcript: string },
): string {
  const hasTranscriptToken = /\{transcript\}/i.test(template.body);
  const rendered = template.body
    .replace(/\{title\}/gi, vars.title)
    .replace(/\{author\}/gi, vars.author)
    .replace(/\{url\}/gi, vars.url)
    .replace(/\{transcript\}/gi, vars.transcript);
  return hasTranscriptToken ? rendered : `${rendered}\n\nTitle: ${vars.title}\nChannel: ${vars.author}\n\nTranscript:\n${vars.transcript}`;
}

export function sanitizeCustomPrompts(raw: unknown): CustomPromptTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomPromptTemplate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "string" || typeof obj.name !== "string" || typeof obj.body !== "string") continue;
    const name = obj.name.trim().slice(0, 60);
    const body = obj.body.trim().slice(0, 4000);
    if (!name || !body) continue;
    out.push({
      id: obj.id,
      name,
      description: typeof obj.description === "string" ? obj.description.trim().slice(0, 120) : "Custom external prompt",
      body,
    });
    if (out.length >= MAX_PROMPTS) break;
  }
  return out;
}

export function readCustomPrompts(storage = browserStorage()): CustomPromptTemplate[] {
  try {
    const raw = storage.getItem(workspaceKey("prompts"));
    return raw ? sanitizeCustomPrompts(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function writeCustomPrompts(items: CustomPromptTemplate[], storage = browserStorage()): boolean {
  try {
    storage.setItem(workspaceKey("prompts"), JSON.stringify(items.slice(0, MAX_PROMPTS)));
    return true;
  } catch {
    return false;
  }
}

type PromptStoreState = {
  prompts: CustomPromptTemplate[];
  add: (entry: Omit<CustomPromptTemplate, "id">) => CustomPromptTemplate;
  remove: (id: string) => void;
  replaceAll: (items: CustomPromptTemplate[]) => void;
};

export const useCustomPromptsStore = create<PromptStoreState>((set) => ({
  prompts: readCustomPrompts(),
  add: (entry) => {
    const item: CustomPromptTemplate = {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: entry.name.trim().slice(0, 60),
      description: entry.description.trim().slice(0, 120) || "Custom prompt template",
      body: entry.body.trim().slice(0, 4000),
    };
    set(() => {
      const next = [item, ...readCustomPrompts()].slice(0, MAX_PROMPTS);
      writeCustomPrompts(next);
      return { prompts: next };
    });
    return item;
  },
  remove: (id) =>
    set(() => {
      const next = readCustomPrompts().filter((p) => p.id !== id);
      writeCustomPrompts(next);
      return { prompts: next };
    }),
  replaceAll: (items) =>
    set(() => {
      const next = sanitizeCustomPrompts(items);
      writeCustomPrompts(next);
      return { prompts: next };
    }),
}));

onWorkspaceData("prompts", () => useCustomPromptsStore.setState({ prompts: readCustomPrompts() }));
