import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { token } from "./api";

export default function Shell({ h }: any) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const x = new Terminal({
      fontSize: 13,
      theme: { background: "#16232d" },
      cursorBlink: true,
    });
    const fit = new FitAddon();
    x.loadAddon(fit);
    x.open(el.current);
    fit.fit();
    const ws = new WebSocket(
      "ws://" + location.host + "/api/harnesses/" + h + "/terminal",
    );
    ws.binaryType = "arraybuffer";
    const send = (data) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(data));
    };
    ws.onopen = () => {
      ws.send(token);
      send({ cols: x.cols, rows: x.rows });
      x.focus();
    };
    ws.onmessage = (e) => x.write(new Uint8Array(e.data));
    ws.onclose = () => x.writeln("\r\n已断开");
    x.onData((data) => send({ data }));
    x.onResize(send);
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(el.current);
    return () => {
      observer.disconnect();
      ws.close();
      x.dispose();
    };
  }, [h]);
  return <div ref={el} style={{ height: 210, padding: 6, background: "#16232d" }} />;
}
