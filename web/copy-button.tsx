import React, { useState } from "react";
import { Button } from "animal-island-ui";
import { CopyIcon } from "naive-icons";
export function CopyButton({
  text,
  label = "复制",
}: {
  text: string;
  label?: string;
}) {
  const [result, setResult] = useState("");
  return (
    <span className="copy-action">
      <Button
        size="small"
        type="text"
        icon={<CopyIcon />}
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setResult("已复制");
          } catch {
            setResult("复制失败，请手动选择文本");
          }
        }}
      >
        {result === "已复制" ? "已复制" : label}
      </Button>
      {result && (
        <span className="sr-only" role="status">
          {result}
        </span>
      )}
    </span>
  );
}
