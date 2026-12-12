using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.XR;
using Zenject;

namespace ReplayInspector.Recording
{
    /// <summary>
    /// Lives in the player container for one play. Records everything needed to rebuild the play
    /// in the viewer, then writes a .bsri file on a background thread when the level is torn down.
    /// </summary>
    internal sealed class ReplayRecorder : IInitializable, ILateTickable, IDisposable
    {
        // Frame layout (float32 each):
        //  0 songTime | 1 frame dt (unscaled) | 2-4 head pos | 5-8 head rot
        //  9-11 L blade bottom | 12-14 L blade top | 15-18 L rot
        //  19-21 R blade bottom | 22-24 R blade top | 25-28 R rot
        //  29 flags (TrackingStateReader bits, + bit 21 head in wall) | 30 realtime since first frame
        internal const int FrameStride = 31;
        // Note sample: note index, songTime, pos xyz, rot xyzw
        internal const int NoteSampleStride = 9;
        // Wall sample: wall index, songTime, pos xyz, rot xyzw, length
        internal const int WallSampleStride = 10;
        internal const int HeadInWallBit = 1 << 21;

        [Inject] private readonly AudioTimeSyncController _audio = null;
        [Inject] private readonly BeatmapObjectManager _objects = null;
        [Inject] private readonly SaberManager _sabers = null;
        [Inject] private readonly GameplayCoreSceneSetupData _setup = null;
        [InjectOptional] private readonly PlayerTransforms _player = null;
        [InjectOptional] private readonly IScoreController _score = null;
        [InjectOptional] private readonly IComboController _combo = null;
        [InjectOptional] private readonly IGameEnergyCounter _energy = null;
        [InjectOptional] private readonly PauseController _pause = null;
        [InjectOptional] private readonly PauseMenuManager _pauseMenu = null;
        [InjectOptional] private readonly ILevelEndActions _levelEnd = null;
        [InjectOptional] private readonly PlayerHeadAndObstacleInteraction _headObstacle = null;
        [InjectOptional] private readonly VariableMovementDataProvider _movement = null;

        private sealed class NoteInfo
        {
            public int Index;
            public NoteData Data;
            public float Spawn, JumpStart = float.NaN, Despawn = float.NaN;
            public bool Jumping;
            public string Result = "none";
            public CutRecord Cut;
        }

        private sealed class WallInfo
        {
            public int Index;
            public ObstacleData Data;
            public float Width, Height, Spawn, Despawn = float.NaN;
            public bool Hit;
        }

        private sealed class CutRecord
        {
            public float T;
            public int Note;
            public int Saber;
            public bool SpeedOK, DirOK, SaberOK, TooSoon;
            public float Speed, Angle, Dist, DirDev, TimeDev;
            public Vector3 Dir, Point, Normal, NotePos;
            public Quaternion NoteRot;
            public bool Scored;
            public int Before, After, Acc, Total, Max, Mult;
            public float BeforeRating, AfterRating;
        }

        private readonly TrackingStateReader _tracking = new TrackingStateReader();
        private readonly FloatBuffer _frames = new FloatBuffer(FrameStride * 120 * 60 * 4);
        private readonly FloatBuffer _noteSamples = new FloatBuffer(1 << 20);
        private readonly FloatBuffer _wallSamples = new FloatBuffer(1 << 14);

        private readonly Dictionary<NoteController, NoteInfo> _activeNotes = new Dictionary<NoteController, NoteInfo>();
        private readonly Dictionary<NoteData, NoteInfo> _notesByData = new Dictionary<NoteData, NoteInfo>();
        private readonly List<NoteInfo> _notes = new List<NoteInfo>(2048);
        private readonly Dictionary<ObstacleController, WallInfo> _activeWalls = new Dictionary<ObstacleController, WallInfo>();
        private readonly List<WallInfo> _walls = new List<WallInfo>(256);
        private readonly List<CutRecord> _cuts = new List<CutRecord>(2048);
        private readonly List<(float t, int note, Vector3 pos, Quaternion rot)> _misses = new List<(float, int, Vector3, Quaternion)>();
        private readonly List<(float t, int wall)> _wallHits = new List<(float, int)>();
        private readonly List<(float t, float v)> _energyEvents = new List<(float, float)>(2048);
        private readonly List<(float t, int v)> _scoreEvents = new List<(float, int)>(2048);
        private readonly List<(float t, int v)> _comboEvents = new List<(float, int)>(2048);
        private readonly List<(float t, float real, string type)> _pauses = new List<(float, float, string)>();

