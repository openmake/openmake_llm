"use client";

/** 대화 — 지금 상태의 카드와, 차례마다 시킨 일과 한 일. 새 차례가 위에 온다 */
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { State } from "./link";
import type { Block, Kept, Part, Run } from "./talk";

const TURNS_MORE = 5;

/** 질문 하나와 그 뒤의 조각들 */
interface Turn {
  readonly id: number;
  readonly question: Extract<Block, { kind: "question" }> | null;
  readonly rest: Exclude<Block, { kind: "question" }>[];
}

/** 새것부터 */
function turnsOf(blocks: readonly Block[]): Turn[] {
  const turns: Turn[] = [];
  for (const b of blocks) {
    if (b.kind === "question") turns.push({ id: b.id, question: b, rest: [] });
    else if (turns.length === 0) turns.push({ id: b.id, question: null, rest: [b] });
    else turns[turns.length - 1].rest.push(b);
  }
  return turns.reverse();
}

export function NowCard({ state, onStop }: { state: Extract<State, { at: "open" }>; onStop: () => void }) {
  const t = useTranslations("remote");
  const { talk, card, now } = state;
  const isDesk = !card && ((now?.deskOnly.length ?? 0) + (now?.untold ?? 0) + state.unreadable > 0);
  const kind = ((): "working" | "waiting" | "done" | "failed" | "stopping" | "none" | "reading" => {
    if (card || isDesk) return "waiting";
    if (!talk) return state.isRead ? "none" : "reading";
    switch (talk.state) {
      case "none": return "none";
      case "asking": return "waiting";
      case "stopping": return "stopping";
      case "idle": return turnsOf(talk.blocks)[0]?.rest.some((b) => b.kind === "error") ? "failed" : "done";
      default: return state.isStopping ? "stopping" : "working";
    }
  })();
  return (
    <section className="now">
      <div className="cap">{t("nowCap")}</div>
      <h2 role="status">{t(`now.${kind}`)}</h2>
      {kind !== "reading" && (
        <p>{t(kind === "waiting" && !card ? "nowP.waitingPc" : `nowP.${kind}`, { files: talk?.changedFiles ?? 0 })}</p>
      )}
      {talk?.canStop && (
        <div className="next">
          <button type="button" className="btn danger disabled:bg-(--panel3)! disabled:text-(--tx3)!" disabled={state.isStopping} onClick={onStop}>{t("stop")}</button>
        </div>
      )}
    </section>
  );
}

export function Turns({ talk: { blocks, cut } }: { talk: Kept }) {
  const t = useTranslations("remote");
  const [shown, setShown] = useState(1);
  const turns = turnsOf(blocks);
  return (
    <>
      {turns.slice(0, shown).map((turn) => <TurnView key={turn.id} turn={turn} />)}
      {turns.length > shown && (
        <button type="button" className="btn older" onClick={() => setShown(shown + TURNS_MORE)}>{t("older")}</button>
      )}
      {turns.length <= shown && cut !== null && <p className="hint">{t("cut")}</p>}
    </>
  );
}

function TurnView({ turn: { question, rest } }: { turn: Turn }) {
  const t = useTranslations("remote");
  return (
    <section className="turn">
      {question && (
        <>
          <h3 className="cap2">{t("asked")}</h3>
          <p className="asked">{question.text}</p>
          {question.skill && <p className="hint">{t("skillOf", { name: question.skill })}</p>}
        </>
      )}
      {rest.length > 0 && <h3 className="cap2">{t("did")}</h3>}
      {rest.map((b) => <BlockView key={b.id} block={b} />)}
    </section>
  );
}

