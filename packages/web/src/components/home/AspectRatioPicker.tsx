import type { AspectRatioPreset } from "@cut/shared";

const ASPECT_OPTIONS: Array<{ id: AspectRatioPreset; label: string; sub: string }> = [
  { id: "16:9", label: "16:9", sub: "1920×1080" },
  { id: "9:16", label: "9:16", sub: "1080×1920" },
  { id: "1:1", label: "1:1", sub: "1080×1080" },
];

export function AspectGlyph({ ratio, active = false }: { ratio: AspectRatioPreset; active?: boolean }) {
  const stroke = active ? "var(--cut-accent-green)" : "currentColor";
  if (ratio === "16:9") {
    return (
      <svg width="14" height="10" viewBox="0 0 14 10" fill="none" aria-hidden="true" className="shrink-0">
        <rect x="0.75" y="1.25" width="12.5" height="7.5" rx="1.2" stroke={stroke} strokeWidth="1.2" />
      </svg>
    );
  }
  if (ratio === "9:16") {
    return (
      <svg width="9" height="13" viewBox="0 0 9 13" fill="none" aria-hidden="true" className="shrink-0">
        <rect x="1" y="0.75" width="7" height="11.5" rx="1.2" stroke={stroke} strokeWidth="1.2" />
      </svg>
    );
  }
  return (
    <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="0.85" y="0.85" width="9.3" height="9.3" rx="1.2" stroke={stroke} strokeWidth="1.2" />
    </svg>
  );
}

export function AspectRatioPicker({
  value,
  onChange,
  testId,
}: {
  value: AspectRatioPreset;
  onChange: (ratio: AspectRatioPreset) => void;
  testId: string;
}) {
  return (
    <div data-testid={testId} className="cut-segmented inline-flex items-center gap-0.5 shrink-0">
      {ASPECT_OPTIONS.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            data-active={active ? "true" : "false"}
            aria-pressed={active}
            onClick={() => onChange(opt.id)}
            title={opt.sub}
            className="cut-segmented-item h-7 px-2 text-[11px] cut-mono inline-flex items-center gap-1.5 whitespace-nowrap"
            style={{
              color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
              fontWeight: active ? 600 : 400,
            }}
          >
            <AspectGlyph ratio={opt.id} active={active} />
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
