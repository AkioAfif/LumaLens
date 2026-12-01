using NUnit.Framework;
using UnityEngine;

namespace LumaLens.Tests
{
    public class AttachmentPolicyTests
    {
        private LumaLensConfig config;

        [SetUp]
        public void SetUp() => config = ScriptableObject.CreateInstance<LumaLensConfig>();

        [TearDown]
        public void TearDown() => Object.DestroyImmediate(config);

        [Test]
        public void ManualReportsAndExceptionsWantAttachments()
        {
            Assert.IsTrue(Attachments.IsWanted(Source.Manual, null));
            Assert.IsTrue(Attachments.IsWanted(Source.Auto, LogType.Exception));
        }

        [TestCase(LogType.Error)]
        [TestCase(LogType.Assert)]
        public void PlainErrorsAndAssertsDoNot(LogType type)
        {
            Assert.IsFalse(Attachments.IsWanted(Source.Auto, type));
        }

        [Test]
        public void WantedReportGetsBothByDefault()
        {
            var a = Attachments.Decide(config, true, true, true);
            Assert.IsTrue(a.Screenshot);
            Assert.IsTrue(a.Log);
        }

        [Test]
        public void UnwantedReportGetsNothing()
        {
            Assert.IsFalse(Attachments.Decide(config, false, true, true).Any);
        }

        [Test]
        public void TogglesTurnEachOff()
        {
            config.attachScreenshot = false;
            var a = Attachments.Decide(config, true, true, true);
            Assert.IsFalse(a.Screenshot);
            Assert.IsTrue(a.Log);

            config.attachScreenshot = true;
            config.attachLog = false;
            a = Attachments.Decide(config, true, true, true);
            Assert.IsTrue(a.Screenshot);
            Assert.IsFalse(a.Log);
        }

        [Test]
        public void NoScreenshotWithoutScreenAndNoLogWithoutFile()
        {
            var a = Attachments.Decide(config, true, false, false);
            Assert.IsFalse(a.Any);
        }

        [Test]
        public void AllZeroPixelsAreBlank()
        {
            Assert.IsTrue(ScreenshotCapture.IsBlank(new Color32[4]));
            var pixels = new Color32[4];
            pixels[3] = new Color32(0, 0, 0, 255); // opaque black is a real (dark) picture
            Assert.IsFalse(ScreenshotCapture.IsBlank(pixels));
        }

        [TestCase(3840, 2160, 1920, 1920, 1080)]
        [TestCase(1920, 1080, 1920, 1920, 1080)]
        [TestCase(1280, 720, 1920, 1280, 720)]
        [TestCase(1080, 2400, 1920, 864, 1920)]
        [TestCase(2560, 1440, 1280, 1280, 720)]
        public void ScaledSizeFitsTheLongSide(int w, int h, int max, int expectedW, int expectedH)
        {
            Assert.AreEqual((expectedW, expectedH), ScreenshotCapture.ScaledSize(w, h, max));
        }
    }
}
