# Hollow Ward

A first-person browser horror prototype set inside St. Agnes, a decaying hospital abandoned after the ECHO Project. Explore six connected hospital zones, synchronize three Echo Relays, evade the Attendant, and reach the inversion receiver before the hospital learns your voice.

## Run locally

Requires Node.js 20.19+ or 22.12+ and npm.

    npm install
    npm run dev

Open the Vite URL (normally http://localhost:5173). The dev server and production build attempt to fetch the pinned CC0 fallback hunter and a floor-tile prop. Optional user-supplied GLBs should be copied into public/assets/ as described below.

Useful checks: npm run check, npm run build, npm run preview, and npm run test:browser.

## Controls

| Input | Action |
|---|---|
| W A S D | Walk |
| Mouse | Look around; click Start to lock the pointer |
| Shift | Sprint; the hunter is more likely to notice |
| F | Toggle flashlight |
| E | Synchronize a relay or activate the receiver |
| Esc | Pause and release pointer lock |

## Current gameplay loop

Explore the connected hospital zones: Main Reception, Ward A, Ward B, Surgery, the B2 service access, and the ECHO Research Laboratory. Find three Echo Relays. Synchronizing a relay changes its lights, raises threat, and updates the anomaly's awareness. After all three relays are live, the hunter becomes aggressive. Return to the ECHO Inversion Receiver and interact with it. The receiver triggers a short finale in which the modular house's front-door animation is intended to play. The final message reveals that Subject 09 has been copied and that the entity knows the player's home.

No keys are required. Progress is made by interacting with the environment and escalating the entity, not by collecting items and opening a door.

## Optional 3D assets

The hospital environment is generated locally from reusable Three.js geometry and procedural worn-plaster / tiled-floor textures. It no longer depends on the old Backrooms GLB.

Optional models:
- `public/assets/modular_kit_horror_house_104_pieces.glb` — false-home finale; expected to include a Front door open animation.
- `public/assets/the_human_deer.glb` — preferred Attendant model.
- `public/assets/Meshy_AI_Character_output.glb` — secondary apparition and alternate hunter.
- `public/assets/RobotExpressive.glb` — CC0 fallback hunter fetched by the asset setup script.
- `public/assets/corridor-floor-tile.glb` — optional CC0 floor dressing.

Four interactive hinged fire doors separate the main hospital thresholds. Players can open or close them with E; closed doors use Rapier collision. The game must remain playable without user-supplied models; the procedural hospital and fallback hunter are used when optional assets are absent.

## Architecture

- Three.js — level scene, first-person controls, GLB loading and animation, fog, lighting and Web Audio.
- Rapier — player movement and collision against the authored hospital geometry.
- Yuka — hunter path-search over the hospital's authored walkable grid.
- Vite — development server and production build.

## Validation

Run `npm run check`, `npm run build`, and `npm run test:browser`. The feature branch smoke test checks the hospital scene, player movement, hunter movement and hiding interaction. The hospital conversion has not yet received a confirmed passing CI run or a full manual playthrough; see GAME_VALIDATION.md before treating it as release-ready.

The full multi-chapter story remains a design direction, not completed gameplay. See GAME_SCRIPT.md and GAME_VALIDATION.md.
