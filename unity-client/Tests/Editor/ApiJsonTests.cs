using NUnit.Framework;

namespace LumaLens.Tests
{
    public class ApiJsonTests
    {
        [Test]
        public void ReadsIdFromCreatedBody()
        {
            const string body = "{\"title\":\"x\",\"envSnapshot\":{\"gpu\":\"RTX\"},\"posX\":1.5,\"id\":\"3f2b6c1e-8a4d-4c2e-9b1a-0d5e6f7a8b9c\",\"createdAt\":\"2026-12-01T00:00:00.000Z\"}";
            Assert.IsTrue(ApiJson.TryParseCreated(body, out string id));
            Assert.AreEqual("3f2b6c1e-8a4d-4c2e-9b1a-0d5e6f7a8b9c", id);
        }

        [TestCase(null)]
        [TestCase("")]
        [TestCase("not json")]
        [TestCase("{\"title\":\"no id\"}")]
        [TestCase("{\"id\":\"\"}")]
        public void CreatedBodyWithoutIdFails(string body)
        {
            Assert.IsFalse(ApiJson.TryParseCreated(body, out string id));
            Assert.IsTrue(string.IsNullOrEmpty(id));
        }

        [Test]
        public void ReadsUploadTicket()
        {
            const string body = "{\"uploadUrl\":\"https://b.s3.amazonaws.com/screenshots/p1/a.png?X-Amz-Signature=abc\",\"key\":\"screenshots/p1/a.png\",\"contentType\":\"image/png\",\"expiresIn\":300}";
            Assert.IsTrue(ApiJson.TryParseTicket(body, out var ticket));
            Assert.AreEqual("https://b.s3.amazonaws.com/screenshots/p1/a.png?X-Amz-Signature=abc", ticket.uploadUrl);
            Assert.AreEqual("screenshots/p1/a.png", ticket.key);
            Assert.AreEqual("image/png", ticket.contentType);
        }

        [TestCase("{\"key\":\"logs/p1/a.txt\",\"contentType\":\"text/plain\"}")]
        [TestCase("{\"uploadUrl\":\"https://x\",\"contentType\":\"text/plain\"}")]
        [TestCase("{\"uploadUrl\":\"https://x\",\"key\":\"logs/p1/a.txt\"}")]
        [TestCase("{\"error\":\"not_found\"}")]
        [TestCase("<html>")]
        public void IncompleteTicketFails(string body)
        {
            Assert.IsFalse(ApiJson.TryParseTicket(body, out var ticket));
            Assert.IsNull(ticket);
        }

        [Test]
        public void KeysBodyWithBothKeys()
        {
            Assert.AreEqual("{\"screenshotKey\":\"screenshots/p1/a.png\",\"logKey\":\"logs/p1/a.txt\"}",
                ApiJson.AttachKeysBody("screenshots/p1/a.png", "logs/p1/a.txt"));
        }

        [Test]
        public void KeysBodyLeavesOutMissingKey()
        {
            Assert.AreEqual("{\"logKey\":\"logs/p1/a.txt\"}", ApiJson.AttachKeysBody(null, "logs/p1/a.txt"));
            Assert.AreEqual("{\"screenshotKey\":\"screenshots/p1/a.png\"}", ApiJson.AttachKeysBody("screenshots/p1/a.png", ""));
        }

        [Test]
        public void KeysBodyIsNullWithoutKeys()
        {
            Assert.IsNull(ApiJson.AttachKeysBody(null, null));
        }
    }
}
