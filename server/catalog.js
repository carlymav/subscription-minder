// Categories, their default behaviour, and a small catalog of well-known
// services so the app can pre-fill a domain (and therefore a logo).

/** Default reminder rules: lead = days before due date, repeat = every N days (0 = once). */
export const CATEGORIES = {
  subscription: {
    label: 'Subscription', icon: '🔁', kind: 'renewal',
    rules: [{ lead_days: 7, repeat_days: 0 }, { lead_days: 1, repeat_days: 0 }],
  },
  membership: {
    label: 'Membership', icon: '🎟️', kind: 'renewal',
    rules: [{ lead_days: 14, repeat_days: 0 }, { lead_days: 2, repeat_days: 0 }],
  },
  insurance: {
    label: 'Insurance', icon: '🛡️', kind: 'renewal',
    rules: [{ lead_days: 30, repeat_days: 7 }],
  },
  domain: {
    label: 'Domain / hosting', icon: '🌐', kind: 'renewal',
    rules: [{ lead_days: 30, repeat_days: 7 }],
  },
  utility: {
    label: 'Utility / contract', icon: '💡', kind: 'renewal',
    rules: [{ lead_days: 30, repeat_days: 14 }],
  },
  passport: {
    label: 'Passport', icon: '🛂', kind: 'expiry',
    // Many countries require 6 months of validity to enter.
    rules: [{ lead_days: 270, repeat_days: 30 }, { lead_days: 30, repeat_days: 7 }],
  },
  id_card: {
    label: 'Licence / ID', icon: '🪪', kind: 'expiry',
    rules: [{ lead_days: 90, repeat_days: 30 }, { lead_days: 14, repeat_days: 7 }],
  },
  credit_card: {
    label: 'Credit / debit card', icon: '💳', kind: 'expiry',
    rules: [{ lead_days: 45, repeat_days: 14 }],
  },
  warranty: {
    label: 'Warranty', icon: '🧾', kind: 'expiry',
    rules: [{ lead_days: 30, repeat_days: 0 }],
  },
  vehicle: {
    label: 'Vehicle (registration, MOT…)', icon: '🚗', kind: 'expiry',
    rules: [{ lead_days: 30, repeat_days: 7 }],
  },
  other: {
    label: 'Other', icon: '📌', kind: 'renewal',
    rules: [{ lead_days: 7, repeat_days: 0 }],
  },
};

export function categoryOrDefault(category) {
  return CATEGORIES[category] ? category : 'other';
}

/** Well-known services: name → domain/category/cycle. Used for autocomplete. */
export const SERVICES = [
  ['Netflix', 'netflix.com', 'subscription', 'month'],
  ['Spotify', 'spotify.com', 'subscription', 'month'],
  ['Disney+', 'disneyplus.com', 'subscription', 'month'],
  ['Hulu', 'hulu.com', 'subscription', 'month'],
  ['Max', 'max.com', 'subscription', 'month'],
  ['Paramount+', 'paramountplus.com', 'subscription', 'month'],
  ['Peacock', 'peacocktv.com', 'subscription', 'month'],
  ['Apple One', 'apple.com', 'subscription', 'month'],
  ['Apple Music', 'music.apple.com', 'subscription', 'month'],
  ['Apple TV+', 'tv.apple.com', 'subscription', 'month'],
  ['iCloud+', 'icloud.com', 'subscription', 'month'],
  ['YouTube Premium', 'youtube.com', 'subscription', 'month'],
  ['Google One', 'one.google.com', 'subscription', 'month'],
  ['Amazon Prime', 'amazon.com', 'membership', 'year'],
  ['Audible', 'audible.com', 'subscription', 'month'],
  ['Kindle Unlimited', 'amazon.com', 'subscription', 'month'],
  ['Microsoft 365', 'microsoft.com', 'subscription', 'year'],
  ['Xbox Game Pass', 'xbox.com', 'subscription', 'month'],
  ['PlayStation Plus', 'playstation.com', 'subscription', 'month'],
  ['Nintendo Switch Online', 'nintendo.com', 'subscription', 'year'],
  ['Adobe Creative Cloud', 'adobe.com', 'subscription', 'month'],
  ['Dropbox', 'dropbox.com', 'subscription', 'year'],
  ['1Password', '1password.com', 'subscription', 'year'],
  ['Bitwarden', 'bitwarden.com', 'subscription', 'year'],
  ['Notion', 'notion.so', 'subscription', 'month'],
  ['ChatGPT Plus', 'openai.com', 'subscription', 'month'],
  ['Claude', 'claude.ai', 'subscription', 'month'],
  ['GitHub', 'github.com', 'subscription', 'month'],
  ['Canva', 'canva.com', 'subscription', 'year'],
  ['Duolingo', 'duolingo.com', 'subscription', 'year'],
  ['NYTimes', 'nytimes.com', 'subscription', 'month'],
  ['The Economist', 'economist.com', 'subscription', 'year'],
  ['Washington Post', 'washingtonpost.com', 'subscription', 'month'],
  ['Patreon', 'patreon.com', 'subscription', 'month'],
  ['Twitch', 'twitch.tv', 'subscription', 'month'],
  ['Crunchyroll', 'crunchyroll.com', 'subscription', 'month'],
  ['Peloton', 'onepeloton.com', 'subscription', 'month'],
  ['Strava', 'strava.com', 'subscription', 'year'],
  ['Headspace', 'headspace.com', 'subscription', 'year'],
  ['Calm', 'calm.com', 'subscription', 'year'],
  ['Costco', 'costco.com', 'membership', 'year'],
  ['Sam\'s Club', 'samsclub.com', 'membership', 'year'],
  ['Walmart+', 'walmart.com', 'membership', 'year'],
  ['DoorDash DashPass', 'doordash.com', 'subscription', 'month'],
  ['Uber One', 'uber.com', 'subscription', 'month'],
  ['Instacart+', 'instacart.com', 'subscription', 'year'],
  ['NordVPN', 'nordvpn.com', 'subscription', 'year'],
  ['ExpressVPN', 'expressvpn.com', 'subscription', 'year'],
  ['LinkedIn Premium', 'linkedin.com', 'subscription', 'month'],
  ['Zoom', 'zoom.us', 'subscription', 'month'],
  ['Slack', 'slack.com', 'subscription', 'month'],
  ['GoDaddy', 'godaddy.com', 'domain', 'year'],
  ['Namecheap', 'namecheap.com', 'domain', 'year'],
  ['Cloudflare', 'cloudflare.com', 'domain', 'year'],
  ['Squarespace', 'squarespace.com', 'domain', 'year'],
  ['AAA', 'aaa.com', 'membership', 'year'],
  ['Geico', 'geico.com', 'insurance', 'month'],
  ['State Farm', 'statefarm.com', 'insurance', 'month'],
  ['Progressive', 'progressive.com', 'insurance', 'month'],
  ['Allstate', 'allstate.com', 'insurance', 'month'],
  ['Lemonade', 'lemonade.com', 'insurance', 'month'],
  ['Visa', 'visa.com', 'credit_card', null],
  ['Mastercard', 'mastercard.com', 'credit_card', null],
  ['American Express', 'americanexpress.com', 'credit_card', null],
  ['Discover', 'discover.com', 'credit_card', null],
  ['Chase', 'chase.com', 'credit_card', null],
  ['Capital One', 'capitalone.com', 'credit_card', null],
  ['Citi', 'citi.com', 'credit_card', null],
].map(([name, domain, category, cycle_unit]) => ({ name, domain, category, cycle_unit }));
