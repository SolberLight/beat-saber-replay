using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using IPA.Utilities;

namespace ReplayInspector.Recording
{
    /// <summary>
    /// .bsri layout (the whole file is gzip-compressed):
    ///   "BSRI" | u32 formatVersion | u32 headerLength | header JSON (UTF-8) | zero padding to 4 bytes |
    ///   frames float32[] | noteSamples float32[] | wallSamples float32[]
    /// Section strides and counts are in header.sections.
    /// </summary>
    internal static class ReplayFile
    {
        public const int FormatVersion = 1;
        public const string Extension = ".bsri";

        public static void Write(string path, string headerJson, IList<FloatBuffer> sections)
        {
            string tmp = path + ".tmp";
            byte[] header = Encoding.UTF8.GetBytes(headerJson);
            byte[] scratch = new byte[1 << 16];

            using (var fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16))
            using (var gz = new GZipStream(fs, CompressionMode.Compress))
            {
                byte[] preamble = new byte[12];
                Encoding.ASCII.GetBytes("BSRI", 0, 4, preamble, 0);
                BitConverter.GetBytes(FormatVersion).CopyTo(preamble, 4);
                BitConverter.GetBytes(header.Length).CopyTo(preamble, 8);
                gz.Write(preamble, 0, preamble.Length);
                gz.Write(header, 0, header.Length);
                int pad = (4 - ((12 + header.Length) % 4)) % 4;
                if (pad > 0) gz.Write(new byte[pad], 0, pad);
                foreach (var section in sections) section.WriteTo(gz, scratch);
            }

            if (File.Exists(path)) File.Delete(path);
            File.Move(tmp, path);
        }
    }

    internal static class ReplayPaths
    {
        public static string ReplayFolder
        {
            get
            {
                string custom = Plugin.Config?.ReplayFolder;
                return string.IsNullOrWhiteSpace(custom)
                    ? Path.Combine(UnityGame.UserDataPath, "ReplayInspector", "Replays")
                    : custom;
            }
        }

        public static string NewReplayPath(DateTime when, string songName, string characteristic, string difficulty)
        {
            string folder = ReplayFolder;
            Directory.CreateDirectory(folder);
            string name = $"{when:yyyy-MM-dd_HH-mm-ss}_{Sanitize(songName, 50)}_{Sanitize(characteristic, 20)}-{Sanitize(difficulty, 12)}";
            string path = Path.Combine(folder, name + ReplayFile.Extension);
            int n = 2;
            while (File.Exists(path)) path = Path.Combine(folder, $"{name}_{n++}{ReplayFile.Extension}");
            return path;
        }

        /// <summary>Deletes the oldest replays beyond <paramref name="keep"/>. Subfolders are never touched.</summary>
        public static void Cleanup(int keep)
        {
            if (keep <= 0) return;
            var dir = new DirectoryInfo(ReplayFolder);
            if (!dir.Exists) return;
            var old = dir.GetFiles("*" + ReplayFile.Extension, SearchOption.TopDirectoryOnly)
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Skip(keep)
                .ToList();
            foreach (var f in old)
            {
                try { f.Delete(); }
                catch (Exception ex) { Plugin.Log?.Warn($"Could not delete old replay {f.Name}: {ex.Message}"); }
            }
        }

        private static string Sanitize(string s, int max)
        {
            if (string.IsNullOrEmpty(s)) return "unknown";
            var invalid = Path.GetInvalidFileNameChars();
            var sb = new StringBuilder(s.Length);
            foreach (char c in s.Trim())
            {
                if (Array.IndexOf(invalid, c) >= 0 || c == '.') sb.Append('_');
                else sb.Append(c);
            }
            string r = sb.ToString().Trim('_', ' ');
            if (r.Length > max) r = r.Substring(0, max).Trim();
            return r.Length == 0 ? "unknown" : r;
        }
    }
}
