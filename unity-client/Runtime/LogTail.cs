using System;
using System.IO;
using System.Text;

namespace LumaLens
{
    /// <summary>Reads the end of the Unity log (Player.log in builds, Editor.log in the Editor).</summary>
    internal static class LogTail
    {
        public const int DefaultMaxBytes = 100 * 1024;
        public const string Redacted = "***";

        /// <summary>
        /// Returns up to <paramref name="maxBytes"/> from the end of <paramref name="path"/> as UTF-8, starting on a whole line,
        /// with every <paramref name="redact"/> replaced by ***. Null if the file is missing, empty or unreadable; it never throws.
        /// </summary>
        public static byte[] Read(string path, int maxBytes = DefaultMaxBytes, string redact = null)
        {
            if (string.IsNullOrEmpty(path) || maxBytes <= 0) return null;
            try
            {
                // Unity keeps the log open for writing, so share ReadWrite (and Delete, in case it is rotated).
                using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                long length = stream.Length;
                if (length == 0) return null;
                long start = Math.Max(0, length - maxBytes);
                stream.Seek(start, SeekOrigin.Begin);

                var buffer = new byte[length - start];
                int read = 0;
                while (read < buffer.Length)
                {
                    int n = stream.Read(buffer, read, buffer.Length - read);
                    if (n == 0) break;
                    read += n;
                }

                int offset = 0;
                if (start > 0)
                {
                    // Started mid-file: skip the partial first line, which may also split a UTF-8 character.
                    int newline = Array.IndexOf(buffer, (byte)'\n', 0, read);
                    offset = newline >= 0 ? newline + 1 : read;
                }
                if (offset >= read) return null;

                string text = Encoding.UTF8.GetString(buffer, offset, read - offset);
                if (!string.IsNullOrWhiteSpace(redact)) text = text.Replace(redact.Trim(), Redacted);
                return Encoding.UTF8.GetBytes(text);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is NotSupportedException)
            {
                return null;
            }
        }
    }
}
