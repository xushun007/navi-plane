import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { classHighlighter, highlightTree, tagHighlighter, tags } from "@lezer/highlight";
import "./syntax.css";

const markup = tagHighlighter([{ tag: tags.tagName, class: "tok-tag" }]);
const styles = [classHighlighter, markup];

export function languageFor(name: string, fence = false) {
  const base = name.split("/").at(-1) ?? "";
  const normalized = base.toLowerCase().replace(/\.(jsonl|jsonc|ndjson)$/, ".json");
  if (fence) {
    const match = LanguageDescription.matchLanguageName(languages, normalized, false);
    if (match) return match;
  }
  return (
    LanguageDescription.matchFilename(languages, fence ? `file.${normalized}` : base) ??
    LanguageDescription.matchFilename(languages, normalized)
  );
}

// Append the parser without replacing editor state, selections or undo history.
export function attachLanguage(view: EditorView, path: string) {
  let live = true;
  languageFor(path)
    ?.load()
    .then((support) => {
      if (live)
        view.dispatch({
          effects: StateEffect.appendConfig.of([
            support,
            ...styles.map((style) => syntaxHighlighting(style)),
          ]),
        });
    })
    .catch(() => {
      /* Keep the plain editor usable if a language chunk fails. */
    });
  return () => {
    live = false;
  };
}

export async function tokens(source: string, name: string, fence: boolean) {
  const language = languageFor(name, fence);
  if (!language) return;
  const support = await language.load();
  const ranges: { from: number; to: number; style: string }[] = [];
  highlightTree(support.language.parser.parse(source), styles, (from, to, style) => {
    ranges.push({ from, to, style });
  });
  return ranges;
}
