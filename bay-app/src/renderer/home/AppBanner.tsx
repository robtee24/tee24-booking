import appIconUrl from '../shared/assets/tee24-app-icon.jpg';
import appStoreBadgeUrl from '../shared/assets/app-store-badge.svg';
import googlePlayBadgeUrl from '../shared/assets/google-play-badge.png';
import { Qr } from '../shared/Qr';

/** Store pages for the Tee24 member app (the same links the welcome email uses). */
const APP_STORE_URL = 'https://apps.apple.com/us/app/tee24/id6828536967';
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=golf.tee24.members';

/**
 * "Download the Tee24 Mobile App", above the Play and Setup Help tiles. The
 * store badges cannot be tapped through on a bay screen, so each one sits next
 * to a QR code that opens the store page on the member's own phone.
 */
export function AppBanner() {
  return (
    <div className="app-banner">
      <img className="app-banner-icon" src={appIconUrl} alt="Tee24 app icon" draggable={false} />
      <div className="app-banner-text">
        <h3>Download the Tee24 Mobile App</h3>
        <p>We are replacing the Kisi app. Please download the Tee24 app and use it from now on.</p>
      </div>
      <div className="app-banner-stores">
        <div className="app-store">
          <Qr value={APP_STORE_URL} size={96} label="QR code for the Tee24 app on the App Store" />
          <img className="app-store-badge" src={appStoreBadgeUrl} alt="Download on the App Store" draggable={false} />
        </div>
        <div className="app-store">
          <Qr value={GOOGLE_PLAY_URL} size={96} label="QR code for the Tee24 app on Google Play" />
          <img className="app-store-badge" src={googlePlayBadgeUrl} alt="Get it on Google Play" draggable={false} />
        </div>
      </div>
    </div>
  );
}
