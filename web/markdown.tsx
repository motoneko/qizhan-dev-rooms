import { Button } from "animal-island-ui";
import React, { Component, lazy, Suspense, type ReactNode } from "react";
const Renderer = lazy(() =>
  import("./markdown-renderer").then((m) => ({ default: m.Markdown })),
);
class RendererBoundary extends Component<
  { children: ReactNode; text: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div className="markdown">
          <p role="alert">
            排版组件加载失败，正文仍可阅读。
            <Button onClick={() => location.reload()}>重新加载页面</Button>
          </p>
          <div style={{ whiteSpace: "pre-wrap" }}>{this.props.text}</div>
        </div>
      );
    return this.props.children;
  }
}
export function Markdown({ text }: { text: string }) {
  return (
    <RendererBoundary text={text}>
      <Suspense
        fallback={
          <div
            className="markdown"
            aria-busy="true"
            style={{ whiteSpace: "pre-wrap" }}
          >
            {text}
          </div>
        }
      >
        <Renderer text={text} />
      </Suspense>
    </RendererBoundary>
  );
}
