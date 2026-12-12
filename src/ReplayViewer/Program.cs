using System.Diagnostics;
using System.Net;
using ReplayViewer;

var exeDir = AppContext.BaseDirectory;
var settings = ViewerSettings.Load(exeDir, args);
string url = $"http://127.0.0.1:{settings.Port}/";

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = exeDir,
    WebRootPath = Path.Combine(exeDir, "wwwroot"),
});
builder.WebHost.UseUrls(url);
builder.Logging.SetMinimumLevel(LogLevel.Warning);

var app = builder.Build();
var library = new ReplayLibrary(settings.ReplayFolders);

app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx => ctx.Context.Response.Headers.CacheControl = "no-cache",
});

app.MapGet("/api/info", () => Results.Json(new
{
    version = typeof(Program).Assembly.GetName().Version?.ToString(3),
    folders = settings.ReplayFolders,
}));

app.MapGet("/api/replays", () => Results.Json(library.List()));

app.MapGet("/api/replays/{name}", (string name) =>
    library.Resolve(name) is { } path
        ? Results.File(path, "application/octet-stream", enableRangeProcessing: false)
        : Results.NotFound());

app.MapGet("/api/replays/{name}/audio", (string name) =>
    library.Resolve(name) is { } path && library.GetSongFiles(path) is { Audio: { } audio }
        ? Results.File(audio, ReplayLibrary.ContentTypeFor(audio), enableRangeProcessing: true)
        : Results.NotFound());

app.MapGet("/api/replays/{name}/cover", (string name) =>
    library.Resolve(name) is { } path && library.GetSongFiles(path) is { Cover: { } cover }
        ? Results.File(cover, ReplayLibrary.ContentTypeFor(cover))
        : Results.NotFound());

app.MapDelete("/api/replays/{name}", (string name) =>
{
    if (library.Resolve(name) is not { } path) return Results.NotFound();
    File.Delete(path);
    return Results.NoContent();
});

try
{
    await app.StartAsync();
}
catch (IOException)
{
    // Already running (port taken): just open the existing viewer.
    Console.WriteLine($"Viewer already running at {url}");
    OpenBrowser(url);
    return;
}

Console.WriteLine("Beat Saber Replay Inspector");
Console.WriteLine($"  Viewer:  {url}");
foreach (var f in settings.ReplayFolders) Console.WriteLine($"  Replays: {f}");
Console.WriteLine("Close this window (or press Ctrl+C) to stop the viewer.");
if (settings.OpenBrowser) OpenBrowser(url);
await app.WaitForShutdownAsync();

static void OpenBrowser(string url)
{
    try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
    catch (Exception ex) { Console.WriteLine($"Could not open a browser ({ex.Message}). Open {url} manually."); }
}
