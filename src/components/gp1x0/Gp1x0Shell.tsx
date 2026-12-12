import { Logo } from '@/components/Logo';
import { REPO } from '@/seo/site';

/**
 * The static body for `/gp150-gp180`: what a visitor sees before the page loads, or with JavaScript switched off.
 * It must stay SSR-clean: do not import the pedal hook, the session, or anything that touches window or MIDI.
 */
export function Gp1x0Shell() {
  return (
    <div className="lp theme-dark">
      <div className="lp-shell">
        <Logo size={56} />
        <h1 className="lp-shell-title">GP-150 and GP-180 editor</h1>
        <p className="lp-shell-body">
          Open, edit and back up patches for the Valeton GP-150 and GP-180, in your browser. You can look at and change
          patch files without a pedal. With a pedal connected over USB you can read its patches and save a back-up.
        </p>
        <p className="lp-shell-body">
          GP-150 and GP-180 support is new. It has not been tried on a real GP-150 or GP-180 yet. If you own one,
          please tell us how it goes. The page needs JavaScript to run.
        </p>
        <p className="lp-shell-links">
          <a href="/">GP-200 editor</a>
          <a href="/guide">Read the guide</a>
          <a href={`${REPO}/issues`} target="_blank" rel="noopener noreferrer">
            Tell us how it goes
          </a>
        </p>
      </div>
    </div>
  );
}
