import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { saysResult } from "../../state/answerStrip";
import { TRUST_LABELS, type TrustLine } from "../../state/trust";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { settingsView } from "../../state/workspaceState";
import { resultTierChip } from "../../resultProvenance";
import { displayUnitText, unbrokenText } from "../../unitDisplay";
import { TRUST_ICONS } from "../ui/trustIcons";
import { AnswerGauge } from "./AnswerGauge";
import { ActionButton, AnswerProgress, MissingButton, SIGN_ICONS, useOpenPlace } from "./AnswerStrip";
import { LoadSlider } from "./LoadSlider";
import "../../styles/answer.css";
import "../../styles/bench.css";

/** What the setup needs over the open answer, with the gap between them. */
const ROOM_FOR_SETUP = 354;

/** The answer under the part: the figure that decides it, what it says, the load to try, and the main button. A press on it shows the figures. */
export function AnswerCard() {
  const workspace = useWorkspace();
  const { select, selection, showForm, hideSettings, openSheet } = workspace;
  const strip = useWorkspaceState(select.strip);
  const buttons = useWorkspaceState(select.answerActions);
  const hasResult = useWorkspaceState((state) => Boolean(select.resultData(state)));
  const hasOpenPlace = useOpenPlace();
  // What came with a file or is no solved result is never taken for an answer of this app. The figures that follow a load are its own.
  const provenance = useWorkspaceState((state) => select.resultData(state)?.summary.provenance);
  const trust = useWorkspaceState(select.trust);
  const settings = useWorkspaceState(settingsView);
  const table = useWorkspaceState((state) => state.sheet.tab);
  const [isOpened, setIsOpened] = useState(false);
  const textId = useId();
  const card = useRef<HTMLElement>(null);
  const wasOpened = useRef(false);
  // It makes room for the settings, a form or a table that is asked for.
  useEffect(() => { if (settings) setIsOpened(false); }, [settings]);
  useEffect(() => { if (table) setIsOpened(false); }, [table]);
  // And they for it, where too little of them would be left. It grows when a solve ends, and then it leaves a form alone that somebody is in.
  useLayoutEffect(() => {
    const cards = card.current?.closest(".cards");
    const hasGrown = wasOpened.current;
    wasOpened.current = isOpened;
    if (!isOpened || !cards || cards.clientHeight - card.current!.offsetHeight >= ROOM_FOR_SETUP) return;
    if (hasGrown && document.activeElement?.closest(".settings-card")) setIsOpened(false);
    else hideSettings();
  }, [isOpened, strip, trust, hideSettings]);
  if (!strip) return null;
  const { sign, word, sentence, reason, brief, figures, progress, actions, gaps } = strip;
  const isQuestion = sign === "question";
  // What is asked, and what went wrong, stands nowhere else.
  const isWhole = isQuestion || sign === "problem";
  const isOpen = isWhole || isOpened;
  const tier = hasResult && saysResult(strip) && !figures ? resultTierChip(provenance) : null;
  const origin = tier && tier.tone !== "computed" ? <small className={`result-source ${tier.tone}`} title={tier.description}>{tier.label}</small> : null;
  const Icon = sign && SIGN_ICONS[sign];
  const shown = isQuestion ? buttons : buttons.slice(0, isOpen ? 2 : 1);
  const main = isQuestion ? actions[0] : buttons[0]?.action;
  const short = brief ?? [sentence, progress?.text].filter(Boolean).join(" ");
  const title = word ? <strong>{Icon ? <Icon size={16} aria-hidden="true" /> : null}{word}{!isOpen && short ? (brief ? "," : ".") : null}</strong> : null;
  return (
    <section ref={card} className={`answer-strip answer-card${isOpen ? " open" : ""}`} data-sign={sign} aria-label="Answer" data-over-part>
      {isWhole ? null : <AnswerGauge />}
      {isWhole ? null : (
        <button className="answer-toggle" type="button" aria-expanded={isOpen} aria-controls={isOpen ? textId : undefined} title={isOpen ? "Show less" : "Show the figures behind it"} onClick={() => setIsOpened(!isOpened)}>
          <span>{title}{isOpen ? (word ? null : "Answer") : <> <span>{displayUnitText(short)}</span></>}</span>
          {origin}
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
      <div className="answer-text" id={textId}>
        <div className={isOpen ? "answer-line" : "visually-hidden"}>
          {/* Only what is new to hear: the numbers of a running solve change with every step. */}
          <p className="answer-sentence" role="status" aria-atomic="true">
            {word ? <strong className={isWhole ? undefined : "visually-hidden"}>{isWhole && Icon ? <Icon size={16} aria-hidden="true" /> : null}{word}.</strong> : null}
            {word && sentence ? " " : null}
            {sentence ? <span>{displayUnitText(sentence)}</span> : null}
          </p>
          {gaps ? <MissingButton className="answer-gaps" gaps={gaps} /> : null}
        </div>
        {!isOpen ? null : figures ? (
          <dl className="answer-figures">
            {figures.map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{displayUnitText(value)}</dd></div>)}
          </dl>
        ) : (
          <>
            {progress ? <p className="answer-reason">{progress.text}</p> : null}
            {reason ? <p className="answer-reason">{displayUnitText(reason)}</p> : null}
          </>
        )}
        {isOpen && !isQuestion && (hasResult || (hasOpenPlace && saysResult(strip))) ? (
          <div className="answer-links">
            {hasOpenPlace && saysResult(strip) ? <button className="text-button" type="button" onClick={() => openSheet("mesh_check")}>See how far it reaches</button> : null}
            {hasResult ? <button className="text-button" type="button" onClick={() => {
              selection.goToStep("results");
              showForm();
              requestAnimationFrame(() => document.querySelector<HTMLElement>(".side-panel h2")?.focus());
            }}>All results</button> : null}
          </div>
        ) : null}
      </div>
      {isOpen && !figures && trust && saysResult(strip) ? <AnswerTrust lines={trust.lines} /> : null}
      {isWhole ? null : <LoadSlider />}
      {shown.length ? (
        <div className="answer-actions">
          {/* In the one line the main one keeps its place at the end. */}
          {(isOpen ? shown : [...shown].reverse()).map((button) => <ActionButton key={button.label} button={button} words={!isOpen && button.action.id === "check_answer" ? "Check" : undefined} isMain={button.action === main} />)}
        </div>
      ) : null}
      <AnswerProgress word={word} progress={progress} />
    </section>
  );
}

/** The mesh, the balance and yield, in this order, whichever analysis it is. */
const SHOWN_CHECKS = [["convergence", "meshes"], ["equilibrium"], ["yield", "yields"]];

/** Why the answer can be relied on, in a few lines, and how much is left to look at. All of it is in the results. */
function AnswerTrust({ lines }: { lines: readonly TrustLine[] }) {
  const shown = SHOWN_CHECKS.flatMap((ids) => lines.find(({ id }) => ids.includes(id)) ?? []);
  const left = lines.filter((line) => (line.status === "check" || line.status === "concern") && !shown.includes(line)).length;
  return (
    <ul className="answer-trust" aria-label="Can it be trusted?">
      {shown.map(({ id, label, value, status }) => {
        const Icon = TRUST_ICONS[status];
        return <li key={id} data-status={status}><Icon size={14} role="img" aria-label={TRUST_LABELS[status]} /><span>{label}</span><strong>{unbrokenText(value)}</strong></li>;
      })}
      {left ? <li data-status="check"><TRUST_ICONS.check size={14} role="img" aria-label={TRUST_LABELS.check} /><span>Left to look at</span><strong>{left}</strong></li> : null}
    </ul>
  );
}
