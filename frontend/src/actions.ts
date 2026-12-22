// All short operations share one anchored, light-dismiss surface.
function dropdown(message: string, options: Record<string, string>, initial?: string) {
  const anchor = document.activeElement as HTMLElement;
  const rect = anchor.getBoundingClientRect();
  return new Promise<string | null>((resolve) => {
    const panel = document.createElement("form");
    Object.assign(panel, {
      className: "actionDropdown" + ("rename" in options ? " compact" : ""),
      noValidate: true,
      popover: "auto",
    });
    panel.append(
      Object.assign(document.createElement("strong"), { textContent: message }),
    );
    const input = document.createElement("input");
    if (initial !== undefined) {
      Object.assign(input, { value: initial, required: true });
      input.setAttribute("aria-label", message);
      panel.append(input);
    }
    let result: string | null = null;
    panel.onsubmit = (e) => {
      e.preventDefault();
      if (initial !== undefined && !input.value.trim()) {
        input.setAttribute("aria-invalid", "true");
        input.placeholder = "内容不能为空";
        input.value = "";
        input.oninput = () => input.removeAttribute("aria-invalid");
        input.focus();
        return;
      }
      result =
        initial !== undefined
          ? input.value.trim()
          : (e.submitter as HTMLButtonElement)?.value;
      panel.hidePopover();
    };
    for (const [id, textContent] of Object.entries({ ...options, cancel: "取消" })) {
      const button = document.createElement("button");
      button.textContent = textContent;
      button.value = id;
      button.className = id === "delete" ? "danger" : id === "save" ? "primary" : "";
      if (id === "cancel") {
        button.type = "button";
        button.onclick = () => panel.hidePopover();
      }
      panel.append(button);
    }
    panel.addEventListener("beforetoggle", (e) => {
      if ((e as ToggleEvent).newState === "closed") {
        queueMicrotask(() => {
          panel.remove();
          if (anchor.isConnected) anchor.focus({ preventScroll: true });
          resolve(result);
        });
      }
    });
    document.body.append(panel);
    panel.showPopover();
    const x = Math.min(innerWidth - panel.offsetWidth - 10, rect.left);
    const y =
      rect.bottom + panel.offsetHeight + 12 < innerHeight
        ? rect.bottom + 6
        : rect.top - panel.offsetHeight - 6;
    panel.style.left = Math.max(10, x) + "px";
    panel.style.top = Math.max(10, y) + "px";
    if (initial !== undefined) {
      input.focus();
      input.select();
    } else panel.querySelector("button")?.focus({ preventScroll: true });
  });
}
export const askText = (label: string, value = "") =>
  dropdown(label, { save: "保存" }, value);
export const askChoice = (label: string, choices: Record<string, string>) =>
  dropdown(label, choices);
export const askConfirm = (message: string) =>
  dropdown(
    message,
    /删除|移除/.test(message) ? { delete: "确认删除" } : { save: "确认继续" },
  );
