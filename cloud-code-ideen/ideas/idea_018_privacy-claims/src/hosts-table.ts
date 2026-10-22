// The decision for every other host the code names. `contact` says who talks to it: the visitor's browser (the site's
// Content-Security-Policy allows it), the Wails servers (the code sends a request), both, or nobody (a link the visitor
// clicks, an attribution, an XML namespace, a service that is switched off). `mention` is what a sentence of the policy
// has to say for the host to count as disclosed. A host the code names and this table does not is a failed check.
export interface HostDecision { contact: 'browser' | 'server' | 'both' | 'none'; mention: RegExp; why: string }

const NOBODY = /(?!)/

export const HOSTS: Record<string, HostDecision> = {
  'cdn.discordapp.com': { contact: 'both', mention: /discord/i, why: 'profile pictures in the browser; the server looks at an avatar address' },
  'discord.com': { contact: 'server', mention: /discord/i, why: 'sign-in, notifications and the bot' },
  'docs.fivem.net': { contact: 'browser', mention: /docs\.fivem\.net/i, why: 'model preview images on the Models page' },
  'basemaps.cartocdn.com': { contact: 'browser', mention: /carto/i, why: 'map style and tiles on the Globe page' },
  'tiles.basemaps.cartocdn.com': { contact: 'browser', mention: /carto/i, why: 'map tiles on the Globe page' },
  'gibs.earthdata.nasa.gov': { contact: 'browser', mention: /nasa|earthdata/i, why: 'Earth imagery on the Globe page' },
  'www.googleapis.com': { contact: 'server', mention: /google/i, why: 'Google Drive: backups and evidence' },
  'oauth2.googleapis.com': { contact: 'server', mention: /google/i, why: 'Google Drive sign-in for the same' },
  'blackbox.ipinfo.app': { contact: 'server', mention: /ipinfo/i, why: 'the IP of a joining player, to see whether it is a VPN' },
  'api.steampowered.com': { contact: 'server', mention: /steam|valve/i, why: "a joining player's Steam ID, for the Steam ban check" },
  'integrate.api.nvidia.com': { contact: 'server', mention: /nvidia/i, why: 'ticket messages when AI support is on' },
  'api.heleket.com': { contact: 'none', mention: NOBODY, why: 'payment provider; the shop is closed and nothing is sent without keys' },
  'discord.gg': { contact: 'none', mention: NOBODY, why: 'invite links the visitor clicks' },
  'forge.plebmasters.de': { contact: 'none', mention: NOBODY, why: 'a link the visitor clicks' },
  'www.tiktok.com': { contact: 'none', mention: NOBODY, why: 'links to videos; the preview images are the site\'s own' },
  'db-ip.com': { contact: 'none', mention: NOBODY, why: 'attribution link for the local location database' },
  'schema.org': { contact: 'none', mention: NOBODY, why: 'a namespace in structured data, never fetched' },
  'wailsac.eu': { contact: 'none', mention: NOBODY, why: 'the site itself' },
  'api.wailsac.eu': { contact: 'none', mention: NOBODY, why: 'the panel API itself' },
  'ingress.wailsac.eu': { contact: 'none', mention: NOBODY, why: 'the license server itself' },
}
