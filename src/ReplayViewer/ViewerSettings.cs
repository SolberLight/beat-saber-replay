using System.Text.Json;

namespace ReplayViewer;

/// <summary>
/// Settings come from ReplayInspectorViewer.json next to the exe, then command line:
///   --folder "C:\...\Replays" (repeatable)  --port 5317  --no-browser
/// Without any folder, BSManager instances and the Steam install are searched.
/// </summary>
public sealed class ViewerSettings
{
    public List<string> ReplayFolders { get; set; } = new();
    public int Port { get; set; } = 5317;
    public bool OpenBrowser { get; set; } = true;

    public static ViewerSettings Load(string exeDir, string[] args)
    {
        var settings = new ViewerSettings();
        string file = Path.Combine(exeDir, "ReplayInspectorViewer.json");
        if (File.Exists(file))
        {
            try
            {
                var loaded = JsonSerializer.Deserialize<ViewerSettings>(File.ReadAllText(file),
                    new JsonSerializerOptions { PropertyNameCaseInsensitive = true, ReadCommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
                if (loaded != null) settings = loaded;
            }
            catch (Exception ex)
            {
                Console.WriteLine($"Ignoring invalid {file}: {ex.Message}");
            }
        }

        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--folder" when i + 1 < args.Length: settings.ReplayFolders.Add(args[++i]); break;
                case "--port" when i + 1 < args.Length && int.TryParse(args[i + 1], out int p): settings.Port = p; i++; break;
                case "--no-browser": settings.OpenBrowser = false; break;
            }
        }

        settings.ReplayFolders = settings.ReplayFolders
            .Select(Environment.ExpandEnvironmentVariables)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (settings.ReplayFolders.Count == 0) settings.ReplayFolders = AutoDetect();
        return settings;
    }

    private static List<string> AutoDetect()
    {
        var found = new List<string>();
        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string instances = Path.Combine(home, "BSManager", "BSInstances");
        if (Directory.Exists(instances))
        {
            foreach (var inst in Directory.GetDirectories(instances))
                found.Add(Path.Combine(inst, "UserData", "ReplayInspector", "Replays"));
        }
        found.Add(@"C:\Program Files (x86)\Steam\steamapps\common\Beat Saber\UserData\ReplayInspector\Replays");
        var existing = found.Where(Directory.Exists).ToList();
        return existing.Count > 0 ? existing : found.Take(1).ToList();
    }
}
