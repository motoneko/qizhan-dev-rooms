import React, { useMemo } from "react";
import DOMPurify from "dompurify";
import { Marked } from "marked";
import markedKatex from "marked-katex-extension";
import hljs from "highlight.js/lib/common";
import { CopyButton } from "./copy-button";
import "katex/dist/katex.min.css";
const md = new Marked();
md.use(markedKatex({ throwOnError: false }));
md.use({
  renderer: {
    html() {
      return "";
    },
    code({ text, lang }) {
      const code =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(text, { language: lang }).value
          : hljs.highlightAuto(text).value;
      return `<pre><code>${code}</code></pre>`;
    },
  },
});
function clean(html: string) {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: [
      "annotation",
      "semantics",
      "math",
      "mi",
      "mo",
      "mn",
      "msup",
      "msub",
      "mrow",
    ],
    FORBID_TAGS: ["form", "input", "button", "iframe", "style"],
  });
}
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const tokens = md.lexer(text),
      parts: (
        | { kind: "html"; html: string }
        | { kind: "code"; code: string; language: string; html: string }
      )[] = [];
    let buffer: typeof tokens = [] as unknown as typeof tokens;
    const flush = () => {
      if (buffer.length) {
        buffer.links = tokens.links;
        parts.push({ kind: "html", html: clean(md.parser(buffer)) });
        buffer = [] as unknown as typeof tokens;
      }
    };
    for (const token of tokens) {
      if (token.type === "code") {
        flush();
        const code = token.text,
          language = (token.lang || "text").split(/\s/)[0];
        parts.push({
          kind: "code",
          code,
          language,
          html: clean(
            hljs.getLanguage(language)
              ? hljs.highlight(code, { language }).value
              : hljs.highlightAuto(code).value,
          ),
        });
      } else buffer.push(token);
    }
    flush();
    return parts;
  }, [text]);
  return (
    <div className="markdown">
      {blocks.map((block, i) =>
        block.kind === "html" ? (
          <div key={i} dangerouslySetInnerHTML={{ __html: block.html }} />
        ) : (
          <section className="code-block" key={i}>
            <div className="code-heading">
              <span>{block.language}</span>
              <CopyButton text={block.code} label="复制代码" />
            </div>
            <pre>
              <code dangerouslySetInnerHTML={{ __html: block.html }} />
            </pre>
          </section>
        ),
      )}
    </div>
  );
}