        private int _frameCount;
        private float _firstSongTime, _lastSongTime, _realStart;
        private float _jumpDistance = float.NaN, _jumpDuration = float.NaN, _njs = float.NaN, _timeScale = 1f;
        private float _energyZeroTime = float.NaN;
        private int _lastScore, _maxCombo, _lastCombo;
        private float _lastEnergy = float.NaN;
        private string _endState;
        private bool _failed, _disposed;
        private DateTime _startedAt;
        private string _levelFolder;
        private string _xrLoader;

        public void Initialize()
        {
            _startedAt = DateTime.Now;
            try
            {
                _objects.noteWasSpawnedEvent += OnNoteSpawned;
                _objects.noteDidStartJumpEvent += OnNoteStartJump;
                _objects.noteWasDespawnedEvent += OnNoteDespawned;
                _objects.noteWasCutEvent += OnNoteCut;
                _objects.noteWasMissedEvent += OnNoteMissed;
                if (Plugin.Config.RecordWalls)
                {
                    _objects.obstacleWasSpawnedEvent += OnWallSpawned;
                    _objects.obstacleWasDespawnedEvent += OnWallDespawned;
                }
                if (_headObstacle != null) _headObstacle.headDidEnterObstacleEvent += OnHeadEnteredWall;
                if (_score != null) { _score.scoringForNoteFinishedEvent += OnScoringFinished; _score.scoreDidChangeEvent += OnScoreChanged; }
                if (_combo != null) _combo.comboDidChangeEvent += OnComboChanged;
                if (_energy != null) { _energy.gameEnergyDidChangeEvent += OnEnergyChanged; _energy.gameEnergyDidReach0Event += OnEnergyZero; }
                if (_pause != null) { _pause.didPauseEvent += OnPaused; _pause.didResumeEvent += OnResumed; }
                if (_pauseMenu != null) { _pauseMenu.didPressMenuButtonEvent += OnQuit; _pauseMenu.didPressRestartButtonEvent += OnRestart; }
                if (_levelEnd != null) { _levelEnd.levelFinishedEvent += OnLevelCleared; _levelEnd.levelFailedEvent += OnLevelFailed; }

                _levelFolder = FindLevelFolderSafe(_setup.beatmapLevel?.levelID);
                try { _xrLoader = XRSettings.loadedDeviceName; } catch { /* not important */ }

                Plugin.Log.Debug($"Recording '{_setup.beatmapLevel?.songName}' (player transforms: {_player != null}, score: {_score != null}, energy: {_energy != null}, pause: {_pause != null}, level end: {_levelEnd != null})");
            }
            catch (Exception ex)
            {
                _failed = true;
                Plugin.Log.Error($"Could not start recording: {ex}");
            }
        }

        // ---------------------------------------------------------------- per frame

        public void LateTick()
        {
            if (_failed || _disposed) return;
            try { RecordFrame(); }
            catch (Exception ex)
            {
                _failed = true;
                Plugin.Log.Error($"Recording stopped after an error: {ex}");
            }
        }

