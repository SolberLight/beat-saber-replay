using IPA;
using IPA.Config.Stores;
using IPA.Loader;
using SiraUtil.Zenject;
using IPALogger = IPA.Logging.Logger;

namespace ReplayInspector
{
    [Plugin(RuntimeOptions.SingleStartInit), NoEnableDisable]
    public class Plugin
    {
        internal static IPALogger Log { get; private set; }
        internal static PluginConfig Config { get; private set; }
        internal static string Version { get; private set; } = "1.0.0";

        [Init]
        public Plugin(IPALogger logger, [IPA.Config.Config.Name("ReplayInspector")] IPA.Config.Config conf, Zenjector zenjector, PluginMetadata metadata)
        {
            Log = logger;
            Config = conf.Generated<PluginConfig>();
            if (metadata?.HVersion != null) Version = metadata.HVersion.ToString();

            zenjector.UseLogger(logger);
            // Solo / party and campaign plays. Multiplayer and the tutorial are not recorded.
            zenjector.Install<Installers.PlayerInstaller>(Location.StandardPlayer | Location.CampaignPlayer);

            Log.Info($"Replay Inspector {Version} loaded. Replays folder: {Recording.ReplayPaths.ReplayFolder}");
        }
    }
}
