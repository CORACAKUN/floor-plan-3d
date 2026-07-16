# Build

Plan/Build is a dependency-free, browser-based floor-plan studio. Draw a plan in 2D and see it become a simple, lit 3D elevation in real time.

## Features

- Draw connected walls on a scalable, optionally snapped grid.
- Move corners, select walls, erase walls, and cut door or window openings.
- Set wall thickness and height, opening dimensions, sunlight direction, and sunlight altitude.
- Use undo/redo, select all, copy, paste, duplicate, and keyboard shortcuts.
- Navigate the 2D plan with zoom and pan; orbit, pan, and zoom the 3D model.
- Export plans as JSON and import them later.
- Autosave the plan when the hosting environment provides `window.storage`.
- Switch between 2D and 3D panels on smaller screens.

## Screenshots

Store project screenshots in [`screenshots/`](screenshots/).



```md
![2D plan editor](screenshots/2d-plan.png)
<!-- ![3D elevation preview](screenshots/3d-preview.png) -->
```

## How to use it

1. Open `index.html` in a modern desktop browser. A local static server is recommended, for example VS Code Live Server or `python -m http.server`.
2. Choose **Draw wall** (`W`), click to place the first corner, then keep clicking to add connected walls. Press `Esc` or right-click to end the chain.
3. Use **Move corner** (`M`) to drag a corner, **Erase wall** (`E`) to remove a wall, or **Select wall** (`S`) to select walls for copy, paste, duplication, or deletion.
4. Use **Cut opening** (`C`), configure a door, window, or custom opening in the sidebar, then click a wall to place it.
5. Adjust grid, wall, sunlight, and view settings in the sidebar. Scroll the 2D canvas to zoom; middle-click or Alt-drag to pan it.
6. Drag in the 3D panel to orbit and scroll to zoom. Hold Ctrl/Cmd while dragging to pan. The 3D preview requires WebGPU; the 2D editor still works when it is unavailable.
7. Use **Export plan (.json)** to save a copy, or **Import plan** to restore an exported plan.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `W` / `M` / `E` / `S` / `C` | Draw walls / move corners / erase walls / select walls / cut openings |
| `Esc` | Finish the current wall chain |
| `Ctrl`/`Cmd` + `Z` | Undo |
| `Ctrl`/`Cmd` + `Shift` + `Z` or `Ctrl` + `Y` | Redo |
| `Ctrl`/`Cmd` + `A` | Select all walls |
| `Ctrl`/`Cmd` + `C` / `V` / `D` | Copy / paste / duplicate selected walls |
| `Delete` or `Backspace` | Delete selected walls |

## Project structure

```text
.
├── index.html       # Application markup
├── style.css        # Responsive interface styling
├── script.js        # Floor-plan editor and WebGPU renderer
└── screenshots/     # README images
```

## Browser support

The 2D editor uses standard browser APIs. The live 3D elevation needs WebGPU, available in current desktop browsers that support it. If WebGPU is unavailable, the app shows a fallback notice and preserves all 2D functionality.

## License

No license has been specified for this repository.
Do as you please or imrpove it yourself