        private void RecordFrame()
        {
            if (_audio.state != AudioTimeSyncController.State.Playing) return;
            float t = _audio.songTime;
            if (_frameCount > 0 && t <= _lastSongTime) return;

            if (_frameCount == 0)
            {
                _firstSongTime = t;
                _realStart = Time.realtimeSinceStartup;
                _timeScale = _audio.timeScale;
            }
            if (_movement != null && (_frameCount == 0 || _movement.wasUpdatedThisFrame))
            {
                _jumpDistance = _movement.jumpDistance;
                _jumpDuration = _movement.jumpDuration;
                _njs = _movement.noteJumpSpeed;
            }
            _lastSongTime = t;

            Vector3 headPos;
            Quaternion headRot;
            if (_player != null)
            {
                headPos = _player.headWorldPos;
                headRot = _player.headWorldRot;
            }
            else
            {
                var cam = Camera.main;
                headPos = cam != null ? cam.transform.position : Vector3.zero;
                headRot = cam != null ? cam.transform.rotation : Quaternion.identity;
            }

            _frames.Add(t);
            _frames.Add(Time.unscaledDeltaTime);
            _frames.Add(headPos);
            _frames.Add(headRot);
            AddSaber(_sabers.leftSaber);
            AddSaber(_sabers.rightSaber);
            int flags = _tracking.Read();
            if (_headObstacle != null && _headObstacle.playerHeadIsInObstacle) flags |= HeadInWallBit;
            _frames.Add(flags);
            _frames.Add(Time.realtimeSinceStartup - _realStart);
            _frameCount++;

            foreach (var kv in _activeNotes)
            {
                var nc = kv.Key;
                if (nc == null) continue;
                var tr = nc.noteTransform;
                if (tr == null) continue;
                Vector3 p = tr.position;
                // Skip the fast fly-in from ~100 m; keep everything once the jump started or the note is close.
                if (!kv.Value.Jumping && (p - headPos).sqrMagnitude > 40f * 40f) continue;
                _noteSamples.Add(kv.Value.Index);
                _noteSamples.Add(t);
                _noteSamples.Add(p);
                _noteSamples.Add(tr.rotation);
            }

            foreach (var kv in _activeWalls)
            {
                var oc = kv.Key;
                if (oc == null) continue;
                var tr = oc.transform;
                Vector3 p = tr.position;
                if ((p - headPos).sqrMagnitude > 80f * 80f) continue;
                _wallSamples.Add(kv.Value.Index);
                _wallSamples.Add(t);
                _wallSamples.Add(p);
                _wallSamples.Add(tr.rotation);
                _wallSamples.Add(oc.length);
            }
        }

        private void AddSaber(Saber saber)
        {
            if (saber == null)
            {
                for (int i = 0; i < 10; i++) _frames.Add(float.NaN);
                return;
            }
            _frames.Add(saber.saberBladeBottomPos);
            _frames.Add(saber.saberBladeTopPos);
            _frames.Add(saber.transform.rotation);
        }

        // ---------------------------------------------------------------- events

        private float Now => _audio != null ? _audio.songTime : 0f;

        private void OnNoteSpawned(NoteController nc)
        {
            if (nc == null || nc.noteData == null) return;
            var info = new NoteInfo { Index = _notes.Count, Data = nc.noteData, Spawn = Now };
            _notes.Add(info);
            _activeNotes[nc] = info;
            _notesByData[nc.noteData] = info;
        }

        private void OnNoteStartJump(NoteController nc)
        {
            if (nc != null && _activeNotes.TryGetValue(nc, out var info))
            {
                info.Jumping = true;
                info.JumpStart = Now;
            }
        }

        private void OnNoteDespawned(NoteController nc)
        {
            if (nc != null && _activeNotes.TryGetValue(nc, out var info))
            {
                info.Despawn = Now;
                _activeNotes.Remove(nc);
            }
        }

