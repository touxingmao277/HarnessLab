import React from "react";
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution";
import "monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution";
import "monaco-editor/esm/vs/editor/contrib/find/browser/findController";
import "monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController";
import Worker from "monaco-editor/esm/vs/editor/editor.worker?worker";
(self as any).MonacoEnvironment = { getWorker: () => new Worker() };
loader.config({ monaco });
const options = {
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 14,
  scrollBeyondLastLine: false,
  padding: { top: 14 },
  tabSize: 4,
};

function Comparison({
  lang,
  original,
  value,
}: {
  lang: string;
  original: string;
  value: string;
}) {
  const container = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const diff = monaco.editor.createDiffEditor(container.current!, {
      ...options,
      readOnly: true,
    });
    const disk = monaco.editor.createModel(original, lang);
    const draft = monaco.editor.createModel(value, lang);
    diff.setModel({ original: disk, modified: draft });
    return () => {
      diff.setModel(null);
      diff.dispose();
      disk.dispose();
      draft.dispose();
    };
  }, [lang, original, value]);
  return <div ref={container} style={{ height: "100%" }} />;
}

export default function Source({ path, value, change, original, line }: any) {
  const lang = path.endsWith(".py")
    ? "python"
    : path.endsWith(".yaml")
      ? "yaml"
      : path.endsWith(".md")
        ? "markdown"
        : "plaintext";
  if (original != null)
    return <Comparison lang={lang} original={original} value={value} />;
  return (
    <Editor
      options={options}
      path={path}
      language={lang}
      value={value}
      onChange={change}
      onMount={(editor) => {
        if (line) {
          editor.revealLineInCenter(line);
          editor.setPosition({ lineNumber: line, column: 1 });
          editor.focus();
        }
      }}
    />
  );
}
