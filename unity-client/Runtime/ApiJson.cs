using System;
using System.Collections.Generic;
using UnityEngine;

namespace LumaLens
{
    /// <summary>Reads the API responses the client needs and writes the PUT /bugs/{id} body that stores attachment keys.</summary>
    internal static class ApiJson
    {
        // JsonUtility reads into public fields and ignores keys it has no field for, so these only list what is used.
        // CS0649: the fields are only ever set by JsonUtility.
#pragma warning disable CS0649
        [Serializable]
        private sealed class CreatedBug
        {
            public string id;
        }

        /// <summary>201 body of POST /uploads.</summary>
        [Serializable]
        internal sealed class UploadTicket
        {
            public string uploadUrl;
            public string key;
            public string contentType;
        }
#pragma warning restore CS0649

        /// <summary>Reads <c>id</c> from a POST /bugs 201 body.</summary>
        public static bool TryParseCreated(string json, out string id)
        {
            id = Parse<CreatedBug>(json)?.id;
            return !string.IsNullOrEmpty(id);
        }

        /// <summary>Reads a POST /uploads 201 body. False unless uploadUrl, key and contentType are all set.</summary>
        public static bool TryParseTicket(string json, out UploadTicket ticket)
        {
            ticket = Parse<UploadTicket>(json);
            if (ticket != null && !string.IsNullOrEmpty(ticket.uploadUrl) && !string.IsNullOrEmpty(ticket.key)
                && !string.IsNullOrEmpty(ticket.contentType)) return true;
            ticket = null;
            return false;
        }

        /// <summary>Body for PUT /bugs/{id}. Null keys are left out; null when there is nothing to store.</summary>
        public static string AttachKeysBody(string screenshotKey, string logKey)
        {
            if (string.IsNullOrEmpty(screenshotKey) && string.IsNullOrEmpty(logKey)) return null;
            return JsonWriter.Write(new List<KeyValuePair<string, object>>
            {
                new("screenshotKey", string.IsNullOrEmpty(screenshotKey) ? null : screenshotKey),
                new("logKey", string.IsNullOrEmpty(logKey) ? null : logKey),
            });
        }

        private static T Parse<T>(string json) where T : class
        {
            if (string.IsNullOrWhiteSpace(json)) return null;
            try
            {
                return JsonUtility.FromJson<T>(json);
            }
            catch (ArgumentException)
            {
                return null;
            }
        }
    }
}
