import { useState, memo } from "react";
import { trackStudioEvent } from "../../utils/studioTelemetry";
import { Popover, Tooltip } from "../../components/ui";

const SPEED_OPTIONS = [0.25, 0.5, 1, 1.5, 2] as const;

/** Stays above its trigger rather than flipping down over the timeline. */
const STAY_ABOVE = { side: "none", align: "shift", fallbackAxisSide: "none" } as const;

interface SpeedMenuProps {
  playbackRate: number;
  setPlaybackRate: (rate: number) => void;
  disabled: boolean;
}

export const SpeedMenu = memo(function SpeedMenu({
  playbackRate,
  setPlaybackRate,
  disabled,
}: SpeedMenuProps) {
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);

  return (
    <Tooltip label="Playback speed" disabled={showSpeedMenu}>
      <Popover
        open={showSpeedMenu}
        onOpenChange={setShowSpeedMenu}
        side="top"
        align="end"
        collisionAvoidance={STAY_ABOVE}
        aria-label="Playback speed options"
        className="min-w-[60px] overflow-hidden border-border bg-raised p-0"
        trigger={
          <button
            type="button"
            disabled={disabled}
            aria-haspopup="menu"
            aria-expanded={showSpeedMenu}
            aria-label="Playback speed"
            className="hf-scrubber-speed h-7 min-w-[28px] shrink-0 rounded-md px-1 font-mono text-[10px] tabular-nums text-neutral-500 transition-colors hover:text-neutral-200 disabled:opacity-30"
          >
            {playbackRate === 1 ? "1x" : `${playbackRate}x`}
          </button>
        }
      >
        <div role="menu" aria-label="Playback speed options" className="flex flex-col py-0.5">
          {SPEED_OPTIONS.map((rate) => {
            const isCurrent = rate === playbackRate;
            return (
              <button
                key={rate}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                onClick={() => {
                  trackStudioEvent("playback", { action: "speed_change", rate });
                  setPlaybackRate(rate);
                  setShowSpeedMenu(false);
                }}
                className={`block w-full px-3 py-1.5 text-[11px] text-left font-mono tabular-nums transition-colors outline-hidden focus-visible:bg-hover ${
                  isCurrent ? "text-text-0 bg-hover font-medium" : "text-text-muted hover:bg-hover hover:text-text-0"
                }`}
              >
                {rate}x
              </button>
            );
          })}
        </div>
      </Popover>
    </Tooltip>
  );
});
