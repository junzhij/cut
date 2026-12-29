import { exportOnceSaved } from "./renders/exportOnceSaved";
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { List, Crosshair } from "@phosphor-icons/react";
import { SourceEditor } from "./editor/SourceEditor";
import { FileTree } from "./editor/FileTree";
import { MediaPreview } from "./MediaPreview";
import { AssetsTab } from "./sidebar/AssetsTab";
import { ProjectResourceExplorer } from "./sidebar/ProjectResourceExplorer";
import type { ExplorerDragItem, ExplorerResourceItem } from "./sidebar/resourceExplorerHelpers";
import { BlocksTab, type BlockPreviewInfo } from "./sidebar/BlocksTab";
import { CompositionsPanel } from "./sidebar/CompositionsPanel";
import { SidebarLintButton } from "./sidebar/SidebarLintButton";
import { Dock } from "./dock/Dock";
import { useDockLayoutStore } from "./dock/dockLayoutStore";
import { isMediaFile } from "../utils/mediaTypes";
import { useStudioShellContext } from "../contexts/StudioContext";
import { useFileManagerContext } from "../contexts/FileManagerContext";
import { getPersistedRenderSettings } from "./renders/renderSettings";
import { useResourceRevealStore } from "../utils/resourceRevealStore";
import { studioText, useStudioLocale } from "../i18n/studioLocale";

interface StudioLeftPanelsProps {
  onSelectComposition: (comp: string) => void;
  onAddBlock: (blockName: string) => void;
  onPreviewBlock?: (preview: BlockPreviewInfo | null) => void;
  onLint: () => void;
  linting: boolean;
  lintFindingCount?: number;
  lintHasError?: boolean;
  lintFindingsByFile?: Map<string, { count: number; messages: string[] }>;
  onAddAssetToTimeline?: (path: string) => void;
  onAddCompositionToTimeline?: (path: string) => void;
  resourceExplorerMode?: "default" | "project";
  hostResources?: ExplorerResourceItem[];
  projectWritable?: boolean;
  onOpenGlobalLibrary?: () => void;
  onSaveToGlobalLibrary?: (path: string) => void;
  onMentionResource?: (item: ExplorerDragItem) => void;
  onSetReference?: (path: string) => void;
}

function PanelColumn({ footer, children }: { footer: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {footer}
    </div>
  );
}

