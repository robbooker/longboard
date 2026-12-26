"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { GOAL_GRID_ACTIONS, GOAL_GRID_AREAS, goalGridFilled, type GoalGrid, type GoalGridCell } from "@/lib/goalGrid/model";
import type { GoalGridTipKind } from "@/lib/goalGrid/tips";
import { GOAL_GRID_TIPS_MESSAGES, GOAL_GRID_TIPS_NOTICE, GOAL_GRID_TIPS_OFF } from "@/lib/goalGrid/tipsText";
import { GOAL_GRID_QUESTION_MAX } from "@/lib/goalGrid/tipsConfig";
import { goalGridAreaLabel } from "./GoalGridBoard";
import styles from "./goalGrid.module.css";

type Ask = { kind: GoalGridTipKind; area: number | null; question: string | null };
/** "new": not used yet. "added": it is in the grid. "choose": no cell was empty, so the member is asked which to replace. */
type Tip = { text: string; state: "new" | "added" | "choose"; where: string | null };
type Result = { ask: Ask; areaName: string | null; tips: Tip[]; note: string | null };

export type GoalGridAddResult = { added: true; where: string } | { added: false };

type Props = {
  grid: GoalGrid;
  tipsOn: boolean;
  /** The area the member last worked in: "Suggest actions for this area" is about it. */
  area: number | null;
  onArea: (area: number | null) => void;
  /** The grid as it is this instant, for the request. */
  current: () => GoalGrid;
  /** Fills the next empty cell. Not added when none is empty: nothing is ever written over here. */
  onAdd: (kind: "areas" | "actions", area: number | null, text: string) => GoalGridAddResult;
  /** The member picked a filled cell to replace. */
  onReplace: (cell: GoalGridCell, text: string) => string;
};

const LOADING: Record<GoalGridTipKind, string> = { areas: "Thinking of areas for your goal", actions: "Thinking of actions", review: "Reading your grid", ask: "Thinking about your question" };

/** A tips answer from the route, or null when it is not one. */
function readAnswer(body: unknown): { suggestions: string[]; note: string | null } | null {
  const data = body as { suggestions?: unknown; note?: unknown } | null;
  if (!data || !Array.isArray(data.suggestions)) return null;
  const suggestions = data.suggestions.map((item) => (item as { text?: unknown } | null)?.text).filter((text): text is string => typeof text === "string" && !!text.trim());
  const note = typeof data.note === "string" && data.note.trim() ? data.note : null;
  return suggestions.length || note ? { suggestions, note } : null;
}

