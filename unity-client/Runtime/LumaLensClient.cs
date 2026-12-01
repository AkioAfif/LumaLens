using System;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using UnityEngine;
using UnityEngine.Networking;

namespace LumaLens
{
    /// <summary>
    /// Sends one report: POST /bugs, then optionally a screenshot and log tail (POST /uploads, PUT to S3, PUT /bugs/{id}).
    /// Failures are logged as warnings, never errors, so they are not auto-captured. Once POST /bugs succeeds the report
    /// is stored, so an attachment failure only skips that attachment.
    /// </summary>
    internal static class LumaLensClient
    {
        private const int ApiTimeoutSeconds = 10;
        private const int UploadTimeoutSeconds = 30;
        private const string ApiKeyHeader = "x-lumalens-key";

        public static IEnumerator Send(LumaLensConfig config, BugReportPayload payload, Attachments attachments)
        {
            // Capture first: the frame the report was raised in, not the one after POST /bugs returns.
            byte[] png = null;
            if (attachments.Screenshot)
                yield return ScreenshotCapture.Capture(config.screenshotMaxSize, bytes => png = bytes);

            string bugId;
            using (var request = ApiRequest(config, UnityWebRequest.kHttpVerbPOST, "/bugs", payload.ToJson()))
            {
                yield return request.SendWebRequest();
                if (request.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning($"{BugReporter.LogPrefix} Report \"{payload.Title}\" not sent: {Describe(request)}");
                    yield break;
                }
                if (config.verboseLogging) Debug.Log($"{BugReporter.LogPrefix} Sent \"{payload.Title}\" ({request.responseCode})");
                if (!attachments.Any) yield break;
                if (!ApiJson.TryParseCreated(request.downloadHandler.text, out bugId))
                {
                    Debug.LogWarning($"{BugReporter.LogPrefix} No id in the POST /bugs response; attachments for \"{payload.Title}\" skipped.");
                    yield break;
                }
            }

            // Read after the 201 so the tail already holds the line that triggered the report.
            byte[] log = attachments.Log ? LogTail.Read(Application.consoleLogPath, LogTail.DefaultMaxBytes, config.apiKey) : null;
            if (attachments.Log && log == null)
                Debug.LogWarning($"{BugReporter.LogPrefix} Could not read the log at \"{Application.consoleLogPath}\"; log not attached.");

            string screenshotKey = null, logKey = null;
            if (png != null) yield return Upload(config, bugId, "screenshot", png, key => screenshotKey = key);
            if (log != null) yield return Upload(config, bugId, "log", log, key => logKey = key);

            string body = ApiJson.AttachKeysBody(screenshotKey, logKey);
            if (body == null) yield break;
            using (var request = ApiRequest(config, UnityWebRequest.kHttpVerbPUT, "/bugs/" + Uri.EscapeDataString(bugId), body))
            {
                yield return request.SendWebRequest();
                if (request.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning($"{BugReporter.LogPrefix} Uploaded files not linked to report {bugId}: {Describe(request)}");
                    yield break;
                }
            }
            if (config.verboseLogging)
            {
                var names = new List<string>(2);
                if (screenshotKey != null) names.Add("screenshot");
                if (logKey != null) names.Add("log");
                Debug.Log($"{BugReporter.LogPrefix} Attached {string.Join(", ", names)} to {bugId}");
            }
        }

        /// <summary>Presigns with POST /uploads, then PUTs the bytes to S3. Calls <paramref name="done"/> with the key only on success.</summary>
        private static IEnumerator Upload(LumaLensConfig config, string bugId, string kind, byte[] bytes, Action<string> done)
        {
            string body = JsonWriter.Write(new List<KeyValuePair<string, object>> { new("bugId", bugId), new("kind", kind) });
            ApiJson.UploadTicket ticket;
            using (var request = ApiRequest(config, UnityWebRequest.kHttpVerbPOST, "/uploads", body))
            {
                yield return request.SendWebRequest();
                if (request.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning($"{BugReporter.LogPrefix} Could not presign the {kind} upload for {bugId}: {Describe(request)}");
                    yield break;
                }
                if (!ApiJson.TryParseTicket(request.downloadHandler.text, out ticket))
                {
                    Debug.LogWarning($"{BugReporter.LogPrefix} Unexpected POST /uploads response for the {kind} of {bugId}; not uploaded.");
                    yield break;
                }
            }

            // Straight to S3: exactly the signed Content-Type, and no API key (it must not leak to S3).
            using (var put = new UnityWebRequest(ticket.uploadUrl, UnityWebRequest.kHttpVerbPUT)
            {
                uploadHandler = new UploadHandlerRaw(bytes) { contentType = ticket.contentType },
                downloadHandler = new DownloadHandlerBuffer(),
                timeout = UploadTimeoutSeconds,
            })
            {
                put.SetRequestHeader("Content-Type", ticket.contentType);
                yield return put.SendWebRequest();
                if (put.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning($"{BugReporter.LogPrefix} {kind} upload to S3 failed for {bugId}: {Describe(put)}");
                    yield break;
                }
            }
            done(ticket.key);
        }

        private static UnityWebRequest ApiRequest(LumaLensConfig config, string method, string path, string json)
        {
            var request = new UnityWebRequest(config.apiUrl.TrimEnd('/') + path, method)
            {
                uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json)),
                downloadHandler = new DownloadHandlerBuffer(),
                timeout = ApiTimeoutSeconds,
            };
            request.SetRequestHeader("Content-Type", "application/json");
            request.SetRequestHeader(ApiKeyHeader, config.apiKey.Trim());
            return request;
        }

        private static string Describe(UnityWebRequest request) =>
            $"{request.responseCode} {request.error} {request.downloadHandler?.text}".TrimEnd();
    }
}
