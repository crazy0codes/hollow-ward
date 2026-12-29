# Hollow Ward — Validation Report

## Current scope

Hollow Ward is a browser-based first-person horror prototype using Three.js, Rapier, Yuka and Vite. The active feature branch replaces the legacy Backrooms scene with a locally generated St. Agnes hospital. The level has six named zones: Main Reception, Ward A, Ward B, Surgery, B2 Service Access and the ECHO Research Laboratory.

## Implemented in the hospital branch

- The old Backrooms environment loader is bypassed for the playable scene.
- Procedural plaster and tiled-floor textures add stains, scuffs, grout and surface variation.
- The hospital scene includes patient beds, privacy curtains, a nurses' station, ward signage, wall rails, operating-theatre trolley and surgical light, an ECHO research bench and three hiding lockers.
- Three Echo Relays and the ECHO Inversion Receiver remain the main objective loop.
- The Attendant state machine, apparition lunge, flashlight, battery, pause/restart and optional false-home finale remain in the project.
- The title screen, story bible and README now identify St. Agnes as the setting.
- Four interactive hinged fire doors have open/close state and Rapier collision; the browser smoke test checks their toggle.
- The browser smoke test asserts the hospital is active, exercises all three hiding lockers, tests fire-door toggles, and verifies relay/receiver progression.

## Validation status

The feature branch has not yet produced a confirmed passing GitHub Actions run. The container used for this work could not resolve GitHub to clone the repository, so local npm/Chromium execution was unavailable. Do not treat the branch as release-validated until GitHub Actions completes and a human playthrough confirms the scene.

Run these checks in CI or locally:

1. `npm install`
2. `npm run check`
3. `npm run build`
4. `npm run test:browser`

Then manually verify:
- Main Reception to Ward A/Ward B traversal.
- Surgery and B2 access are reachable and do not trap the player.
- All three relays can be activated from normal play.
- All three lockers can be entered and exited safely.
- The Attendant navigates around props and cannot pass through closed walls.
- The ECHO receiver rejects partial activation and starts the finale after all relays.
- The house model and door animation are framed correctly when the optional model is installed.
- Pause, resume, restart, death and finale paths work.

## Optional binary assets

The hospital environment is generated from source and does not require a Backrooms GLB. Optional custom models may be placed in `public/assets/`:
- `modular_kit_horror_house_104_pieces.glb` — false-home finale.
- `the_human_deer.glb` — preferred hunter.
- `Meshy_AI_Character_output.glb` — secondary apparition / alternate hunter.

The asset setup script fetches the pinned CC0 RobotExpressive fallback and optional floor tile. The game should remain playable if the custom models are absent.

## Release verdict

**Hospital conversion implemented in the feature branch; automated and manual validation remain pending.** This is not yet a finished multi-chapter horror game. Recorded voice acting, authored environmental scare sequences, branching endings and a complete end-to-end playthrough remain future work.