// fallow-ignore-next-line complexity
export const StudioLeftPanels = memo(function StudioLeftPanels({
  onSelectComposition,
  onAddBlock,
  onPreviewBlock,
  onLint,
  linting,
  lintFindingCount,
  lintHasError,
  lintFindingsByFile,
  onAddAssetToTimeline,
  onAddCompositionToTimeline,
  resourceExplorerMode = "default",
  hostResources,
  projectWritable = true,
  onOpenGlobalLibrary,
  onSaveToGlobalLibrary,
  onMentionResource,
  onSetReference,
}: StudioLeftPanelsProps) {
  const { projectId, renderQueue, showToast, waitForPendingDomEditSaves } = useStudioShellContext();
  const {
    compositions,
    assets,
    editingFile,
    fileTree,
    revealSourceOffset,
    handleFileSelect,
    handleCreateFile,
    handleCreateFolder,
    handleDeleteFile,
    handleRenameFile,
    handleDuplicateFile,
    handleMoveFile,
    handleImportFiles,
    handleContentChange,
  } = useFileManagerContext();

  const revealRequest = useResourceRevealStore((s) => s.current);
  useStudioLocale();
  const codePanelRef = useRef<HTMLDivElement | null>(null);
  const [narrowCodePanel, setNarrowCodePanel] = useState(false);
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);

  useEffect(() => {
    const node = codePanelRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setNarrowCodePanel(w < 460);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  // Open target file in Code editor whenever a code reveal request arrives
  useEffect(() => {
    if (!revealRequest) return;
    if (revealRequest.kind === "code" || typeof revealRequest.line === "number") {
      void handleFileSelect(revealRequest.path);
    }
  }, [revealRequest?.nonce]);

  const revealLineRange =
    revealRequest &&
    typeof revealRequest.line === "number" &&
    editingFile?.path === revealRequest.path
      ? {
          line: revealRequest.line,
          endLine: revealRequest.endLine,
          nonce: revealRequest.nonce,
        }
      : null;

  const handleRenderComposition = useCallback(
    async (comp: string) => {
      // startRender refuses without an encoder and reports why as a row in the
      // Renders panel, which may be closed or behind another tab: bring it up.
      if (renderQueue.ffmpegMissing) {
        useDockLayoutStore.getState().activatePanel("renders");
        return;
      }
      const { format, quality, fps, gpu } = getPersistedRenderSettings();
      await exportOnceSaved(waitForPendingDomEditSaves, showToast, () =>
        renderQueue.startRender({ composition: comp, format, quality, fps, gpu }),
      );
    },
    [renderQueue, showToast, waitForPendingDomEditSaves],
  );

  const importFiles = async (files: FileList, dir?: string) => {
    await handleImportFiles(files, dir);
  };
  const lintButton = (
    <SidebarLintButton
      onLint={onLint}
      linting={linting}
      findingCount={lintFindingCount}
      hasError={lintHasError}
    />
  );

  return (
    <>
      <Dock.Panel id="compositions">
        <PanelColumn footer={lintButton}>
          <CompositionsPanel
            projectId={projectId}
            compositions={compositions}
            activeComposition={editingFile?.path ?? null}
            onSelect={onSelectComposition}
            onAddToTimeline={onAddCompositionToTimeline}
            onRenderComposition={handleRenderComposition}
            isRendering={renderQueue.isRendering}
            lintFindingsByFile={lintFindingsByFile}
          />
        </PanelColumn>
      </Dock.Panel>
      <Dock.Panel id="assets">
        <PanelColumn footer={lintButton}>
          {resourceExplorerMode === "project" ? (
            <ProjectResourceExplorer
              projectId={projectId}
              assets={assets}
              fileTree={fileTree}
              hostResources={hostResources}
              projectWritable={projectWritable}
              onImport={importFiles}
              onDelete={handleDeleteFile}
              onSelectFile={handleFileSelect}
              onSelectComposition={onSelectComposition}
              onAddAssetToTimeline={onAddAssetToTimeline}
              onOpenGlobalLibrary={onOpenGlobalLibrary}
              onSaveToGlobalLibrary={onSaveToGlobalLibrary}
              onMentionResource={onMentionResource}
              onSetReference={onSetReference}
            />
          ) : (
            <AssetsTab
              projectId={projectId}
              assets={assets}
              onImport={importFiles}
              onDelete={handleDeleteFile}
              onRename={handleRenameFile}
              onAddAssetToTimeline={onAddAssetToTimeline}
            />
          )}
        </PanelColumn>
      </Dock.Panel>
      <Dock.Panel id="code">
        <PanelColumn footer={lintButton}>
          <div ref={codePanelRef} className="flex flex-col min-h-0 flex-1">
            {narrowCodePanel && fileTree.length > 0 && (
              <div className="h-7 px-2 border-b border-neutral-800 bg-surface flex items-center gap-1.5 shrink-0 text-[11px]">
                <button
                  type="button"
                  onClick={() => setTreeDrawerOpen((v) => !v)}
                  className="px-1.5 py-0.5 rounded-xs bg-raised hover:bg-hover text-text-0 border border-border inline-flex items-center gap-1 shrink-0"
                >
                  <List size={11} />
                  {studioText("Files", "文件")}
                </button>
                <span className="truncate flex-1 font-mono text-text-2">
                  {editingFile?.path ?? studioText("No file", "未选文件")}
                </span>
                {editingFile?.path && resourceExplorerMode === "project" && (
                  <button
                    type="button"
                    onClick={() => {
                      useResourceRevealStore.getState().requestReveal({
                        path: editingFile.path,
                        kind: "auto",
                      });
                      useDockLayoutStore.getState().activatePanel("assets");
                    }}
                    className="px-1.5 py-0.5 rounded-xs bg-raised hover:bg-hover text-accent-ink border border-border inline-flex items-center gap-0.5 shrink-0"
                    title={studioText("Reveal in Project Explorer", "在资源管理器定位")}
                  >
                    <Crosshair size={11} />
                    {studioText("Reveal", "定位")}
                  </button>
                )}
              </div>
            )}
            <div className="flex min-h-0 flex-1 relative">
              {fileTree.length > 0 && (!narrowCodePanel || treeDrawerOpen) && (
                <div
                  className={
                    narrowCodePanel
                      ? "absolute inset-y-0 left-0 z-20 w-[180px] bg-bg-0 border-r border-neutral-800 overflow-y-auto shadow-lg"
                      : "w-[160px] shrink-0 border-r border-neutral-800 overflow-y-auto"
                  }
                >
                  <FileTree
                    files={fileTree}
                    activeFile={editingFile?.path ?? null}
                    onSelectFile={(path) => {
                      void handleFileSelect(path);
                      if (narrowCodePanel) setTreeDrawerOpen(false);
                    }}
                    onCreateFile={handleCreateFile}
                    onCreateFolder={handleCreateFolder}
                    onDeleteFile={handleDeleteFile}
                    onRenameFile={handleRenameFile}
                    onDuplicateFile={handleDuplicateFile}
                    onMoveFile={handleMoveFile}
                    onImportFiles={importFiles}
                    lintFindingsByFile={lintFindingsByFile}
                  />
                </div>
              )}
              <div className="flex-1 overflow-hidden min-w-0">
                <CodeBody
                  projectId={projectId}
                  editingFile={editingFile}
                  revealOffset={revealSourceOffset}
                  revealLineRange={revealLineRange}
                  onChange={handleContentChange}
                />
              </div>
            </div>
          </div>
        </PanelColumn>
      </Dock.Panel>
      <Dock.Panel id="catalog">
        <PanelColumn footer={lintButton}>
          <BlocksTab onAddBlock={onAddBlock} onPreviewBlock={onPreviewBlock} />
        </PanelColumn>
      </Dock.Panel>
    </>
  );
});

function CodeBody({
  projectId,
  editingFile,
  revealOffset,
  revealLineRange,
  onChange,
}: {
  projectId: string;
  editingFile: { path: string; content: string | null } | null;
  revealOffset: React.ComponentProps<typeof SourceEditor>["revealOffset"];
  revealLineRange: React.ComponentProps<typeof SourceEditor>["revealLineRange"];
  onChange: (content: string) => void;
}) {
  if (!editingFile) {
    return (
      <div className="flex items-center justify-center h-full text-neutral-600 text-sm">
        Select a file to edit
      </div>
    );
  }
  if (isMediaFile(editingFile.path)) {
    return <MediaPreview projectId={projectId} filePath={editingFile.path} />;
  }
  // Never mount the editor on unloaded content: a keystroke would autosave an
  // empty document over the real file.
  if (editingFile.content == null) {
    return (
      <div className="flex h-full items-center justify-center text-[11px] text-neutral-600">
        Loading {editingFile.path}…
      </div>
    );
  }
  return (
    <SourceEditor
      content={editingFile.content}
      filePath={editingFile.path}
      onChange={onChange}
      revealOffset={revealOffset}
      revealLineRange={revealLineRange}
    />
  );
}
