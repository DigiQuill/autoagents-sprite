# Motion and rendering decisions

AutoAgents draws its agent tree from saved run records and live events. Motion handles short activity-row transitions in Studio. The homepage draws its radial graph with Canvas 2D. Studio draws edges with SVG and keeps agent cards, timelines, and controls in HTML. Run Review uses static HTML, CSS, and JavaScript to present the saved output, agent tree, tool evidence, and files.

## Deployment and rendering

| Surface | Data and rendering |
| --- | --- |
| Home at / | Plots the hierarchy with Canvas 2D and shows delegation, tool receipts, and verification beneath the graph. HTML labels sit above the canvas. Polling is faster during live work and pauses in hidden tabs. Recorded runs stay still. |
| Studio at /studio | Loads a snapshot from /api/studio and follows server-sent events at /api/studio/events. HTML agent buttons and SVG paths share one layout and frame clock through requestAnimationFrame. Motion handles activity-row transitions through the same-origin /vendor/motion.js asset. Native Web Animations cover the row fallback and the agent and edge signals. The latest activity and individual agent phases are visible on the graph. The stream reconnects when a hidden tab becomes visible again. |
| Run Review at /review | Reads the owner-published record from /api/review. The browser renders the inspectable agent tree, evidence, and downloadable files with standard HTML controls. |

The public HTTP listener uses port 8080 by default and serves the three pages, the Motion asset, the read-only snapshots and event stream, and the published review. The operator API uses loopback port 8081 with bearer authentication, including the commands that start and publish runs. Live broadcast is limited to the explicitly enabled public SDK example. The server projects permitted fields into the live feed and keeps the run journal in SQLite. With the local Ollama backend selected, inference goes to Ollama on the Sprite’s loopback interface. These boundaries let the browser observe work without holding model or operator credentials.

The Node package pins Motion, and the application serves its browser build from the same origin. The current UI has no video renderer, GIF encoder, or 3D engine dependency. The browser draws from the event records, so playback controls and evidence remain tied to the real run.

The Hacksgiving rules call for an agent running on a Sprite and using at least one Sprites connector. AutoAgents runs the coordinator, workers, inference, and GitHub connector calls on the same Sprite. Its HTTP service delivers the interface and telemetry, and each viewer’s browser renders its own graphics. [Hacksgiving rules](https://fly.io/hacksgiving/) · [Sprites services](https://docs.fly.io/sprites/concepts/services/)

## Accessibility

- **Home.** The canvas and its floating labels are visual. A parallel HTML list exposes agent names, statuses, and parent assignments to screen readers. The graph announces connection and run states in text, and both destinations are ordinary keyboard-focusable links.
- **Studio.** Focusable agent cards and a text activity list give keyboard users direct access to the work. The inspector tabs and range input support keyboard navigation. Step, play, and follow controls let viewers set their own pace. Status names are available alongside color. Replay advances through recorded events at a review pace and leaves their original timing available in the run data.
- **Reduced motion.** The homepage stops drawing motion frames, and Studio skips event pulses and applies layout changes directly. Agent states, tool events, and evidence remain available. Review is static and supports standard expand, collapse, filtering, and file downloads.

## Reviewed projects

| # | Project | Decision | Primary source |
| --- | --- | --- | --- |
| 1 | Remotion Skills | Defer. The skills guide agents authoring and rendering React video projects. Studio renders run data and interaction in the browser. | [remotion-dev/skills](https://github.com/remotion-dev/skills) |
| 2 | Motion Canvas | Defer. Its TypeScript scenes and editor suit scripted vector explainers. The agent topology and sequence here come from the run journal. | [motion-canvas/motion-canvas](https://github.com/motion-canvas/motion-canvas) |
| 3 | Motion | Adopt for Studio activity-row transitions. Its browser animation API fits the HTML controls and leaves graph geometry under the same layout clock as the SVG edges. | [motiondivision/motion](https://github.com/motiondivision/motion) |
| 4 | Ola | Defer. Numeric interpolation with changing targets is useful for streaming coordinates. The graph uses its existing position interpolation and frame loop. | [franciscop/ola](https://github.com/franciscop/ola) |
| 5 | Anime.js | Defer. Its timelines and browser animation controls cover similar ground to the Motion and Web Animations used in Studio. | [juliangarnier/anime](https://github.com/juliangarnier/anime) |
| 6 | Manim | Defer. Its Python scene authoring and rendering suit explanatory animations that can be produced ahead of time. | [ManimCommunity/manim](https://github.com/ManimCommunity/manim) |
| 7 | Shifty | Defer. Renderer-independent, Promise-based tweens would duplicate the interpolation and small transitions already present. | [jeremyckahn/shifty](https://github.com/jeremyckahn/shifty) |
| 8 | Two.js | Defer. Its shared 2D drawing API spans SVG, Canvas, and WebGL. AutoAgents has a small Canvas graph and an HTML and SVG Studio that already cover their rendering needs. | [jonobr1/two.js](https://github.com/jonobr1/two.js) |
| 9 | Lottie | Defer. It plays authored motion assets such as After Effects exports. The paths on these screens follow actual parent and child records. | [airbnb/lottie-web](https://github.com/airbnb/lottie-web) |
| 10 | TweenJS | Defer. Property tweening and CreateJS integration add a second way to implement the current browser transitions. | [CreateJS/TweenJS](https://github.com/CreateJS/TweenJS) |
| 11 | Lume | Defer. Declarative CSS 3D and WebGL elements suit a spatial HTML scene. The Studio tree is laid out in two dimensions and its HTML controls provide direct access to the run. | [lume/lume](https://github.com/lume/lume) |
| 12 | gifenc | Defer. It encodes raster frames as GIF. That output would flatten selectable agents and inspectable evidence into pixels. | [mattdesl/gifenc](https://github.com/mattdesl/gifenc) |
| 13 | Konva | Defer. An interactive Canvas scene graph makes sense for authoring, dragging, and exporting drawings. This topology viewer uses HTML controls for selection and inspection. | [konvajs/konva](https://github.com/konvajs/konva) |
| 14 | Blender | Defer. Modeling and rigging would be appropriate for authored assets. The agent graph is generated directly from run data. | [blender/blender](https://github.com/blender/blender) |
| 15 | Three.js | Defer. Browser 3D rendering is available if spatial interaction becomes a product requirement. The current tree and its controls fit a flat graph. | [mrdoob/three.js](https://github.com/mrdoob/three.js) |
| 16 | Godot | Defer. A full game runtime and web export add a separate application engine for surfaces already served by the Sprite’s HTTP process. | [godotengine/godot](https://github.com/godotengine/godot) |
| 17 | Babylon.js | Defer. Its 3D rendering engine, scene tooling, and GUI support are useful for richer worlds. This workspace uses an agent tree and an HTML inspector. | [BabylonJS/Babylon.js](https://github.com/BabylonJS/Babylon.js) |
