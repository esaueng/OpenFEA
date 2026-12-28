import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { saysResult } from "../../state/answerStrip";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { displayUnitText } from "../../unitDisplay";
import { ActionButton, AnswerProgress, MissingButton, SIGN_ICONS, useOpenPlace } from "./AnswerStrip";
import "../../styles/answer.css";

/** The answer in one line over a corner of the part, with its main button. A press on it shows the figures. */
export function AnswerCard() {
  const workspace = useWorkspace();
  const { select, selection, showForm, openSheet } = workspace;
  const strip = useWorkspaceState(select.strip);
  const buttons = useWorkspaceState(select.answerActions);
  const hasResult = useWorkspaceState((state) => Boolean(select.resultData(state)));
  const hasOpenPlace = useOpenPlace();
  const [isOpened, setIsOpened] = useState(false);
  const textId = useId();
  if (!strip) return null;
  const { sign, word, sentence, reason, brief, figures, progress, actions, gaps } = strip;
  const isQuestion = sign === "question";
  // What is asked, and what went wrong, stands nowhere else.
  const isWhole = isQuestion || sign === "problem";
  const isOpen = isWhole || isOpened;
  const Icon = sign && SIGN_ICONS[sign];
  const shown = isQuestion ? buttons : buttons.slice(0, isOpen ? 2 : 1);
  const main = isQuestion ? actions[0] : buttons[0]?.action;
  const short = brief ?? [sentence, progress?.text].filter(Boolean).join(" ");
  const title = word ? <strong>{Icon ? <Icon size={16} aria-hidden="true" /> : null}{word}{!isOpen && short ? (brief ? "," : ".") : null}</strong> : null;
  return (
    <section className={`answer-strip answer-card${isOpen ? " open" : ""}`} data-sign={sign} aria-label="Answer" data-over-part>
      {isWhole ? null : (
        <button className="answer-toggle" type="button" aria-expanded={isOpen} aria-controls={isOpen ? textId : undefined} title={isOpen ? "Show less" : "Show the figures behind it"} onClick={() => setIsOpened(!isOpened)}>
          <span>{title}{isOpen ? (word ? null : "Answer") : <> <span>{displayUnitText(short)}</span></>}</span>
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
      {shown.length ? (
        <div className="answer-actions">
          {/* The main one keeps its place at the end. Materials are read as a list. */}
          {(shown.some(({ action }) => action.id === "give_material") ? shown : [...shown].reverse()).map((button) => <ActionButton key={button.label} button={button} isMain={button.action === main} />)}
        </div>
      ) : null}
      <AnswerProgress word={word} progress={progress} />
    </section>
  );
}
