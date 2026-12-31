import { memo, useId, useMemo, useRef, useState } from "react";
import { REDUCED_MOTION_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import type { SampleAnalysisType, SampleModelId } from "../../lib/api";
import { SAMPLE_ANALYSIS_OPTIONS } from "../sampleAnalysisOptions";
import { FIRST_SAMPLE, sampleStudiesFor, type SampleStudyOption } from "../sampleOptions";
import { cardArrow, cardPose, farthestAt } from "./demos";
import { PartPicture } from "./PartPicture";
import { COARSE } from "./partShapes";
import { useClock } from "./useClock";
import { useIsSeen } from "./useIsSeen";

interface SampleCardsProps {
  /** Something loads, which gets the computer for itself. */
  isWaiting: boolean;
  onOpen: (sample: SampleModelId, analysisType: SampleAnalysisType) => void;
}

/** Every sample part with every analysis it is set up for, as it looks when it is solved. Choosing one opens it. */
export function SampleCards(props: SampleCardsProps) {
  return (
    <ul className="sample-cards">
      {SAMPLE_ANALYSIS_OPTIONS.flatMap(({ id, name }) => sampleStudiesFor(id).map((sample) => <SampleCard key={`${id}-${sample.id}`} sample={sample} name={name} {...props} />))}
    </ul>
  );
}

function SampleCard({ sample: { id: sample, analysisType, shortTitle, lesson, support, load }, name, isWaiting, onOpen }: { sample: SampleStudyOption; name: string } & SampleCardsProps) {
  const id = useId();
  const card = useRef<HTMLButtonElement>(null);
  const [isPointedAt, setPointedAt] = useState(false);
  const isSeen = useIsSeen(card);
  const isFirst = sample === FIRST_SAMPLE.id && analysisType === FIRST_SAMPLE.analysisType;
  return (
    <li>
      <button
        ref={card}
        type="button"
        aria-label={`${shortTitle}, ${name}`}
        aria-describedby={isFirst ? `${id}-first ${id}` : id}
        onClick={() => onOpen(sample, analysisType)}
        onPointerEnter={() => setPointedAt(true)}
        onPointerLeave={() => setPointedAt(false)}
        onFocus={() => setPointedAt(true)}
        onBlur={() => setPointedAt(false)}
      >
        <CardPicture sample={sample} type={analysisType} isPlaying={isPointedAt && isSeen && !isWaiting} />
        {isFirst ? <em id={`${id}-first`}>Start here</em> : null}
        <strong>{shortTitle}</strong>
        <small>{name}</small>
        <span id={id}>{isFirst ? <b>Pull the arrow to change the load, then press Run. </b> : null}{lesson} <small>{support}, {load}.</small></span>
      </button>
    </li>
  );
}

const PICTURE = { width: 240, height: 132 };

/** It moves while it is pointed at, from the place where it stood. */
const CardPicture = memo(function CardPicture({ sample, type, isPlaying }: { sample: SampleModelId; type: SampleAnalysisType; isPlaying: boolean }) {
  const isStill = useMediaQuery(REDUCED_MOTION_QUERY);
  const start = useMemo(() => farthestAt((time) => cardPose(sample, type, time)), [sample, type]);
  const time = useClock(isPlaying && !isStill);
  return <PartPicture sample={sample} pose={cardPose(sample, type, start + time)} detail={COARSE} {...PICTURE} arrow={cardArrow(sample, type)} />;
});
