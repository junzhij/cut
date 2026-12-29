import { TimelineRuler as TimelineRulerImpl } from "./TimelineRuler";
import { useTimelineContext } from "./TimelineProvider";
import { useTimelineMarkers } from "../../hooks/useTimelineMarkers";
import { usePlayerStore } from "../store/playerStore";

export function TimelineRulerPart() {
  const { state } = useTimelineContext();
  const markers = useTimelineMarkers();
  const props = state.canvas;
  return (
    <TimelineRulerImpl
      major={props.major}
      minor={props.minor}
      pps={props.pps}
      trackContentWidth={props.trackContentWidth}
      totalH={props.totalH}
      effectiveDuration={props.effectiveDuration}
      majorTickInterval={props.majorTickInterval}
      tickFrameRate={props.tickFrameRate}
      theme={props.theme}
      beatAnalysis={props.beatAnalysis}
      markers={markers}
      onSeekToMarker={(t) => usePlayerStore.getState().requestSeek(t)}
      contentOrigin={props.contentOrigin}
      renderTimeRange={props.rowsVirtualized ? props.renderTimeRange : undefined}
      scrollRef={props.scrollRef}
    />
  );
}