        private void OnNoteCut(NoteController nc, in NoteCutInfo ci)
        {
            if (nc == null || !_activeNotes.TryGetValue(nc, out var info)) return;
            bool bomb = ci.noteData != null && ci.noteData.gameplayType == NoteData.GameplayType.Bomb;
            var cut = new CutRecord
            {
                T = Now,
                Note = info.Index,
                Saber = (int)ci.saberType,
                SpeedOK = ci.speedOK,
                DirOK = ci.directionOK,
                SaberOK = ci.saberTypeOK,
                TooSoon = ci.wasCutTooSoon,
                Speed = ci.saberSpeed,
                Dir = ci.saberDir,
                Point = ci.cutPoint,
                Normal = ci.cutNormal,
                Angle = ci.cutAngle,
                Dist = ci.cutDistanceToCenter,
                DirDev = ci.cutDirDeviation,
                TimeDev = ci.timeDeviation,
                NotePos = ci.notePosition,
                NoteRot = ci.noteRotation,
            };
            _cuts.Add(cut);
            info.Cut = cut;
            info.Result = bomb ? "bomb" : (ci.allIsOK ? "good" : "bad");

            // Exact pose at the moment of the cut, so the viewer does not have to interpolate it.
            _noteSamples.Add(info.Index);
            _noteSamples.Add(cut.T);
            _noteSamples.Add(ci.notePosition);
            _noteSamples.Add(ci.noteRotation);
        }

        private void OnNoteMissed(NoteController nc)
        {
            if (nc == null || !_activeNotes.TryGetValue(nc, out var info)) return;
            bool bomb = info.Data.gameplayType == NoteData.GameplayType.Bomb;
            info.Result = bomb ? "avoided" : "miss";
            if (!bomb)
            {
                var tr = nc.noteTransform;
                _misses.Add((Now, info.Index, tr != null ? tr.position : Vector3.zero, tr != null ? tr.rotation : Quaternion.identity));
            }
        }

        private void OnScoringFinished(ScoringElement se)
        {
            if (se?.noteData == null || !_notesByData.TryGetValue(se.noteData, out var info) || info.Cut == null) return;
            var cut = info.Cut;
            cut.Mult = se.multiplier;
            if (se is GoodCutScoringElement good && good.cutScoreBuffer != null)
            {
                var b = good.cutScoreBuffer;
                cut.Scored = true;
                cut.Before = b.beforeCutScore;
                cut.After = b.afterCutScore;
                cut.Acc = b.centerDistanceCutScore;
                cut.Total = b.cutScore;
                cut.Max = b.maxPossibleCutScore;
                cut.BeforeRating = b.beforeCutSwingRating;
                cut.AfterRating = b.afterCutSwingRating;
            }
        }

        private void OnWallSpawned(ObstacleController oc)
        {
            if (oc == null || oc.obstacleData == null) return;
            var info = new WallInfo { Index = _walls.Count, Data = oc.obstacleData, Width = oc.width, Height = oc.height, Spawn = Now };
            _walls.Add(info);
            _activeWalls[oc] = info;
        }

        private void OnWallDespawned(ObstacleController oc)
        {
            if (oc != null && _activeWalls.TryGetValue(oc, out var info))
            {
                info.Despawn = Now;
                _activeWalls.Remove(oc);
            }
        }

        private void OnHeadEnteredWall(ObstacleController oc)
        {
            int index = -1;
            if (oc != null && _activeWalls.TryGetValue(oc, out var info)) { info.Hit = true; index = info.Index; }
            _wallHits.Add((Now, index));
        }

        private void OnScoreChanged(int multiplied, int modified)
        {
            _lastScore = modified;
            _scoreEvents.Add((Now, modified));
        }

        private void OnComboChanged(int combo)
        {
            _lastCombo = combo;
            if (combo > _maxCombo) _maxCombo = combo;
            _comboEvents.Add((Now, combo));
        }

        private void OnEnergyChanged(float energy)
        {
            _lastEnergy = energy;
            _energyEvents.Add((Now, energy));
        }

        private void OnEnergyZero()
        {
            if (float.IsNaN(_energyZeroTime)) _energyZeroTime = Now;
        }

