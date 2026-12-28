# @cut/studio

The React components and hooks behind the HyperFrames browser editor: preview, timeline, source editor and property panel.

To edit a project in the browser you do not need this package: run `npx hyperframes preview`. Install it only to extend Studio or to build an editor from its parts.

## Install

```bash
npm install @cut/studio react react-dom zustand
```

React 19, React DOM 19 and Zustand 4 or 5 are peer dependencies.

## Usage

`StudioApp` is the whole editor. It calls the Studio API at `/api` on its own origin, so serve the page next to an API mounted with `@cut/studio-server`.

```tsx
import { createRoot } from "react-dom/client";
import { StudioApp } from "@cut/studio";
import "@cut/studio/styles.css";

createRoot(document.getElementById("root")!).render(<StudioApp />);
```

## API

| Export                                                                                                 | What it is                                                             |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `StudioApp`                                                                                            | The complete editor                                                    |
| `EditorShell`, `NLEPreview`, `Timeline`, `PlayerControls`, `PropertyPanel`, `FileTree`, `SourceEditor` | Editor parts; they need Studio state, callbacks or contexts            |
| `useTimelinePlayer`, `usePlayerStore`                                                                  | Read and control the shared player state                               |
| `PreviewOverlayProvider`, `PreviewGuides`, `GridOverlay`, `SnapToolbar`                                | Rulers, guides, grid and snapping over your own preview                |
| `@cut/studio/ui`                                                                               | UI primitives (buttons, tabs, popovers, fields) without the editor     |
| `@cut/studio/player`                                                                           | The `Player` component alone                                           |
| `@cut/studio/styles.css`                                                                       | The editor's compiled styles                                           |
| `@cut/studio/theme.css`, `@cut/studio/components.css`                                  | Design tokens and component rules, for a Tailwind 4 build              |
| `@cut/studio/aurora-pill.css`                                                                  | The aurora pill's rules alone; with `theme.css`, in a Tailwind 4 build |

## Documentation

- [@cut/studio](https://hyperframes.heygen.com/packages/studio)
- [Using Studio](https://hyperframes.heygen.com/studio)
- [@cut/studio-server](https://hyperframes.heygen.com/packages/studio-server)
