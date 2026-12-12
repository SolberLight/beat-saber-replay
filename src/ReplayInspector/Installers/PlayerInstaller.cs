using ReplayInspector.Recording;
using Zenject;

namespace ReplayInspector.Installers
{
    internal class PlayerInstaller : Installer
    {
        public override void InstallBindings()
        {
            if (Plugin.Config == null || !Plugin.Config.Enabled) return;
            Container.BindInterfacesAndSelfTo<ReplayRecorder>().AsSingle().NonLazy();
        }
    }
}