        private void OnPaused() => _pauses.Add((Now, Time.realtimeSinceStartup - _realStart, "pause"));
        private void OnResumed() => _pauses.Add((Now, Time.realtimeSinceStartup - _realStart, "resume"));
        private void OnQuit() { if (_endState == null) _endState = "quit"; }
        private void OnRestart() { if (_endState == null) _endState = "restart"; }
        private void OnLevelCleared() { if (_endState == null) _endState = "cleared"; }
        private void OnLevelFailed() { if (_endState == null) _endState = "failed"; }

        // ---------------------------------------------------------------- teardown + save

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { Unsubscribe(); } catch (Exception ex) { Plugin.Log.Debug($"Unsubscribe: {ex.Message}"); }
            try { Save(); } catch (Exception ex) { Plugin.Log.Error($"Could not save replay: {ex}"); }
        }

        private void Unsubscribe()
        {
            if (_objects != null)
            {
                _objects.noteWasSpawnedEvent -= OnNoteSpawned;
                _objects.noteDidStartJumpEvent -= OnNoteStartJump;
                _objects.noteWasDespawnedEvent -= OnNoteDespawned;
                _objects.noteWasCutEvent -= OnNoteCut;
                _objects.noteWasMissedEvent -= OnNoteMissed;
                _objects.obstacleWasSpawnedEvent -= OnWallSpawned;
                _objects.obstacleWasDespawnedEvent -= OnWallDespawned;
            }
            if (_headObstacle != null) _headObstacle.headDidEnterObstacleEvent -= OnHeadEnteredWall;
            if (_score != null) { _score.scoringForNoteFinishedEvent -= OnScoringFinished; _score.scoreDidChangeEvent -= OnScoreChanged; }
            if (_combo != null) _combo.comboDidChangeEvent -= OnComboChanged;
            if (_energy != null) { _energy.gameEnergyDidChangeEvent -= OnEnergyChanged; _energy.gameEnergyDidReach0Event -= OnEnergyZero; }
            if (_pause != null) { _pause.didPauseEvent -= OnPaused; _pause.didResumeEvent -= OnResumed; }
            if (_pauseMenu != null) { _pauseMenu.didPressMenuButtonEvent -= OnQuit; _pauseMenu.didPressRestartButtonEvent -= OnRestart; }
            if (_levelEnd != null) { _levelEnd.levelFinishedEvent -= OnLevelCleared; _levelEnd.levelFailedEvent -= OnLevelFailed; }
        }

        private void Save()
        {
            if (_frameCount < 2)
            {
                Plugin.Log.Debug("Nothing recorded (level never started playing).");
                return;
            }

            string end = _endState ?? "unknown";
            float played = _lastSongTime - _firstSongTime;
            bool complete = end == "cleared" || end == "failed";
            var cfg = Plugin.Config;
            if (!complete && !cfg.SaveIncompletePlays)
            {
                Plugin.Log.Info($"Not saving incomplete play ({end}).");
                return;
            }
            if (played < cfg.MinimumSecondsPlayed)
            {
                Plugin.Log.Info($"Not saving play shorter than {cfg.MinimumSecondsPlayed}s ({played:0.0}s, {end}).");
                return;
            }

            var level = _setup.beatmapLevel;
            var key = _setup.beatmapKey;
            string characteristic = key.beatmapCharacteristic != null ? key.beatmapCharacteristic.serializedName : "Unknown";
            string difficulty = key.difficulty.ToString();
            string header = BuildHeader(end);
            string path = ReplayPaths.NewReplayPath(_startedAt, level?.songName, characteristic, difficulty);
            var sections = new List<FloatBuffer> { _frames, _noteSamples, _wallSamples };
            int keep = cfg.MaxReplaysToKeep;
            int frames = _frameCount;

            Task.Run(() =>
            {
                try
                {
                    var sw = System.Diagnostics.Stopwatch.StartNew();
                    ReplayFile.Write(path, header, sections);
                    Plugin.Log.Info($"Saved replay ({frames} frames, {played:0.0}s, {end}) in {sw.ElapsedMilliseconds} ms: {path}");
                    ReplayPaths.Cleanup(keep);
                }
                catch (Exception ex)
                {
                    Plugin.Log.Error($"Writing replay failed: {ex}");
                }
            });
        }