function BlockView({ block: b }: { block: Turn["rest"][number] }) {
  const t = useTranslations("remote");
  switch (b.kind) {
    case "answer":
      if (b.held) return <p className="held">{t(`held.${b.held}`)}</p>;
      if (b.open) return <p className="held">{t("writing")}</p>;
      return <div className="answer">{b.parts.map((p, i) => <PartView key={i} part={p} />)}</div>;
    case "tool":
      return <ToolRow tool={b} />;
    case "changed":
      return (
        <div className="files">
          <h3 className="cap2">{t("files")}</h3>
          {b.files.map((f) => (
            <div key={f.path} className="file">
              <span className="nm">{f.path}</span>
              {f.new && <span className="st">{t("fileNew")}</span>}
              {f.deleted && <span className="st">{t("fileGone")}</span>}
              <Counts of={f} />
            </div>
          ))}
          {b.commands && <p className="hint">{t("byCommand")}</p>}
        </div>
      );
    case "undone":
      return (
        <div className="files">
          <p>{b.redo ? t("redone") : t("undone")}</p>
          {b.text && <p>{b.text}</p>}
          {b.files.map((f) => (
            <div key={f.path} className="file">
              <span className="nm">{f.path}</span>
              <span className="st">{t(`undoneState.${f.state}`)}</span>
              {f.why && <p className="hint">{f.why}</p>}
              {f.kept?.map((k) => <p key={k} className="hint mono">{k}</p>)}
            </div>
          ))}
        </div>
      );
    case "note":
    case "error":
      return (
        <div className={b.kind}>
          <p>{b.text}</p>
          {b.given?.map((g, i) => (
            <div key={i}>
              {g.from && <span className="hint">{g.from}</span>}
              <pre>{g.text}</pre>
            </div>
          ))}
        </div>
      );
    case "long":
      return <p className="held">{t("long")}</p>;
  }
}

const Counts = ({ of }: { of: { added: number; removed: number } }) => (
  <>
    <span className="add">+{of.added}</span>
    <span className="del">−{of.removed}</span>
  </>
);

function ToolRow({ tool }: { tool: Extract<Block, { kind: "tool" }> }) {
  const t = useTranslations("remote");
  const [isOpen, setOpen] = useState(false);
  const isBad = tool.state === "failed" || tool.state === "denied";
  const isDone = tool.state === "done";
  return (
    <div className={`row depth${Math.min(tool.depth, 3)}`}>
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <span className="k">{t(`op.${tool.op}`)}</span>
        <span className="t">{tool.shown || tool.name}</span>
        <span className={isBad ? "st bad" : "st"}>{isDone ? "" : t(`tool.${tool.state}`)} {isOpen ? "▾" : "▸"}</span>
      </button>
      {isOpen && (
        <div className="detail">
          <p>
            {[
              t(`tool.${tool.state}`),
              tool.mcp && `${tool.mcp.server} · ${tool.mcp.tool}`,
              tool.count && t(`count.${tool.count.of}`, { n: tool.count.n }),
              tool.ms !== undefined && t("took", { s: (tool.ms / 1000).toFixed(1) }),
              tool.code !== undefined && t("exit", { code: tool.code }),
            ].filter(Boolean).join(" · ")}
          </p>
          {tool.change && <p><span className="mono">{tool.change.path}</span> <Counts of={tool.change} /></p>}
          {tool.result && <pre>{tool.result}</pre>}
        </div>
      )}
    </div>
  );
}

const Runs = ({ runs }: { runs: readonly Run[] }) =>
  runs.map((r, i) => (r.code ? <code key={i}>{r.s}</code> : r.bold ? <b key={i}>{r.s}</b> : <span key={i}>{r.s}</span>));

function PartView({ part: p }: { part: Part }) {
  switch (p.t) {
    case "p": return <p><Runs runs={p.runs} /></p>;
    case "h": return <p className="h"><Runs runs={p.runs} /></p>;
    case "quote": return <blockquote><Runs runs={p.runs} /></blockquote>;
    case "li": return <p className={`li depth${Math.min(p.depth, 3)}`}><span>{p.mark} </span><Runs runs={p.runs} /></p>;
    case "code": return <pre>{p.text}</pre>;
    case "rule": return <hr />;
    case "table": return (
      <div className="wide">
        <table>
          <thead><tr>{p.head.map((c, i) => <th key={i} className={p.align[i]}><Runs runs={c} /></th>)}</tr></thead>
          <tbody>
            {p.rows.map((r, i) => (
              <tr key={i}>
                {r.cells.map((c, j) => <td key={j} className={p.align[j]} colSpan={r.whole ? p.head.length : undefined}><Runs runs={c} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
}
