import './landing.css';
import Nav from './sections/Nav';
import Hero from './sections/Hero';
import Tricks from './sections/Tricks';
import HowItWorks from './sections/HowItWorks';
import Product from './sections/Product';
import Fair from './sections/Fair';
import Security from './sections/Security';
import Audience from './sections/Audience';
import Pricing from './sections/Pricing';
import Founding from './sections/Founding';
import Faq from './sections/Faq';
import FinalCta from './sections/FinalCta';

/** Public marketing page (see docs/landing/landing-plan.md). Each section uses its own visual pattern. */
export default function Landing() {
  return (
    <div className="landing">
      <Nav />
      <main>
        <Hero />
        <Tricks />
        <HowItWorks />
        <Product />
        <Fair />
        <Security />
        <Audience />
        <Pricing />
        <Founding />
        <Faq />
      </main>
      <FinalCta />
    </div>
  );
}