/** The Tips pane: four ways to ask, and the suggestions that come back. */
export default function GoalGridTips({ grid, tipsOn, area, onArea, current, onAdd, onReplace }: Props) {
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [asked, setAsked] = useState<Ask | null>(null);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [question, setQuestion] = useState("");
  const [replace, setReplace] = useState(0);
  const request = useRef<AbortController | null>(null);
  const answerBox = useRef<HTMLDivElement | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  // On a phone the answer arrives below the buttons: bring it into view.
  useEffect(() => {
    if (status !== "idle" || result) answerBox.current?.scrollIntoView({ block: "nearest" });
  }, [status, result]);

  const hasGoal = goalGridFilled(grid.goal);
  const named = grid.areas.map((item, index) => ({ index, name: item.name.trim() })).filter((item) => item.name);
  const areaNamed = area !== null && goalGridFilled(grid.areas[area].name);
  const canReview = hasGoal || named.length > 0;
  const loading = status === "loading";

  const ask = async (next: Ask) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setAsked(next);
    setStatus("loading");
    setResult(null);
    const snapshot = current();
    let failure: string = GOAL_GRID_TIPS_MESSAGES.tips_failed;
    try {
      const response = await fetch("/api/chat/goal-grid/tips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: next.kind, grid: snapshot, ...(next.area === null ? {} : { area: next.area }), ...(next.question === null ? {} : { question: next.question }) }),
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      const answer = response.ok ? readAnswer(body) : null;
      if (answer) {
        setResult({ ask: next, areaName: next.area === null ? null : goalGridAreaLabel(snapshot, next.area), tips: answer.suggestions.map((text) => ({ text, state: "new", where: null })), note: answer.note });
        setStatus("idle");
        if (next.kind === "ask") setQuestion("");
        return;
      }
      const said = (body as { message?: unknown } | null)?.message;
      if (!response.ok && typeof said === "string" && said) failure = said;
    } catch {
      if (controller.signal.aborted) return;
    } finally {
      request.current = null;
    }
    setMessage(failure);
    setStatus("error");
  };

  const setTip = (index: number, change: Partial<Tip>) => setResult((now) => (now ? { ...now, tips: now.tips.map((tip, at) => (at === index ? { ...tip, ...change } : at !== index && change.state === "choose" && tip.state === "choose" ? { ...tip, state: "new" } : tip)) } : now));
  const add = (index: number) => {
    if (!result || (result.ask.kind !== "areas" && result.ask.kind !== "actions")) return;
    const outcome = onAdd(result.ask.kind, result.ask.area, result.tips[index].text);
    if (outcome.added) return setTip(index, { state: "added", where: outcome.where });
    setReplace(0);
    setTip(index, { state: "choose" });
  };
  const replaceWith = (index: number) => {
    if (!result) return;
    const cell: GoalGridCell = result.ask.kind === "areas" ? { kind: "area", area: replace } : { kind: "action", area: result.ask.area ?? 0, action: replace };
    setTip(index, { state: "added", where: onReplace(cell, result.tips[index].text) });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (text && !loading) void ask({ kind: "ask", area: null, question: text });
  };

  if (!tipsOn) {
    return (
      <div className={styles.tips} data-goal-tips="off">
        <h2 className={styles.tipsTitle}>Tips</h2>
        <p className={styles.tipsOff}>{GOAL_GRID_TIPS_OFF}</p>
        <p className={styles.tipsHint}>Your grid works as usual and saves as you type.</p>
      </div>
    );
  }

  const addable = result && (result.ask.kind === "areas" || result.ask.kind === "actions");
  const heading = !result ? "" : result.ask.kind === "areas" ? "Areas for your goal" : result.ask.kind === "actions" ? `Actions for ${result.areaName}` : result.ask.kind === "review" ? "A look at your whole grid" : "About your question";
  const choices = !result ? [] : result.ask.kind === "areas" ? Array.from({ length: GOAL_GRID_AREAS }, (_, at) => grid.areas[at].name.trim() || `Area ${at + 1}`) : Array.from({ length: GOAL_GRID_ACTIONS }, (_, at) => grid.areas[result.ask.area ?? 0].actions[at].t.trim() || `Action ${at + 1}`);

  return (
    <div className={styles.tips} data-goal-tips="on">
      <h2 className={styles.tipsTitle}>Tips</h2>
      <p className={styles.tipsNotice} data-goal-tips-notice>
        {GOAL_GRID_TIPS_NOTICE}
      </p>

      <div className={styles.tipsAsk}>
        <button type="button" className={styles.button} disabled={!hasGoal || loading} data-goal-tip="areas" onClick={() => void ask({ kind: "areas", area: null, question: null })}>
          Suggest areas for my goal
        </button>
        {!hasGoal && <p className={styles.tipsHint}>Write your main goal in the centre first.</p>}

        <div className={styles.tipsArea}>
          <label htmlFor="goal-grid-area">Area</label>
          <select id="goal-grid-area" value={areaNamed ? String(area) : ""} disabled={!named.length || loading} onChange={(event) => onArea(event.target.value === "" ? null : Number(event.target.value))}>
            <option value="">{named.length ? "Pick an area" : "No areas named yet"}</option>
            {named.map((item) => (
              <option key={item.index} value={item.index}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <button type="button" className={styles.button} disabled={!areaNamed || loading} data-goal-tip="actions" onClick={() => void ask({ kind: "actions", area, question: null })}>
          Suggest actions for this area
        </button>

        <button type="button" className={styles.button} disabled={!canReview || loading} data-goal-tip="review" onClick={() => void ask({ kind: "review", area: null, question: null })}>
          Review my whole grid
        </button>

        <form className={styles.tipsQuestion} onSubmit={submit}>
          <label htmlFor="goal-grid-question">Ask about my grid</label>
          <textarea id="goal-grid-question" rows={2} maxLength={GOAL_GRID_QUESTION_MAX} placeholder={hasGoal ? "For example: which area should I start with?" : "For example: how does this work?"} value={question} onChange={(event) => setQuestion(event.target.value)} />
          <button type="submit" className={styles.button} disabled={!question.trim() || loading} data-goal-tip="ask">
            Ask
          </button>
          {!hasGoal && (
            <p className={styles.tipsHint} data-goal-ask-hint>
              New here? Ask &quot;How does this work?&quot; or &quot;Where do I start?&quot;
            </p>
          )}
        </form>
      </div>

      <div ref={answerBox} className={styles.tipsResult} aria-live="polite" data-goal-tips-state={loading ? "loading" : status === "error" ? "error" : result ? "ready" : "idle"}>
        {loading && asked && (
          <p className={styles.tipsLoading} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            {LOADING[asked.kind]}...
          </p>
        )}
        {status === "error" && (
          <div className={styles.tipsError} role="alert">
            <p>{message}</p>
            {asked && (
              <button type="button" className={styles.button} data-goal-tip="retry" onClick={() => void ask(asked)}>
                Try again
              </button>
            )}
          </div>
        )}
        {!loading && status !== "error" && result && (
          <>
            {/* A note on its own (the model had nothing to suggest) reads as the answer: no heading over it. */}
            {result.tips.length > 0 && <h3 className={styles.tipsHeading}>{heading}</h3>}
            {result.note && (
              <p className={result.tips.length > 0 ? styles.tipsNote : styles.tipsNoteAlone} data-goal-tips-note>
                {result.note}
              </p>
            )}
            <ul className={styles.tipsList} hidden={result.tips.length === 0}>
              {result.tips.map((tip, index) => (
                <li key={index} data-goal-suggestion={tip.state}>
                  <span className={styles.tipText}>{tip.text}</span>
                  {addable && tip.state === "new" && (
                    <button type="button" className={styles.buttonSmall} data-goal-add onClick={() => add(index)}>
                      Add to grid
                    </button>
                  )}
                  {addable && tip.state === "added" && <span className={styles.tipAdded}>{tip.where}</span>}
                  {addable && tip.state === "choose" && (
                    <div className={styles.tipReplace} data-goal-replace>
                      <label htmlFor={`goal-grid-replace-${index}`}>{result.ask.kind === "areas" ? "All eight areas are filled. Replace one?" : `All eight actions for ${result.areaName} are filled. Replace one?`}</label>
                      <select id={`goal-grid-replace-${index}`} value={replace} onChange={(event) => setReplace(Number(event.target.value))}>
                        {choices.map((choice, at) => (
                          <option key={at} value={at}>
                            {choice}
                          </option>
                        ))}
                      </select>
                      <div className={styles.tipReplaceButtons}>
                        <button type="button" className={styles.buttonSmall} data-goal-replace-yes onClick={() => replaceWith(index)}>
                          Replace it
                        </button>
                        <button type="button" className={styles.buttonSmall} data-goal-replace-no onClick={() => setTip(index, { state: "new" })}>
                          Keep my grid
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
