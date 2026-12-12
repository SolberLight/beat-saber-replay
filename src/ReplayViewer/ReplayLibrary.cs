using System.Collections.Concurrent;
using System.IO.Compression;
using System.Text;
using System.Text.Json;

namespace ReplayViewer;

public sealed record ReplaySummary(
    string Name, long Size, DateTime Modified,
    string? Song, string? SubName, string? Author, string? Mappers,
    string? Characteristic, string? Difficulty,
    string? End, int Score, int MaxCombo, int Notes, int Misses, int BadCuts, int BombHits, int WallHits,
    float Played, string? RecordedAt, bool HasSongFolder, string? Error);

public sealed record SongFiles(string? Audio, string? Cover);

public sealed class ReplayLibrary
{
    public const string Extension = ".bsri";

    private readonly IReadOnlyList<string> _folders;
    private readonly ConcurrentDictionary<string, (DateTime stamp, ReplaySummary summary, string? folder)> _cache = new(StringComparer.OrdinalIgnoreCase);

    public ReplayLibrary(IReadOnlyList<string> folders) => _folders = folders;

    public List<ReplaySummary> List()
    {
        var files = new List<FileInfo>();
        foreach (var folder in _folders)
        {
            if (!Directory.Exists(folder)) continue;
            files.AddRange(new DirectoryInfo(folder).GetFiles("*" + Extension, SearchOption.TopDirectoryOnly));
        }
        return files
            .OrderByDescending(f => f.LastWriteTimeUtc)
            .Select(f => GetCached(f).summary)
            .ToList();
    }

    /// <summary>Maps a bare file name from the client to a real replay file. Rejects anything else.</summary>
    public string? Resolve(string name)
    {
        if (string.IsNullOrWhiteSpace(name) || name != Path.GetFileName(name) || !name.EndsWith(Extension, StringComparison.OrdinalIgnoreCase))
            return null;
        foreach (var folder in _folders)
        {
            string path = Path.Combine(folder, name);
            if (File.Exists(path)) return path;
        }
        return null;
    }

    public SongFiles? GetSongFiles(string replayPath)
    {
        var (_, _, folder) = GetCached(new FileInfo(replayPath));
        if (folder == null || !Directory.Exists(folder)) return null;
        string? audio = null, cover = null;
        string? infoPath = FindFile(folder, "Info.dat") ?? FindFile(folder, "info.dat");
        if (infoPath != null)
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(infoPath), new JsonDocumentOptions { AllowTrailingCommas = true });
                var root = doc.RootElement;
                string? songFile = Str(root, "_songFilename")
                    ?? (root.TryGetProperty("audio", out var a) ? Str(a, "songFilename") : null);
                string? coverFile = Str(root, "_coverImageFilename") ?? Str(root, "coverImageFilename");
                audio = songFile != null ? FindFile(folder, songFile) : null;
                cover = coverFile != null ? FindFile(folder, coverFile) : null;
            }
            catch { /* fall through to the folder scan */ }
        }
        audio ??= Directory.EnumerateFiles(folder).FirstOrDefault(f => f.EndsWith(".egg", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".ogg", StringComparison.OrdinalIgnoreCase));
        cover ??= Directory.EnumerateFiles(folder).FirstOrDefault(f => f.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".png", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase));
        return new SongFiles(audio, cover);
    }

    public static string ContentTypeFor(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".egg" or ".ogg" => "audio/ogg",
        ".wav" => "audio/wav",
        ".mp3" => "audio/mpeg",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    };

    private (DateTime stamp, ReplaySummary summary, string? folder) GetCached(FileInfo f)
    {
        var stamp = f.LastWriteTimeUtc;
        if (_cache.TryGetValue(f.FullName, out var hit) && hit.stamp == stamp && hit.summary.Size == f.Length) return hit;
        var entry = (stamp, Summarize(f, out var folder), folder);
        _cache[f.FullName] = entry;
        return entry;
    }

    private static ReplaySummary Summarize(FileInfo f, out string? songFolder)
    {
        songFolder = null;
        try
        {
            using var doc = ReadHeader(f.FullName);
            var h = doc.RootElement;
            var level = h.GetProperty("level");
            var diff = h.GetProperty("difficulty");
            var end = h.GetProperty("end");
            songFolder = Str(level, "folder");

            int notes = 0, misses = 0, bad = 0, bombs = 0;
            foreach (var n in h.GetProperty("notes").EnumerateArray())
            {
                int g = n.GetProperty("g").GetInt32();
                string? r = Str(n, "r");
                if (g != 1 && g != 3) notes++;
                switch (r)
                {
                    case "miss": misses++; break;
                    case "bad": bad++; break;
                    case "bomb": bombs++; break;
                }
            }
            int wallHits = h.TryGetProperty("wallHits", out var wh) ? wh.GetArrayLength() : 0;
            string? mappers = level.TryGetProperty("mappers", out var m) && m.ValueKind == JsonValueKind.Array
                ? string.Join(", ", m.EnumerateArray().Select(x => x.GetString()).Where(x => !string.IsNullOrEmpty(x)))
                : null;
            float played = Num(h, "lastSongTime") - Num(h, "firstSongTime");

            return new ReplaySummary(f.Name, f.Length, f.LastWriteTime,
                Str(level, "name"), Str(level, "subName"), Str(level, "author"), mappers,
                Str(diff, "characteristic"), Str(diff, "difficulty"),
                Str(end, "state"), (int)Num(end, "score"), (int)Num(end, "maxCombo"), notes, misses, bad, bombs, wallHits,
                played, Str(h, "recordedAt"), songFolder != null && Directory.Exists(songFolder), null);
        }
        catch (Exception ex)
        {
            return new ReplaySummary(f.Name, f.Length, f.LastWriteTime, null, null, null, null, null, null,
                null, 0, 0, 0, 0, 0, 0, 0, 0, null, false, ex.Message);
        }
    }

    private static JsonDocument ReadHeader(string path)
    {
        using var fs = File.OpenRead(path);
        using var gz = new GZipStream(fs, CompressionMode.Decompress);
        var pre = new byte[12];
        gz.ReadExactly(pre);
        if (Encoding.ASCII.GetString(pre, 0, 4) != "BSRI") throw new InvalidDataException("Not a .bsri replay");
        int len = BitConverter.ToInt32(pre, 8);
        if (len <= 0 || len > 256 * 1024 * 1024) throw new InvalidDataException("Bad header length");
        var buf = new byte[len];
        gz.ReadExactly(buf);
        return JsonDocument.Parse(buf);
    }

    private static string? FindFile(string folder, string name)
    {
        string direct = Path.Combine(folder, name);
        if (File.Exists(direct)) return direct;
        return Directory.EnumerateFiles(folder).FirstOrDefault(f => string.Equals(Path.GetFileName(f), name, StringComparison.OrdinalIgnoreCase));
    }

    private static string? Str(JsonElement e, string prop) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static float Num(JsonElement e, string prop) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetSingle() : 0f;
}
