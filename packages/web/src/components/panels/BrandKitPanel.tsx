import { useCallback, useEffect, useRef, useState } from "react";
import {
  BRAND_KIT_PRESETS,
  type BrandColorRole,
  type BrandColorToken,
  type BrandKitDocument,
  type BrandKitPreset,
} from "@cut/shared";
import {
  AppWindow,
  ArrowSquareOut,
  Code,
  FloppyDisk,
  Palette,
  Plus,
  Sparkle,
  SpinnerGap,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import {
  isImeComposing,
  localizeBrandPacing,
  localizeBrandPreset,
  localizeBrandPresetContent,
  localizeColorRole,
  localizeServerError,
  useI18n,
} from "../../lib/i18n";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";

interface BrandKitPanelProps {
  projectId: string;
  onClose: () => void;
  embeddedInFloating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

const COLOR_ROLES: BrandColorRole[] = [
  "background",
  "surface",
  "text",
  "accent",
  "neutral",
  "main",
  "secondary",
];

const PACING_OPTIONS = ["snappy", "editorial", "cinematic", "playful"] as const;

export function BrandKitPanel({
  projectId,
  onClose,
  embeddedInFloating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: BrandKitPanelProps) {
  const { locale, isZh, l } = useI18n();
  const sendMessage = useSessionStore((s) => s.sendMessage);

  const [kit, setKit] = useState<BrandKitDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [newRule, setNewRule] = useState("");
  const [error, setError] = useState<string | null>(null);

  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const loadKit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { brandKit } = await api.getBrandKit(projectId);
      setKit(brandKit);
    } catch (err) {
      const zh = useUiStore.getState().locale === "zh-CN";
      setError(
        err instanceof Error
          ? err.message
          : zh
            ? "加载品牌规范失败"
            : "Failed to load brand kit",
      );
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadKit();
  }, [loadKit]);

  const applyPreset = (preset: BrandKitPreset) => {
    if (!kit) return;
    const content = localizeBrandPresetContent(preset, locale);
    setKit({
      ...kit,
      tagline: content.description,
      colors: content.colors,
      typography: { ...preset.typography },
      motion: { ...preset.motion, notes: content.motionNotes },
      rules: content.rules,
    });
    setSavedToast(null);
  };

  const handleSave = async (): Promise<BrandKitDocument | null> => {
    if (!kit) return null;
    setSaving(true);
    setError(null);
    setSavedToast(null);
    try {
      const { brandKit } = await api.saveBrandKit(projectId, {
        name: kit.name,
        tagline: kit.tagline,
        colors: kit.colors,
        typography: kit.typography,
        motion: kit.motion,
        logoPath: kit.logoPath,
        rules: kit.rules,
        filePath: "frame.md",
      });
      setKit(brandKit);
      setSavedToast(l("已保存", "Saved"));
      return brandKit;
    } catch (err) {
      setError(err instanceof Error ? err.message : l("保存品牌规范失败", "Failed to save brand kit"));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleApplyToVideo = async () => {
    const saved = await handleSave();
    if (!saved) return;
    await sendMessage(
      isZh
        ? `请将 \`frame.md\` 中的品牌规范（${saved.name}）应用到当前视频合成：统一背景色、容器面、文字色、强调色、字体排版与动效节奏。`
        : `Apply our Brand Kit from \`frame.md\` (${saved.name}) to the active composition: update ground, surface, ink, accent colors, typography, and motion pacing to match.`,
      {
        mode: "send",
        includePendingEdits: false,
        mentions: [
          {
            id: "mention-brand-kit",
            trigger: "@",
            kind: "brand_kit",
            label: l("品牌规范 (frame.md)", "Brand Kit (frame.md)"),
            value: "frame.md",
          },
          {
            id: "mention-tool-brand-kit",
            trigger: "#",
            kind: "tool",
            label: l("品牌规范", "Brand Kit"),
            value: "brand-kit",
          },
        ],
      },
    );
    setSavedToast(l("已下发应用", "Applied"));
  };

  const handleUploadLogo = async (file: File) => {
    setUploadingLogo(true);
    setError(null);
    try {
      const { asset, brandKit } = await api.uploadBrandAsset(projectId, file, "logo");
      setKit((prev) =>
        prev
          ? {
              ...prev,
              logoPath: asset.relativePath,
              assets: brandKit.assets,
            }
          : brandKit,
      );
      setSavedToast(l("Logo 已就绪", "Logo ready"));
    } catch (err) {
      setError(err instanceof Error ? err.message : l("Logo 上传失败", "Logo upload failed"));
    } finally {
      setUploadingLogo(false);
    }
  };

  const updateColor = (id: string, patch: Partial<BrandColorToken>) => {
    if (!kit) return;
    setKit({
      ...kit,
      colors: kit.colors.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const getRoleHex = (role: BrandColorRole, fallback: string) =>
    kit?.colors.find((c) => c.role === role)?.hex ?? fallback;

  const specimenBg = getRoleHex("background", "#0a0a0a");
  const specimenSurface = getRoleHex("surface", "#141414");
  const specimenInk = getRoleHex("text", "#f5f5f5");
  const specimenAccent = getRoleHex("accent", "#22c55e");
  const logoAsset = kit?.logoPath
    ? kit.assets.find((a) => a.relativePath === kit.logoPath)
    : null;

  return (
    <div
      className="h-full flex flex-col min-h-0"
      style={{ background: "var(--cut-surface)", color: "var(--cut-text)" }}
    >
      {/* Header (hidden when inside FloatingPanelWindow or StandalonePanelView) */}
      {!embeddedInFloating && !standalone && (
        <div
          className="h-10 px-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Palette size={15} style={{ color: "var(--cut-accent-purple)" }} />
            <span className="text-[12.5px] font-semibold whitespace-nowrap" style={{ color: "var(--cut-heading)" }}>
              {l("品牌规范", "Brand Kit")}
            </span>
            <span
              className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
              style={{
                background: "var(--cut-surface2)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text-secondary)",
              }}
            >
              frame.md
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowMarkdown((v) => !v)}
              className="cut-btn-ghost h-6 px-2 text-[10.5px] cut-mono inline-flex items-center gap-1"
              title={l("切换生成的 frame.md 源码预览", "Toggle generated frame.md preview")}
            >
              <Code size={12} />
              MD
            </button>
            {onFloat && (
              <button
                type="button"
                onClick={onFloat}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title={l("分离品牌规范为悬浮窗口", "Detach Brand Kit as floating window")}
                aria-label={l("悬浮品牌规范面板", "Float Brand Kit panel")}
              >
                <AppWindow size={13} />
              </button>
            )}
            {onPopOut && (
              <button
                type="button"
                onClick={onPopOut}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title={l("在独立窗口中打开品牌规范", "Pop out Brand Kit to separate window")}
                aria-label={l("独立窗口打开品牌规范", "Pop out Brand Kit panel")}
              >
                <ArrowSquareOut size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
              aria-label={l("关闭品牌规范面板", "Close Brand Kit panel")}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Editor */}
      <div className="flex-1 overflow-y-auto cut-scroll p-3 space-y-4">
        {loading || !kit ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
            <SpinnerGap size={14} className="animate-spin" />
            <span style={{ color: "var(--cut-text-secondary)" }}>
              {l("正在加载 frame.md…", "Loading frame.md…")}
            </span>
          </div>
        ) : showMarkdown ? (
          <pre
            className="p-3 rounded-lg text-[11px] leading-relaxed cut-mono whitespace-pre-wrap break-words"
            style={{
              background: "var(--cut-code-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text)",
            }}
          >
            {kit.rawMarkdown}
          </pre>
        ) : (
          <>
            {/* Live Specimen Preview Card */}
            <div
              className="rounded-lg p-3.5 space-y-2 overflow-hidden"
              style={{
                background: specimenBg,
                border: "1px solid var(--cut-border-light)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {logoAsset && (
                    <img
                      src={logoAsset.url}
                      alt={l("品牌标志", "Brand logo")}
                      className="w-5 h-5 object-contain rounded shrink-0"
                    />
                  )}
                  <span
                    className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded cut-mono"
                    style={{
                      background: specimenSurface,
                      color: specimenAccent,
                      border: `1px solid ${specimenAccent}55`,
                    }}
                  >
                    {localizeBrandPacing(kit.motion.pacing, locale)} · {kit.motion.defaultEase}
                  </span>
                </div>
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: specimenAccent }} />
              </div>
              <div
                className="text-[18px] leading-tight truncate"
                style={{
                  color: specimenInk,
                  fontFamily: `"${kit.typography.displayFont}", var(--cut-font-body)`,
                  fontWeight: Number(kit.typography.headlineWeight) || 700,
                  letterSpacing: kit.typography.letterSpacing,
                }}
              >
                {kit.name || l("品牌主标题", "Brand Headline")}
              </div>
              <div
                className="text-[11px] truncate"
                style={{ color: specimenInk, opacity: 0.72 }}
              >
                {kit.tagline || l("frame.md 实时视觉样卡", "Live frame.md visual specimen")}
              </div>
            </div>

            {/* Presets */}
            <section className="space-y-1.5">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("快速预设", "Quick Presets")}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {BRAND_KIT_PRESETS.map((preset) => {
                  const loc = localizeBrandPreset(preset, locale);
                  const bg = preset.colors.find((c) => c.role === "background")?.hex ?? "#0a0a0a";
                  const ink = preset.colors.find((c) => c.role === "text")?.hex ?? "#f5f5f5";
                  const acc = preset.colors.find((c) => c.role === "accent")?.hex ?? "#22c55e";
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset)}
                      className="text-left px-2.5 py-2 rounded-md transition-colors hover:opacity-90"
                      style={{
                        background: "var(--cut-bg)",
                        border: "1px solid var(--cut-border)",
                      }}
                    >
                      <div className="flex items-center gap-1 mb-1">
                        {[bg, ink, acc].map((hex, i) => (
                          <span
                            key={i}
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ background: hex, border: "1px solid rgba(128,128,128,0.35)" }}
                          />
                        ))}
                      </div>
                      <div className="text-[11.5px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                        {loc.name}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Palette Tokens */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <div
                  className="text-[10.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {l("色板令牌", "Color Tokens")}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setKit({
                      ...kit,
                      colors: [
                        ...kit.colors,
                        {
                          id: `c-${Date.now()}`,
                          name: l("高亮色", "Highlight"),
                          role: "secondary",
                          hex: "#3b82f6",
                        },
                      ],
                    })
                  }
                  className="cut-btn-ghost h-6 px-1.5 text-[10.5px] inline-flex items-center gap-1"
                >
                  <Plus size={11} />
                  {l("新增", "Add")}
                </button>
              </div>
              <div className="space-y-1.5">
                {kit.colors.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center gap-1.5 p-1.5 rounded-md"
                    style={{
                      background: "var(--cut-bg)",
                      border: "1px solid var(--cut-border)",
                    }}
                  >
                    <input
                      type="color"
                      value={/^#[0-9a-fA-F]{6}$/.test(c.hex) ? c.hex : "#22c55e"}
                      onChange={(e) => updateColor(c.id, { hex: e.target.value })}
                      className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer shrink-0 p-0"
                      aria-label={isZh ? `${c.name} 颜色选择器` : `Color picker for ${c.name}`}
                    />
                    <input
                      type="text"
                      value={c.name}
                      onChange={(e) => updateColor(c.id, { name: e.target.value })}
                      className="cut-input h-6 px-1.5 text-[11px] flex-1 min-w-0"
                    />
                    <select
                      value={c.role}
                      onChange={(e) => updateColor(c.id, { role: e.target.value as BrandColorRole })}
                      className="cut-input h-6 px-1 text-[10px] cut-mono w-[96px] shrink-0"
                    >
                      {COLOR_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {localizeColorRole(r, locale)}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={c.hex}
                      onChange={(e) => updateColor(c.id, { hex: e.target.value })}
                      className="cut-input h-6 px-1 text-[10.5px] cut-mono w-[66px] shrink-0"
                    />
                    {kit.colors.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setKit({
                            ...kit,
                            colors: kit.colors.filter((item) => item.id !== c.id),
                          })
                        }
                        className="cut-btn-ghost p-1 shrink-0"
                        aria-label={isZh ? `移除 ${c.name}` : `Remove ${c.name}`}
                      >
                        <Trash size={11} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* Logo Upload */}
            <section className="space-y-1.5">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("Logo 与品牌资产", "Logo & Brand Assets")}
              </div>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadLogo(f);
                  e.target.value = "";
                }}
              />
              <div
                className="p-2.5 rounded-md flex items-center justify-between gap-2"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {logoAsset ? (
                    <img
                      src={logoAsset.url}
                      alt={l("已上传的 Logo", "Uploaded logo")}
                      className="w-8 h-8 rounded object-contain shrink-0"
                      style={{
                        background: "var(--cut-surface2)",
                        border: "1px solid var(--cut-border)",
                      }}
                    />
                  ) : (
                    <div
                      className="w-8 h-8 rounded flex items-center justify-center shrink-0 text-[10px] cut-mono"
                      style={{
                        background: "var(--cut-surface2)",
                        border: "1px dashed var(--cut-border-light)",
                        color: "var(--cut-text-tertiary)",
                      }}
                    >
                      PNG
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-[11.5px] truncate" style={{ color: "var(--cut-heading)" }}>
                      {kit.logoPath ? kit.logoPath.split("/").pop() : l("尚未上传 Logo", "No logo uploaded")}
                    </div>
                    <div className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                      assets/brand-kit/
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={uploadingLogo}
                  onClick={() => logoInputRef.current?.click()}
                  className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  {uploadingLogo ? <SpinnerGap size={12} className="animate-spin" /> : <UploadSimple size={12} />}
                  {l("上传", "Upload")}
                </button>
              </div>
            </section>

            {/* Typography & Motion */}
            <section className="space-y-2">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("字体排版与动效", "Typography & Motion")}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {l("展示字体", "Display Font")}
                  </label>
                  <input
                    type="text"
                    value={kit.typography.displayFont}
                    onChange={(e) =>
                      setKit({
                        ...kit,
                        typography: { ...kit.typography, displayFont: e.target.value },
                      })
                    }
                    className="cut-input w-full h-7 px-2 text-[11.5px] mt-0.5"
                  />
                </div>
                <div>
                  <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {l("默认缓动", "Default Ease")}
                  </label>
                  <input
                    type="text"
                    value={kit.motion.defaultEase}
                    onChange={(e) =>
                      setKit({
                        ...kit,
                        motion: { ...kit.motion, defaultEase: e.target.value },
                      })
                    }
                    className="cut-input w-full h-7 px-2 text-[11.5px] cut-mono mt-0.5"
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {PACING_OPTIONS.map((p) => {
                  const active = kit.motion.pacing === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setKit({ ...kit, motion: { ...kit.motion, pacing: p } })}
                      className="h-7 rounded text-[10.5px] capitalize whitespace-nowrap"
                      style={{
                        background: active ? "var(--cut-surface2)" : "var(--cut-bg)",
                        border: `1px solid ${active ? "var(--cut-border-light)" : "var(--cut-border)"}`,
                        color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {localizeBrandPacing(p, locale)}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Brand Rules */}
            <section className="space-y-1.5">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("品牌创作守则", "Brand Rules")}
              </div>
              <div className="space-y-1">
                {kit.rules.map((rule, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded text-[11.5px]"
                    style={{
                      background: "var(--cut-bg)",
                      border: "1px solid var(--cut-border)",
                    }}
                  >
                    <span className="leading-snug">{rule}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setKit({
                          ...kit,
                          rules: kit.rules.filter((_, i) => i !== idx),
                        })
                      }
                      className="cut-btn-ghost p-0.5 shrink-0"
                      aria-label={l("移除规则", "Remove rule")}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newRule}
                  onChange={(e) => setNewRule(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === "Enter" && newRule.trim()) {
                      e.preventDefault();
                      setKit({ ...kit, rules: [...kit.rules, newRule.trim()] });
                      setNewRule("");
                    }
                  }}
                  placeholder={l("添加规则（例如：禁止使用投影）…", "Add rule (e.g. Never use drop shadows)…")}
                  className="cut-input flex-1 h-7 px-2 text-[11.5px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newRule.trim()) return;
                    setKit({ ...kit, rules: [...kit.rules, newRule.trim()] });
                    setNewRule("");
                  }}
                  className="cut-btn-secondary h-7 px-2 text-[11px] whitespace-nowrap"
                >
                  {l("添加", "Add")}
                </button>
              </div>
            </section>
          </>
        )}

        {error && (
          <div
            className="px-2.5 py-1.5 rounded text-[11px]"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            {localizeServerError(error, locale)}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      {kit && (
        <div
          className="p-2.5 flex items-center justify-between gap-2 shrink-0"
          style={{
            background: "var(--cut-surface2)",
            borderTop: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="cut-btn-secondary h-8 px-3 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              {saving ? <SpinnerGap size={12} className="animate-spin" /> : <FloppyDisk size={12} />}
              {l("保存", "Save")}
            </button>
            {savedToast && (
              <span
                className="text-[10.5px] cut-mono truncate"
                style={{ color: "var(--cut-accent-green)" }}
              >
                {savedToast}
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleApplyToVideo()}
            className="cut-btn-primary h-8 px-3 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
          >
            <Sparkle size={12} weight="fill" />
            {l("应用到视频", "Apply to Video")}
          </button>
        </div>
      )}
    </div>
  );
}
