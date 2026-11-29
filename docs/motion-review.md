# Motion and rendering decisions

Axis Agent draws its agent tree from the run journal. The homepage renders a compact branching tree with Canvas 2D and HTML labels. Studio pairs SVG curves with interactive HTML cards and uses Motion for spring interpolation and activity-row transitions. Run Review presents the published output and evidence with standard HTML controls.

## Deployment and rendering

| Surface | Data and rendering |
| --- | --- |
| Home at `/` | Plays a short preview of the recorded run, with pause and replay controls. The tree grows at recorded delegations, and directional pulses trace child assignments and results. Active runs follow server-sent events. The compact layout shows fewer nodes per level on narrow screens. |
| Studio at `/studio` | Loads a snapshot from `/api/studio` and follows `/api/studio/events`. Replay sits above the tree. It compresses recorded gaps and gives delegation, returned work, and verification time to register. Studio retains the event order and recorded timestamps for inspection. Curves and cards move together, and the tree can be fitted or zoomed. |
| Run Review at `/review` | Reads the owner-published record from `/api/review`. The browser renders the inspectable agent tree, evidence, and downloadable files with standard HTML controls. |

The HTTP listener defaults to port 8080 and serves the pages, snapshots, event stream, and Studio composer. The composer accepts an access code or an existing signed browser session to start a private run. That session scopes the run's snapshots and event stream. The operator API uses loopback port 8081 and bearer authentication for run management and publication. The public feed shows a projection of the explicitly enabled SDK example. The journal lives in SQLite, and local inference uses Ollama on the Sprite’s loopback interface.

The Node package pins Motion, and the application serves its browser build from the same origin. The current UI has no video renderer, GIF encoder, or 3D engine dependency. The browser draws from the event records, so playback controls and evidence remain tied to the real run.

The Hacksgiving rules call for an agent running on a Sprite and using at least one Sprites connector. AutoAgents runs the coordinator, workers, inference, and GitHub connector calls on the same Sprite. Its HTTP service delivers the interface and telemetry, and each viewer’s browser renders its own graphics. [Hacksgiving rules](https://fly.io/hacksgiving/) · [Sprites services](https://docs.fly.io/sprites/concepts/services/)

## Accessibility

- **Home.** The visible playback control is keyboard-accessible. A parallel HTML list exposes agent names, statuses, and parent assignments to screen readers.
- **Studio.** Focusable cards, the activity list, inspector tabs, and timeline let viewers inspect individual events at their own pace. Text labels identify agent phases alongside color.
- **Reduced motion.** Home skips automatic replay when the device requests reduced motion. Graph changes apply directly and skip animated pulses. Agent states, events, and evidence stay available on both pages.

## Reviewed projects

| # | Project | Decision | Primary source |
| --- | --- | --- | --- |
| 1 | Remotion Skills | Defer. The skills guide agents authoring and rendering React video projects. Studio renders run data and interaction in the browser. | [remotion-dev/skills](https://github.com/remotion-dev/skills) |
| 2 | Motion Canvas | Defer. Its TypeScript scenes and editor suit scripted vector explainers. The agent topology and sequence here come from the run journal. | [motion-canvas/motion-canvas](https://github.com/motion-canvas/motion-canvas) |
| 3 | Motion | Adopt for Studio springs and activity-row transitions. Its browser animation API fits the HTML controls and lets the graph share interpolated positions between cards and SVG edges. | [motiondivision/motion](https://github.com/motiondivision/motion) |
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
