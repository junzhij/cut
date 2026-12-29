import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "../stores/uiStore";
import { closeAllBlockingModals, handleNavigationCommand } from "./desktopBridge";

function openAllModals(): void {
  const ui = useUiStore.getState();
  ui.setSettingsOpen(true);
  ui.setSkillStudioOpen(true);
  ui.setBrandKitStudioOpen(true);
  ui.setLibraryStudioOpen(true);
  ui.setImportModalOpen(true);
  ui.setCommandPaletteOpen(true);
  ui.setWorkstationCenterOpen(true);
}

describe("desktopBridge navigation modal isolation", () => {
  beforeEach(() => {
    closeAllBlockingModals();
  });

  it("closeAllBlockingModals closes every blocking modal cleanly", () => {
    openAllModals();
    closeAllBlockingModals();
    const ui = useUiStore.getState();
    expect(ui.settingsOpen).toBe(false);
    expect(ui.skillStudioOpen).toBe(false);
    expect(ui.brandKitStudioOpen).toBe(false);
    expect(ui.libraryStudioOpen).toBe(false);
    expect(ui.importModalOpen).toBe(false);
    expect(ui.commandPaletteOpen).toBe(false);
    expect(ui.workstationCenterOpen).toBe(false);
  });

  it("closes sibling blocking modals before opening target modal via navigation commands", () => {
    openAllModals();
    handleNavigationCommand({ action: "open_workstation_center" });
    let ui = useUiStore.getState();
    expect(ui.workstationCenterOpen).toBe(true);
    expect(ui.settingsOpen).toBe(false);
    expect(ui.skillStudioOpen).toBe(false);
    expect(ui.brandKitStudioOpen).toBe(false);
    expect(ui.libraryStudioOpen).toBe(false);
    expect(ui.importModalOpen).toBe(false);
    expect(ui.commandPaletteOpen).toBe(false);

    openAllModals();
    handleNavigationCommand({ action: "open_global_library" });
    ui = useUiStore.getState();
    expect(ui.libraryStudioOpen).toBe(true);
    expect(ui.workstationCenterOpen).toBe(false);
    expect(ui.settingsOpen).toBe(false);
    expect(ui.brandKitStudioOpen).toBe(false);
    expect(ui.commandPaletteOpen).toBe(false);

    openAllModals();
    handleNavigationCommand({ action: "open_brand_studio" });
    ui = useUiStore.getState();
    expect(ui.brandKitStudioOpen).toBe(true);
    expect(ui.libraryStudioOpen).toBe(false);
    expect(ui.workstationCenterOpen).toBe(false);
    expect(ui.settingsOpen).toBe(false);

    openAllModals();
    handleNavigationCommand({ action: "open_settings" });
    ui = useUiStore.getState();
    expect(ui.settingsOpen).toBe(true);
    expect(ui.brandKitStudioOpen).toBe(false);
    expect(ui.libraryStudioOpen).toBe(false);
    expect(ui.workstationCenterOpen).toBe(false);

    openAllModals();
    handleNavigationCommand({ action: "new_project" });
    ui = useUiStore.getState();
    expect(ui.settingsOpen).toBe(false);
    expect(ui.skillStudioOpen).toBe(false);
    expect(ui.brandKitStudioOpen).toBe(false);
    expect(ui.libraryStudioOpen).toBe(false);
    expect(ui.importModalOpen).toBe(false);
    expect(ui.commandPaletteOpen).toBe(false);
    expect(ui.workstationCenterOpen).toBe(false);
  });
});