        private string BuildHeader(string end)
        {
            var level = _setup.beatmapLevel;
            var key = _setup.beatmapKey;
            var basic = _setup.beatmapBasicData;
            var mods = _setup.gameplayModifiers;
            var player = _setup.playerSpecificSettings;
            var practice = _setup.practiceSettings;
            var colors = _setup.colorScheme;

            var w = new JsonWriter();
            w.BeginObject();
            w.Prop("format", "BSRI").Prop("version", ReplayFile.FormatVersion);
            w.Prop("modVersion", Plugin.Version).Prop("gameVersion", Application.version);
            w.Prop("recordedAt", _startedAt.ToString("o"));

            w.Name("level").BeginObject();
            w.Prop("id", level?.levelID);
            w.Prop("hash", LevelHash(level?.levelID));
            w.Prop("name", level?.songName);
            w.Prop("subName", level?.songSubName);
            w.Prop("author", level?.songAuthorName);
            w.Name("mappers").BeginArray();
            if (level?.allMappers != null) foreach (var m in level.allMappers) w.Value(m);
            w.EndArray();
            w.Prop("bpm", level?.beatsPerMinute ?? 0f);
            w.Prop("duration", level?.songDuration ?? 0f);
            w.Prop("songTimeOffset", _audio != null ? _audio.songTimeOffset : 0f);
            w.Prop("folder", _levelFolder);
            w.EndObject();

            w.Name("difficulty").BeginObject();
            w.Prop("characteristic", key.beatmapCharacteristic != null ? key.beatmapCharacteristic.serializedName : null);
            w.Prop("difficulty", key.difficulty.ToString());
            w.Prop("njs", basic?.noteJumpMovementSpeed ?? 0f);
            w.Prop("noteJumpStartBeatOffset", basic?.noteJumpStartBeatOffset ?? 0f);
            w.Prop("effectiveNjs", _njs);
            w.Prop("jumpDistance", _jumpDistance);
            w.Prop("jumpDuration", _jumpDuration);
            w.Prop("notesCount", basic?.notesCount ?? 0);
            w.Prop("bombsCount", basic?.bombsCount ?? 0);
            w.Prop("obstaclesCount", basic?.obstaclesCount ?? 0);
            w.EndObject();

            w.Name("modifiers").BeginObject();
            if (mods != null)
            {
                w.Prop("songSpeed", mods.songSpeed.ToString());
                w.Prop("songSpeedMul", mods.songSpeedMul);
                w.Prop("energyType", mods.energyType.ToString());
                w.Prop("noFail", mods.noFailOn0Energy);
                w.Prop("instaFail", mods.instaFail);
                w.Prop("failOnSaberClash", mods.failOnSaberClash);
                w.Prop("obstacles", mods.enabledObstacleType.ToString());
                w.Prop("noBombs", mods.noBombs);
                w.Prop("fastNotes", mods.fastNotes);
                w.Prop("strictAngles", mods.strictAngles);
                w.Prop("disappearingArrows", mods.disappearingArrows);
                w.Prop("ghostNotes", mods.ghostNotes);
                w.Prop("noArrows", mods.noArrows);
                w.Prop("proMode", mods.proMode);
                w.Prop("zenMode", mods.zenMode);
                w.Prop("smallCubes", mods.smallCubes);
                w.Prop("cutAngleTolerance", mods.cutAngleTolerance);
                w.Prop("notesUniformScale", mods.notesUniformScale);
            }
            w.EndObject();

            w.Name("player").BeginObject();
            if (player != null)
            {
                w.Prop("leftHanded", player.leftHanded);
                w.Prop("playerHeight", player.playerHeight);
                w.Prop("automaticPlayerHeight", player.automaticPlayerHeight);
                w.Prop("noteJumpDurationType", player.noteJumpDurationTypeSettings.ToString());
                w.Prop("noteJumpFixedDuration", player.noteJumpFixedDuration);
                w.Prop("noteJumpStartBeatOffset", player.noteJumpStartBeatOffset);
            }
            w.EndObject();

            w.Name("practice");
            if (practice != null)
            {
                w.BeginObject().Prop("startSongTime", practice.startSongTime).Prop("songSpeedMul", practice.songSpeedMul).EndObject();
            }
            else w.Null();

            w.Prop("environment", _setup.targetEnvironmentInfo != null ? _setup.targetEnvironmentInfo.serializedName : null);
            w.Name("colors").BeginObject();
            if (colors != null)
            {
                w.Prop("saberA", Hex(colors.saberAColor));
                w.Prop("saberB", Hex(colors.saberBColor));
                w.Prop("obstacles", Hex(colors.obstaclesColor));
            }
            w.EndObject();

            w.Name("device").BeginObject();
            w.Prop("xrLoader", _xrLoader);
            w.Prop("hmd", _tracking.HeadName);
            w.Prop("left", _tracking.LeftName);
            w.Prop("right", _tracking.RightName);
            w.EndObject();

            w.Name("sabers").BeginObject();
            w.Prop("left", _sabers?.leftSaber != null ? _sabers.leftSaber.saberType.ToString() : "SaberA");
            w.Prop("right", _sabers?.rightSaber != null ? _sabers.rightSaber.saberType.ToString() : "SaberB");
            w.EndObject();

            w.Prop("timeScale", _timeScale);
            w.Prop("firstSongTime", _firstSongTime);
            w.Prop("lastSongTime", _lastSongTime);

            w.Name("end").BeginObject();
            w.Prop("state", end);
            w.Prop("songTime", _lastSongTime);
            w.Prop("score", _lastScore);
            w.Prop("maxCombo", _maxCombo);
            w.Prop("combo", _lastCombo);
            w.Prop("energy", _lastEnergy);
            w.Prop("energyZeroTime", _energyZeroTime);
            w.EndObject();

            // Static note info. Keys are short because maps have thousands of notes.
            w.Name("notes").BeginArray();
            foreach (var n in _notes)
            {
                var d = n.Data;
                w.BeginObject();
                w.Prop("i", n.Index);
                w.Prop("t", d.time);
                w.Prop("b", d.beat);
                w.Prop("x", d.lineIndex);
                w.Prop("y", (int)d.noteLineLayer);
                w.Prop("c", (int)d.colorType);
                w.Prop("d", (int)d.cutDirection);
                w.Prop("g", (int)d.gameplayType);
                w.Prop("s", (int)d.scoringType);
                w.Prop("a", d.cutDirectionAngleOffset);
                w.Prop("sp", n.Spawn);
                w.Prop("j", n.JumpStart);
                w.Prop("de", n.Despawn);
                w.Prop("r", n.Result);
                w.EndObject();
            }
            w.EndArray();

            w.Name("walls").BeginArray();
            foreach (var o in _walls)
            {
                var d = o.Data;
                w.BeginObject();
                w.Prop("i", o.Index);
                w.Prop("t", d.time);
                w.Prop("dur", d.duration);
                w.Prop("x", d.lineIndex);
                w.Prop("y", (int)d.lineLayer);
                w.Prop("w", d.width);
                w.Prop("h", d.height);
                w.Prop("width", o.Width);
                w.Prop("height", o.Height);
                w.Prop("sp", o.Spawn);
                w.Prop("de", o.Despawn);
                w.Prop("hit", o.Hit);
                w.EndObject();
            }
            w.EndArray();

            w.Name("cuts").BeginArray();
            foreach (var c in _cuts)
            {
                w.BeginObject();
                w.Prop("t", c.T).Prop("n", c.Note).Prop("saber", c.Saber);
                w.Prop("speedOK", c.SpeedOK).Prop("dirOK", c.DirOK).Prop("saberOK", c.SaberOK).Prop("tooSoon", c.TooSoon);
                w.Prop("speed", c.Speed).Prop("dir", c.Dir).Prop("point", c.Point).Prop("normal", c.Normal);
                w.Prop("angle", c.Angle).Prop("dist", c.Dist).Prop("dirDev", c.DirDev).Prop("timeDev", c.TimeDev);
                w.Prop("notePos", c.NotePos).Prop("noteRot", c.NoteRot);
                if (c.Scored)
                {
                    w.Prop("before", c.Before).Prop("after", c.After).Prop("acc", c.Acc).Prop("total", c.Total).Prop("max", c.Max);
                    w.Prop("beforeRating", c.BeforeRating).Prop("afterRating", c.AfterRating);
                }
                w.Prop("mult", c.Mult);
                w.EndObject();
            }
            w.EndArray();

            w.Name("misses").BeginArray();
            foreach (var m in _misses)
                w.BeginObject().Prop("t", m.t).Prop("n", m.note).Prop("pos", m.pos).Prop("rot", m.rot).EndObject();
            w.EndArray();

            w.Name("wallHits").BeginArray();
            foreach (var h in _wallHits) w.BeginObject().Prop("t", h.t).Prop("w", h.wall).EndObject();
            w.EndArray();

            w.Name("energy").BeginArray();
            foreach (var e in _energyEvents) w.BeginArray().Value(e.t).Value(e.v).EndArray();
            w.EndArray();

            w.Name("score").BeginArray();
            foreach (var e in _scoreEvents) w.BeginArray().Value(e.t).Value(e.v).EndArray();
            w.EndArray();

            w.Name("combo").BeginArray();
            foreach (var e in _comboEvents) w.BeginArray().Value(e.t).Value(e.v).EndArray();
            w.EndArray();

            w.Name("pauses").BeginArray();
            foreach (var p in _pauses) w.BeginObject().Prop("t", p.t).Prop("real", p.real).Prop("type", p.type).EndObject();
            w.EndArray();

            w.Name("sections").BeginArray();
            Section(w, "frames", FrameStride, _frames.Count);
            Section(w, "noteSamples", NoteSampleStride, _noteSamples.Count);
            Section(w, "wallSamples", WallSampleStride, _wallSamples.Count);
            w.EndArray();

            w.EndObject();
            return w.ToString();
        }

