using System;
using System.Collections;
using UnityEngine;

namespace LumaLens
{
    /// <summary>Captures the current frame as a PNG, scaled down so the long side fits a limit.</summary>
    internal static class ScreenshotCapture
    {
        /// <summary>Waits for the end of this frame, then hands the PNG bytes (or null on failure) to <paramref name="done"/>.</summary>
        public static IEnumerator Capture(int maxSize, Action<byte[]> done)
        {
            yield return new WaitForEndOfFrame();
            done(CaptureNow(maxSize));
        }

        /// <summary>Must run after rendering finished (end of frame). Every texture made here is destroyed before returning.</summary>
        private static byte[] CaptureNow(int maxSize)
        {
            Texture2D shot = null;
            Texture2D scaled = null;
            RenderTexture rt = null;
            var previousActive = RenderTexture.active;
            try
            {
                shot = ScreenCapture.CaptureScreenshotAsTexture();
                if (shot == null) throw new InvalidOperationException("CaptureScreenshotAsTexture returned null");

                var (w, h) = ScaledSize(shot.width, shot.height, maxSize);
                if (w == shot.width && h == shot.height) return shot.EncodeToPNG();

                rt = RenderTexture.GetTemporary(w, h, 0, RenderTextureFormat.ARGB32);
                Graphics.Blit(shot, rt);
                RenderTexture.active = rt;
                scaled = new Texture2D(w, h, TextureFormat.RGBA32, false);
                scaled.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                scaled.Apply(false);
                return scaled.EncodeToPNG();
            }
            catch (Exception e)
            {
                Debug.LogWarning($"{BugReporter.LogPrefix} Screenshot failed: {e.Message}");
                return null;
            }
            finally
            {
                RenderTexture.active = previousActive;
                if (rt != null) RenderTexture.ReleaseTemporary(rt);
                if (shot != null) UnityEngine.Object.Destroy(shot);
                if (scaled != null) UnityEngine.Object.Destroy(scaled);
            }
        }

        /// <summary>Scales (width, height) down, keeping the aspect ratio, so the long side is at most <paramref name="maxSize"/>.</summary>
        internal static (int Width, int Height) ScaledSize(int width, int height, int maxSize)
        {
            int longSide = Math.Max(width, height);
            if (maxSize <= 0 || longSide <= maxSize) return (width, height);
            double scale = (double)maxSize / longSide;
            return (Math.Max(1, (int)Math.Round(width * scale)), Math.Max(1, (int)Math.Round(height * scale)));
        }
    }
}
