import { href } from '../lib/route';
import { Lumi, PixelIcon, type IconName } from '../pixel';

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'alarm',
    title: 'Catches bugs by itself',
    text: 'When something goes wrong in your game, LumaLens writes it down right away. Nobody has to fill in a form.',
  },
  {
    icon: 'camera',
    title: 'A picture of the moment',
    text: 'Every report comes with a screenshot of what was on the screen, so you can see the problem instead of guessing.',
  },
  {
    icon: 'scroll',
    title: "The game's diary",
    text: 'The last pages of the game\'s log come along too, so you can read what happened just before it broke.',
  },
  {
    icon: 'compare',
    title: 'Practice run vs. the real thing',
    text: 'Some bugs only appear in the finished game, not while you build it. Put both side by side and spot the difference.',
  },
  {
    icon: 'key',
    title: 'A private space per game',
    text: 'Each game gets its own project and its own key. Reports never mix, and a lost key can be replaced in one click.',
  },
  {
    icon: 'team',
    title: 'Made for the whole team',
    text: 'Teammates join with an invite code, then mark each bug open, in progress or fixed, so everyone knows what is left.',
  },
];

const STEPS = [
  { n: 1, title: 'Add LumaLens to your game', text: 'Drop the small LumaLens package into your Unity project and paste in your project key.' },
  { n: 2, title: 'Play and test', text: 'Play in the editor or hand out a build. Errors, screenshots and logs are sent on their own.' },
  { n: 3, title: 'Fix what you see', text: 'Open the dashboard, look at the picture and the log, compare runs, and mark it fixed.' },
];

export function Landing() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <a className="brand" href={href({ name: 'home' })}>
          <Lumi scale={2} className="brand-lumi" />
          LumaLens
        </a>
        <nav>
          <a className="button ghost" href={href({ name: 'login' })}>Log in</a>
          <a className="button primary" href={href({ name: 'register' })}>Create account</a>
        </nav>
      </header>

      <section className="hero">
        <div className="hero-text">
          <p className="eyebrow">Bug reports for game makers</p>
          <h1>LumaLens</h1>
          <p className="lead">
            Find the bugs your players find, before they turn into bad reviews.
            When your game breaks on someone's computer, LumaLens shows you exactly what happened.
          </p>
          <div className="hero-actions">
            <a className="button primary big" href={href({ name: 'register' })}>Get started</a>
            <a className="button ghost big" href={href({ name: 'login' })}>I already have an account</a>
          </div>
        </div>
        <div className="hero-art">
          <div className="glow" aria-hidden="true" />
          <Lumi scale={14} className="lumi-float" />
          <p className="muted small caption">Meet Lumi, who shines a light on your bugs.</p>
        </div>
      </section>

      <section className="section">
        <h2 className="section-title">What LumaLens does for you</h2>
        <div className="feature-grid">
          {FEATURES.map((f) => (
            <article key={f.title} className="feature-card">
              <div className="feature-icon"><PixelIcon name={f.icon} scale={4} /></div>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="section">
        <h2 className="section-title">How it works</h2>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n} className="step-card">
              <span className="step-n">{s.n}</span>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="cta">
        <PixelIcon name="gamepad" scale={6} />
        <div>
          <h2>Ready to squash some bugs?</h2>
          <p className="muted">Create an account with your team's invite code and open your first project.</p>
        </div>
        <a className="button primary big" href={href({ name: 'register' })}>Create account</a>
      </section>

      <footer className="landing-footer muted small">
        LumaLens · runs on AWS Lambda, DynamoDB and S3 · Cloud Computing course project
      </footer>
    </div>
  );
}
