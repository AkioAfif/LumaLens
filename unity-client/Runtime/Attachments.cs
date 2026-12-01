using UnityEngine;

namespace LumaLens
{
    /// <summary>Which files to upload with one report.</summary>
    internal readonly struct Attachments
    {
        public static readonly Attachments None = default;

        public readonly bool Screenshot;
        public readonly bool Log;

        public Attachments(bool screenshot, bool log)
        {
            Screenshot = screenshot;
            Log = log;
        }

        public bool Any => Screenshot || Log;

        /// <summary>
        /// Manual reports and exceptions get attachments; plain errors and asserts don't, so a noisy
        /// Debug.LogError does not upload a screenshot each time.
        /// </summary>
        public static bool IsWanted(Source source, LogType? logType) =>
            source == Source.Manual || logType == LogType.Exception;

        /// <param name="canCaptureScreen">
        /// False in a batch-mode Editor (WaitForEndOfFrame is unreliable there) and without a graphics device (-nographics).
        /// </param>
        /// <param name="hasLogFile">False when there is no log file to read, as on WebGL.</param>
        public static Attachments Decide(LumaLensConfig config, bool isWanted, bool canCaptureScreen, bool hasLogFile)
        {
            if (!isWanted || config == null) return None;
            return new Attachments(config.attachScreenshot && canCaptureScreen, config.attachLog && hasLogFile);
        }
    }
}
