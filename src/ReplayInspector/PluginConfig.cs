using System.Runtime.CompilerServices;
using IPA.Config.Stores;

[assembly: InternalsVisibleTo(GeneratedStore.AssemblyVisibilityTarget)]
[assembly: InternalsVisibleTo("FormatRoundTrip")]

namespace ReplayInspector
{
    /// <summary>Stored in UserData\ReplayInspector.json.</summary>
    internal class PluginConfig
    {
        /// <summary>Master switch for recording.</summary>
        public virtual bool Enabled { get; set; } = true;

        /// <summary>Also save plays that ended by quitting or restarting from the pause menu.</summary>
        public virtual bool SaveIncompletePlays { get; set; } = true;

        /// <summary>Plays shorter than this (song seconds actually played) are discarded.</summary>
        public virtual float MinimumSecondsPlayed { get; set; } = 5f;

        /// <summary>Oldest replays in the replay folder are deleted beyond this count. 0 = keep everything.</summary>
        public virtual int MaxReplaysToKeep { get; set; } = 200;

        /// <summary>Override the replay folder. Empty = UserData\ReplayInspector\Replays.</summary>
        public virtual string ReplayFolder { get; set; } = "";

        /// <summary>Record wall (obstacle) positions.</summary>
        public virtual bool RecordWalls { get; set; } = true;
    }
}