        private static void Section(JsonWriter w, string name, int stride, int floatCount)
        {
            w.BeginObject().Prop("name", name).Prop("stride", stride).Prop("count", floatCount / stride).EndObject();
        }

        private static string Hex(Color c)
        {
            int r = Mathf.Clamp(Mathf.RoundToInt(c.r * 255f), 0, 255);
            int g = Mathf.Clamp(Mathf.RoundToInt(c.g * 255f), 0, 255);
            int b = Mathf.Clamp(Mathf.RoundToInt(c.b * 255f), 0, 255);
            return $"#{r:x2}{g:x2}{b:x2}";
        }

        private static string LevelHash(string levelId)
        {
            const string prefix = "custom_level_";
            if (string.IsNullOrEmpty(levelId) || !levelId.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
            string rest = levelId.Substring(prefix.Length);
            return rest.Length >= 40 ? rest.Substring(0, 40) : rest;
        }

        private static string FindLevelFolderSafe(string levelId)
        {
            if (string.IsNullOrEmpty(levelId)) return null;
            try { return FindLevelFolder(levelId); }
            catch (Exception ex)
            {
                Plugin.Log.Debug($"SongCore lookup failed: {ex.Message}");
                return null;
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static string FindLevelFolder(string levelId)
        {
            foreach (var kv in SongCore.Loader.CustomLevels)
                if (kv.Value != null && kv.Value.levelID == levelId) return kv.Key;
            foreach (var kv in SongCore.Loader.CustomWIPLevels)
                if (kv.Value != null && kv.Value.levelID == levelId) return kv.Key;
            return null;
        }
    }
}
