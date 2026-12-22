import React, { Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MessagesSquare, CodeXml, FlaskConical, Settings2 } from "lucide-react";
import { useResource } from "./ui";
import { UI, Logo, Trace } from "./ui";
import Chat from "./Chat";
import "katex/dist/katex.min.css";
import "./base.css";
const pages = {
  Chat: { View: Chat, Icon: MessagesSquare, menu: "项目与会话" },
  Studio: { View: lazy(() => import("./Studio")), Icon: CodeXml, menu: "工作区与文件" },
  Lab: { View: lazy(() => import("./Lab")), Icon: FlaskConical, menu: "测试集与实验" },
  Settings: { View: lazy(() => import("./Settings")), Icon: Settings2, menu: "设置选项" },
};
function App() {
  const [state, refresh] = useResource("state"),
    [page, go] = useState("Chat"),
    [seen, visit] = useState(["Chat"]),
    [note, notify] = useState(""),
    [rid, trace] = useState("");
  const [drawer, toggleDrawer] = useState(false);
  const [sid, select] = useState(localStorage.sid || ""),
    [pid, pick] = useState(localStorage.pid || "home");
  const [source, open] = useState<any>(),
    [example, make] = useState<any>();
  const choose = (v: string) => {
    toggleDrawer(false);
    localStorage.sid = v;
    select(v);
  };
  const project = (v: string) => {
    localStorage.pid = v;
    pick(v);
    choose("");
  };
  function navigate(name: string) {
    visit((old) => (old.includes(name) ? old : [...old, name]));
    toggleDrawer(false);
    go(name);
  }
  function debug(r: any) {
    open({ ...r, nonce: Date.now() });
    navigate("Studio");
    trace("");
  }
  function addCase(id: string, compare = false) {
    make({ id, compare, nonce: Date.now() });
    navigate("Lab");
    trace("");
  }
  useEffect(() => {
    window.onunhandledrejection = (e) => notify(e.reason.message || String(e.reason));
  }, []);
  useEffect(() => {
    if (note) {
      let t = setTimeout(() => notify(""), 6500);
      return () => clearTimeout(t);
    }
  }, [note]);
  const ctx = {
    state,
    refresh,
    navigate,
    page,
    sid,
    choose,
    pid,
    project,
    rid,
    trace,
    debug,
    addCase,
    source,
    example,
    notify,
  };
  return (
    <UI.Provider value={ctx}>
      <div className="shell tw:flex tw:h-dvh tw:flex-col">
        <nav>
          <div className="brand tw:flex tw:items-center tw:gap-2.5 tw:text-xl tw:tracking-tight tw:desktop:w-53 tw:phone:mr-3 tw:desktop:mr-0">
            <Logo small />
            <strong className="tw:max-phone:hidden">HarnessLab</strong>
          </div>
          {Object.entries(pages).map(([name, { Icon }]) => {
            return (
              <React.Fragment key={name}>
                {name === "Settings" && (
                  <>
                    <i />
                    <span className="status tw:flex tw:items-center tw:gap-2 tw:pr-4 tw:text-xs tw:text-muted tw:max-desktop:hidden">
                      <span className="dot tw:size-2 tw:rounded-full tw:bg-emerald-500 tw:ring-3 tw:ring-emerald-50" />
                      {state?.runtime.error ? "引擎不可用" : "本地运行"}
                    </span>
                  </>
                )}
                <button
                  title={name}
                  className={name === page ? "selected" : ""}
                  onClick={() => navigate(name)}
                >
                  <Icon />
                  {name === "Settings" ? (
                    <span className="hide tw:max-phone:hidden">设置</span>
                  ) : (
                    name
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
        {state?.runtime.error && <em>{state.runtime.error}</em>}
        <button
          className="mobile-menu tw:ml-2 tw:text-muted tw:phone:hidden"
          aria-expanded={drawer}
          onClick={() => toggleDrawer(!drawer)}
        >
          {drawer ? "收起菜单" : "打开菜单"} · {pages[page].menu}
        </button>
        <div className={drawer ? "layout expanded" : "layout"}>
          {state ? (
            seen.map((name) => {
              const { View } = pages[name];
              return (
                <div
                  className="page tw:max-phone:flex-col"
                  hidden={name !== page}
                  key={name}
                >
                  <Suspense fallback={<article>正在加载…</article>}>
                    <View />
                  </Suspense>
                </div>
              );
            })
          ) : (
            <article>正在连接本地工作区…</article>
          )}
          {rid && <Trace key={rid} id={rid} />}
        </div>
        {note && (
          <div
            className="toast tw:fixed tw:top-17 tw:left-1/2 tw:z-50 tw:-translate-x-1/2 tw:max-w-9/10 tw:max-h-[60vh] tw:overflow-auto tw:cursor-pointer tw:rounded-xl tw:bg-slate-800 tw:text-white tw:shadow-md tw:px-5 tw:py-3 tw:whitespace-pre-wrap"
            onClick={() => notify("")}
          >
            {note}
          </div>
        )}
      </div>
    </UI.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
