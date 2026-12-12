# Replay Inspector (Beat Saber 1.40.8)

[![Replay Inspector demo video: click to play](docs/media/demo.jpg)](docs/media/demo.mp4)

Records every play in full detail and lets you rewatch it with the tracking data on screen, so you can tell quickly whether a miss was **you**, **tracking**, or **lag**.

Replay Inspector has two parts:

| Part | What it is | Where it goes |
|---|---|---|
| **Mod** `ReplayInspector.dll` | BSIPA plugin. It records every solo or campaign play. | `<Beat Saber>\Plugins\` |
| **Viewer** `ReplayInspectorViewer.exe` | Small local app. It serves a 3D replay page at `http://127.0.0.1:5317` and opens it in your browser. | Any folder |

## How to install

### Requirements

- **Beat Saber 1.40.8** on PC, modded with **BSIPA** and **SiraUtil**. Install both with [BSManager](https://github.com/Zagrios/bs-manager) or [ModAssistant](https://github.com/bsmg/ModAssistant) if you haven't already.
- **SongCore** is optional. With it, the viewer can play a custom map's audio in sync with the replay.
- **Windows 10 or 11 (x64).** The release build of the viewer needs no .NET install.

### 1. Install the mod

1. Download `ReplayInspector.dll` from the [latest release](https://github.com/SolberLight/beat-saber-replay/releases/latest).
2. Copy it into the game's `Plugins` folder:
   - BSManager: `%USERPROFILE%\BSManager\BSInstances\1.40.8\Plugins`
   - Steam: `C:\Program Files (x86)\Steam\steamapps\common\Beat Saber\Plugins`
3. Start the game and play a song. When the song ends, the replay is saved to `<Beat Saber>\UserData\ReplayInspector\Replays`.

### 2. Install the viewer

1. Download `ReplayInspectorViewer-win-x64.zip` from the same release, and extract it to any folder, for example `%USERPROFILE%\tools\BSReplayInspector`.
2. Run `ReplayInspectorViewer.exe`. It opens the replay library in your browser.
   - Windows SmartScreen may warn that the app is unrecognised, because it isn't code-signed. Click **More info → Run anyway**.
   - The viewer finds replays automatically in every BSManager instance and in the default Steam install.
3. If your game is installed somewhere else, point the viewer at its replay folder. Create `ReplayInspectorViewer.json` next to the exe:

   ```json
   { "replayFolders": ["D:\\Games\\Beat Saber\\UserData\\ReplayInspector\\Replays"] }
   ```

   Or start it with `ReplayInspectorViewer.exe --folder "D:\Games\Beat Saber\UserData\ReplayInspector\Replays"`.
4. Optional: pin the exe to Start or create a shortcut for it.

The viewer can stay open while you play. Its library refreshes as new replays are saved.

### Build from source instead

```powershell
./install.ps1                                   # BSManager 1.40.8 instance, default paths
./install.ps1 -BeatSaberDir "D:\Beat Saber"     # other install
```

Requirements:
- .NET 10 SDK.
- SiraUtil and SongCore in the game's `Plugins` folder. The build references both.

The script:
1. Builds the mod and copies it to `Plugins`. Copying while the game runs is fine; the mod loads on the next launch.
2. Publishes the viewer to `%USERPROFILE%\tools\BSReplayInspector` (change it with `-ViewerDir`).
3. Points the viewer at `<Beat Saber>\UserData\ReplayInspector\Replays`.
4. Adds a Start-menu shortcut, **Beat Saber Replay Inspector** (skip it with `-NoShortcut`).

## Use

![The viewer: 3D replay, issue list with verdicts, and timeline lanes](docs/media/screenshot.jpg)

1. Play normally. A replay is saved when the song ends, when you fail, and (by default) when you quit or restart from the pause menu. Each file is a few MB for a 3-minute song.
2. Open the viewer. The library lists your plays, newest first, with counts of misses, bad cuts, bombs and walls. It refreshes while you play.
3. Open a replay. The **Issues** list shows every miss, bad cut, bomb hit and wall hit. Each one has a verdict and the reason for it:
   - **Tracking**: between 300 ms before and 100 ms after the note, the runtime reported tracking lost for that hand, the controller froze in place, it teleported 15 cm or more in one frame, or it rotation-snapped. Not your fault.
   - **Lag**: a frame hitch of 35 ms or more happened right before the note.
   - **Player**: tracking looked clean. The reason says what went wrong, for example:
     - "Right blade went through the hitbox, but the swing was 100° off the arrow, so it didn't count";
     - "Right blade missed the hitbox by 24 cm (15 cm too far left, 17 cm too low)";
     - "Hit with the left saber (wrong color)" or "too slow".
   - **Unclear**: weaker evidence. Examples are small jumps (10–15 cm) near the note, a glitch slightly earlier, or a blade that went through the hitbox at a valid angle with no cut. The player-side reason is still shown first.
4. Click an issue, or press **N**. The replay jumps there and plays the moment in slow motion. The scene shows:
   - your sabers and head;
   - the missed block with the game's real hitbox drawn as a dashed box, plus a line from the hitbox to the closest blade point, labelled in cm;
   - tracking paths around each hand, coloured where tracking was bad.

### Timeline

| Lane | What it shows |
|---|---|
| Notes | Every note, plus a verdict-coloured marker per issue: ✕ miss, ◆ bad cut, ● bomb, ■ wall. |
| Cut score | Score of each cut. |
| Energy | Energy bar over the song. |
| Left / Right / Head | Tracking anomalies: lost, frozen, jump, rotation snap. |
| Frame time | Hitches. |

Wheel zooms, drag seeks, and clicking a marker opens that issue.

**Keys:**

| Key | Action |
|---|---|
| Space | Play / pause |
| N / P | Next / previous issue |
| R | Replay the selected issue |
| ← / → | Seek 1 s (Shift: 5 s) |
| , / . | Step one frame |
| + / − | Playback speed |
| 1–5 | Camera: behind, headset, side, top, free |
| T | Tracking paths |
| M | Audio |
| ? | Help |

The song's audio plays in sync when the map folder still exists, for both custom and WIP levels. Replays can also be dragged onto the page or shared as `.bsri` files.

## What is recorded

**Every rendered frame:**
- song time and frame time (dt);
- head pose, and both sabers' blade bottom, tip and rotation;
- per-device tracking state (present, tracked, position/rotation valid) from Unity XR, with an Input System fallback;
- whether the head is inside a wall.

**Notes and walls:**
- Every note's position and rotation while it is in flight, including the exact pose at cut time.
- Every wall's pose and size.

**Note data:**
- Note metadata: time, lane, layer, colour, direction, angle offset, and note/scoring type (so chain links and arc heads are distinguished).
- For each cut: speed / direction / saber OK flags, saber speed and direction, cut point and normal, angle and distance to center, time deviation, and the full score breakdown.

**Other events:**
- Misses, bomb hits and wall hits.
- Energy, score and combo over time.
- Pauses, how the play ended, practice start and speed.

**Level info:**
- Level, difficulty, modifiers, player settings and colours.

Nothing is sent anywhere. The viewer only listens on `127.0.0.1`.

## Settings

**Mod:** `<Beat Saber>\UserData\ReplayInspector.json`. The file is created on first launch.

| Key | Default | |
|---|---|---|
| `Enabled` | `true` | Master switch |
| `SaveIncompletePlays` | `true` | Keep plays you quit or restarted |
| `MinimumSecondsPlayed` | `5` | Shorter plays are discarded |
| `MaxReplaysToKeep` | `200` | Oldest replays are deleted beyond this; `0` keeps all |
| `ReplayFolder` | `""` | Empty means `UserData\ReplayInspector\Replays` |
| `RecordWalls` | `true` | |

**Viewer:** `ReplayInspectorViewer.json` next to the exe, with keys `replayFolders`, `port` and `openBrowser`.
- Command-line flags: `--folder <dir>` (repeatable), `--port <n>` and `--no-browser`.
- Starting the viewer again while it is running just opens the browser.

## How the tracking checks work

The checks run in the browser, in `wwwroot/js/analysis.js`.

| Check | How it is detected |
|---|---|
| Lost | The runtime said the device was not tracked, or its position or rotation was not valid. A device that reports "lost" on more than 60% of frames is treated as not reporting this, so its flag is ignored. |
| Frozen | Position identical (< 1 µm) for at least 4 frames. If rotation keeps changing while frozen, it is labelled "optical tracking lost, IMU only". This is the typical inside-out failure when a hand leaves the camera view. |
| Jump | The controller's tracked point moves off a constant-velocity prediction by over 4 cm with an acceleration over ~150 g, which a hand can't do (head: 3 cm). See the notes below. |
| Rotation snap | More than 20° in one frame, faster than 4000°/s. |
| Hitch | A frame time above 1.8× the median. |

Notes on jumps:
- **Measured at the tracked point, not the blade bottom.** The saber's blade starts about 15 cm in front of the controller's tracked point. During a fast wrist flick, the blade bottom swings around the controller and would look like a jump. In the first real replay, half of the raw flags were exactly that.
- **That point is estimated per replay**, as the fixed offset that makes each controller's motion smoothest. Info → *Tracked point* shows it.
- **Jumps under 15 cm count only as weak evidence** and are drawn faint on the timeline.

A miss gets the **Tracking** verdict when any of these hits the relevant hand (or the head) between 300 ms before and 100 ms after the note's time. Thresholds are in `DEFAULTS` at the top of `analysis.js`.

### How misses are explained

Beat Saber doesn't cut against the visible cube. It uses a hitbox that is much larger and reaches toward you.

- **Size:** about 0.8 m wide, 0.5 m tall and 1.1 m deep, centred 30 cm in front of the cube. It is fitted to 876 clean cuts from a real 1.40.8 replay; 98% touch it. The values are in `HITBOX` in `analysis.js`.
- **Only good cuts count:** this hitbox registers a cut only with the right colour, a direction within 60° of the arrow (strict angles: 40°) and a blade speed over 2 m/s. A bad swing must hit the small box around the cube itself.
- **Swing in the wrong direction:** a swing can go straight through the hitbox and still produce a miss. That's the most common cause in practice.

For each miss, the viewer sweeps both blades between frames against this hitbox and reports one of these:
- the blade went through it, and why it didn't count (direction off by N°, or too slow);
- how far the blade missed it: left/right/high/low, and too early/late for depth;
- that the other saber went through instead.

## Limitations

- **Tested in one real session so far:** a full Expert song (194 s, 120 Hz) recorded, saved and analysed correctly.
  - Each saved play logs a `Saved replay (... frames ...)` line in `Logs\_latest.log`.
  - Score, energy, combo, pause and level-end data are optional; if one isn't found, recording continues without it.
  - Any error is logged as `Could not start recording`, `Recording stopped after an error` or `Writing replay failed`. If a recording error happens mid-song, the frames recorded up to that point are still saved.
- **The runtime doesn't flag tracking loss:** on SteamVR over Steam Link, every device reported "tracked, position and rotation valid" on every frame of a real song. Tracking problems show up only as jumps or frozen poses in the movement itself, so the detection relies on that. The `LOST` flag is still recorded for runtimes that report it.
- **Not recorded:** multiplayer and the tutorial.
- **Limited drawing:**
  - Arcs (sliders) are not drawn.
  - 360/90° maps play with a fixed camera.
  - Noodle/Chroma custom animations show the recorded positions, which are correct, but no custom geometry.

## Uninstall

1. Delete `<Beat Saber>\Plugins\ReplayInspector.dll`, and optionally `UserData\ReplayInspector*` (your settings and saved replays).
2. Delete the viewer's folder (`%USERPROFILE%\tools\BSReplayInspector` if you used `install.ps1`).
3. Delete the Start-menu shortcut, if you created one.

## License

MIT. See [LICENSE](LICENSE). The bundled three.js is also MIT; see `src/ReplayViewer/wwwroot/vendor/LICENSE-three.txt`.

## Development

```powershell
dotnet build src/ReplayInspector -c Release      # mod (net472, references the game install)
dotnet run --project src/ReplayViewer -- --folder test-output
node tools/make-test-replay.mjs                    # writes test-output/synthetic.bsri with scripted glitches
node tools/test-analysis.mjs                       # checks the verdicts on it
node tools/inspect-replay.mjs <file.bsri>          # text summary of a real replay: flags, glitches, verdicts
dotnet run --project tests/FormatRoundTrip -- test-output/roundtrip.bsri  # C# writer...
node tools/test-format.mjs test-output/roundtrip.bsri                       # ...read back by the JS decoder
```

### File format: `.bsri`

The whole file is gzip-compressed. Inside it:
1. `"BSRI"`, then `u32 version`, then `u32 headerLength`.
2. The header JSON (level info, notes, cuts, misses, events), zero-padded to 4 bytes.
3. Three little-endian `float32` blocks:
   - frames: 31 floats each;
   - note samples: 9 floats each;
   - wall samples: 10 floats each.

The block lengths are in the header. See `src/ReplayInspector/Recording/ReplayRecorder.cs` and `wwwroot/js/model.js`.
