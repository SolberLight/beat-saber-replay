using System.Collections.Generic;
using ReplayInspector.Recording;
using UnityEngine;

// Writes a .bsri with known values through the mod's own writer; tools/test-format.mjs reads it back.
string path = args.Length > 0 ? args[0] : "roundtrip.bsri";

var frames = new FloatBuffer(16);   // deliberately tiny to exercise growth
for (int i = 0; i < 500; i++)
    for (int k = 0; k < ReplayRecorder.FrameStride; k++) frames.Add(i * 100 + k + 0.25f);

var notes = new FloatBuffer(16);
notes.Add(7); notes.Add(1.5f); notes.Add(new Vector3(-0.3f, 1.4f, 9f)); notes.Add(new Quaternion(0, 0, 0.7071068f, 0.7071068f));
notes.Add(7); notes.Add(1.6f); notes.Add(new Vector3(-0.3f, 1.4f, 7.2f)); notes.Add(Quaternion.identity);

var walls = new FloatBuffer(16);
walls.Add(0); walls.Add(2f); walls.Add(new Vector3(0, 0, 20)); walls.Add(Quaternion.identity); walls.Add(36f);

var w = new JsonWriter();
w.BeginObject();
w.Prop("format", "BSRI").Prop("version", ReplayFile.FormatVersion);
w.Name("level").BeginObject()
    .Prop("name", "Tricky \"quoted\" \\ back\\slash\n newline — ünïcödé 曲")
    .Prop("nan", float.NaN)
    .Prop("pos", new Vector3(1.5f, -2.25f, 1e-7f))
    .Prop("rot", new Quaternion(0.1f, 0.2f, 0.3f, 0.9f))
    .Name("mappers").BeginArray().Value("a").Value("b").EndArray()
    .Name("empty").BeginArray().EndArray()
    .Name("nested").BeginArray().BeginArray().Value(1).Value(2.5f).EndArray().BeginObject().Prop("x", true).EndObject().EndArray()
    .EndObject();
w.Name("sections").BeginArray();
w.BeginObject().Prop("name", "frames").Prop("stride", ReplayRecorder.FrameStride).Prop("count", frames.Count / ReplayRecorder.FrameStride).EndObject();
w.BeginObject().Prop("name", "noteSamples").Prop("stride", ReplayRecorder.NoteSampleStride).Prop("count", notes.Count / ReplayRecorder.NoteSampleStride).EndObject();
w.BeginObject().Prop("name", "wallSamples").Prop("stride", ReplayRecorder.WallSampleStride).Prop("count", walls.Count / ReplayRecorder.WallSampleStride).EndObject();
w.EndArray();
w.EndObject();

ReplayFile.Write(path, w.ToString(), new List<FloatBuffer> { frames, notes, walls });
System.Console.WriteLine($"wrote {path}");
