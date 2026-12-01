using System;
using System.Collections;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace LumaLens
{
    /// <summary>Captures the current frame as a PNG, scaled down so the long side fits a limit.</summary>
    /// <remarks>
    /// First choice is ScreenCapture.CaptureScreenshotAsTexture at the end of the frame: the exact picture on screen,
    /// overlay UI included. On Direct3D 12 (Unity 6's Windows default) every ScreenCapture API fails (seen on
    /// 6000.6.5f1: null texture, empty render texture, or no file), so when it returns null the game's cameras are
    /// rendered into a render texture instead. That works on every graphics API but leaves out Screen Space - Overlay UI.
    /// </remarks>
    internal static class ScreenshotCapture
    {
        [ThreadStatic] private static bool isCapturing;
        private static bool hasLoggedFallback;

        /// <summary>
        /// True while this thread is inside a ScreenCapture call. Unity logs a failed capture as a plain error,
        /// which auto-capture must not send as a report.
        /// </summary>
        internal static bool IsCapturing => isCapturing;

        /// <summary>Captures this frame, then hands the PNG bytes (or null on failure) to <paramref name="done"/>.</summary>
        public static IEnumerator Capture(int maxSize, Action<byte[]> done)
        {
            yield return new WaitForEndOfFrame();
            byte[] png = FromScreen(maxSize);
            if (png == null)
            {
                // Render outside the end-of-frame callback, in the next frame's update.
                yield return null;
                png = FromCameras(maxSize);
                if (png != null && !hasLoggedFallback)
                {
                    hasLoggedFallback = true;
                    Debug.Log($"{BugReporter.LogPrefix} Screen capture not available on {SystemInfo.graphicsDeviceType}; screenshots are rendered from the cameras (overlay UI not included).");
                }
            }
            if (png == null) Debug.LogWarning($"{BugReporter.LogPrefix} Screenshot failed; not attached.");
            done(png);
        }

        /// <summary>End of frame only. Null when the platform can't read the backbuffer.</summary>
        private static byte[] FromScreen(int maxSize)
        {
            Texture2D shot = null;
            try
            {
                isCapturing = true;
                try
                {
                    shot = ScreenCapture.CaptureScreenshotAsTexture();
                }
                finally
                {
                    isCapturing = false;
                }
                // A failed capture can also come back as an all-zero texture instead of null.
                if (shot == null || IsBlank(shot)) return null;
                var (w, h) = ScaledSize(shot.width, shot.height, maxSize);
                return w == shot.width && h == shot.height ? shot.EncodeToPNG() : Scale(shot, w, h);
            }
            catch (Exception)
            {
                return null;
            }
            finally
            {
                if (shot != null) UnityEngine.Object.Destroy(shot);
            }
        }

        /// <summary>Renders the cameras that draw to the screen into a render texture at the scaled size.</summary>
        private static byte[] FromCameras(int maxSize)
        {
            var cameras = ScreenCameras();
            if (cameras.Count == 0 || Screen.width <= 0 || Screen.height <= 0) return null;

            var (w, h) = ScaledSize(Screen.width, Screen.height, maxSize);
            RenderTexture rt = null;
            Texture2D pixels = null;
            var previousActive = RenderTexture.active;
            try
            {
                rt = RenderTexture.GetTemporary(w, h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                foreach (var cam in cameras)
                {
                    var previousTarget = cam.targetTexture;
                    cam.targetTexture = rt;
                    try
                    {
                        cam.Render();
                    }
                    finally
                    {
                        cam.targetTexture = previousTarget;
                    }
                }
                pixels = ReadBack(rt);
                return IsBlank(pixels) ? null : pixels.EncodeToPNG();
            }
            catch (Exception e)
            {
                Debug.LogWarning($"{BugReporter.LogPrefix} Camera screenshot failed: {e.Message}");
                return null;
            }
            finally
            {
                RenderTexture.active = previousActive;
                if (rt != null) RenderTexture.ReleaseTemporary(rt);
                if (pixels != null) UnityEngine.Object.Destroy(pixels);
            }
        }

        /// <summary>
        /// Built-in pipeline: every enabled camera drawing to display 1, in depth order (later ones draw on top).
        /// Scriptable pipelines (URP/HDRP): only Camera.main, because rendering a base camera renders its stack and
        /// rendering an overlay camera on its own is not allowed.
        /// </summary>
        private static List<Camera> ScreenCameras()
        {
            var list = new List<Camera>();
            if (GraphicsSettings.currentRenderPipeline != null)
            {
                var main = Camera.main;
                if (main != null && main.isActiveAndEnabled && main.targetTexture == null) list.Add(main);
                return list;
            }
            foreach (var cam in Camera.allCameras)
                if (cam.targetTexture == null && cam.targetDisplay == 0) list.Add(cam);
            list.Sort((a, b) => a.depth.CompareTo(b.depth));
            return list;
        }

        private static byte[] Scale(Texture2D source, int w, int h)
        {
            RenderTexture rt = null;
            Texture2D pixels = null;
            var previousActive = RenderTexture.active;
            try
            {
                rt = RenderTexture.GetTemporary(w, h, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                Graphics.Blit(source, rt);
                pixels = ReadBack(rt);
                return pixels.EncodeToPNG();
            }
            finally
            {
                RenderTexture.active = previousActive;
                if (rt != null) RenderTexture.ReleaseTemporary(rt);
                if (pixels != null) UnityEngine.Object.Destroy(pixels);
            }
        }

        /// <summary>True when every pixel is (0, 0, 0, 0): nothing was captured.</summary>
        internal static bool IsBlank(Texture2D tex) => IsBlank(tex.GetPixels32());

        internal static bool IsBlank(Color32[] pixels)
        {
            foreach (var p in pixels)
                if (p.r != 0 || p.g != 0 || p.b != 0 || p.a != 0) return false;
            return true;
        }

        private static Texture2D ReadBack(RenderTexture rt)
        {
            RenderTexture.active = rt;
            var tex = new Texture2D(rt.width, rt.height, TextureFormat.RGBA32, false);
            tex.ReadPixels(new Rect(0, 0, rt.width, rt.height), 0, 0);
            tex.Apply(false);
            return tex;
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
