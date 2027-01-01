import { HyperframesMark } from "./HyperframesMark";

export function HyperframesLogo() {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 select-none" aria-label="Cut">
      <HyperframesMark width={22} height={22} className="shrink-0" />
      <span className="hf-logo-word text-[15px] leading-none font-semibold tracking-[-0.02em] text-text-0">
        Cut
      </span>
    </span>
  );
}
