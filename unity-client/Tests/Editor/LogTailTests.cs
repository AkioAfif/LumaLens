using System.IO;
using System.Text;
using NUnit.Framework;

namespace LumaLens.Tests
{
    public class LogTailTests
    {
        private string path;

        [SetUp]
        public void SetUp() => path = Path.Combine(Path.GetTempPath(), "lumalens-logtail-" + Path.GetRandomFileName() + ".log");

        [TearDown]
        public void TearDown()
        {
            if (File.Exists(path)) File.Delete(path);
        }

        private static string Text(byte[] bytes) => Encoding.UTF8.GetString(bytes);

        [Test]
        public void SmallFileIsReturnedWhole()
        {
            File.WriteAllText(path, "line 1\nline 2\n");
            Assert.AreEqual("line 1\nline 2\n", Text(LogTail.Read(path, 1024)));
        }

        [Test]
        public void LargeFileReturnsTailStartingOnWholeLine()
        {
            var sb = new StringBuilder();
            for (int i = 0; i < 1000; i++) sb.Append("line ").Append(i).Append(" é\n");
            File.WriteAllText(path, sb.ToString());

            byte[] tail = LogTail.Read(path, 200);
            Assert.LessOrEqual(tail.Length, 200);
            string text = Text(tail);
            StringAssert.StartsWith("line ", text);
            StringAssert.EndsWith("line 999 é\n", text);
            Assert.IsFalse(text.Contains("�"), "tail must not start inside a UTF-8 character");
        }

        [Test]
        public void MissingOrEmptyFileReturnsNull()
        {
            Assert.IsNull(LogTail.Read(path));
            Assert.IsNull(LogTail.Read(null));
            Assert.IsNull(LogTail.Read(""));
            File.WriteAllText(path, "");
            Assert.IsNull(LogTail.Read(path));
        }

        [Test]
        public void ReadsWhileAnotherWriterHoldsTheFile()
        {
            using var writer = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.ReadWrite);
            byte[] bytes = Encoding.UTF8.GetBytes("still being written\n");
            writer.Write(bytes, 0, bytes.Length);
            writer.Flush();

            Assert.AreEqual("still being written\n", Text(LogTail.Read(path)));
        }

        [Test]
        public void RedactsTheApiKey()
        {
            File.WriteAllText(path, "key=secret-123 and again secret-123\n");
            Assert.AreEqual("key=*** and again ***\n", Text(LogTail.Read(path, 1024, " secret-123 ")));
        }
    }
}
